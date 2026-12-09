// Runs the benchmark; see bench/README.md. `node bench/run.ts <warehouse|bugfix|transcript|report> [options]`.

import { execFile } from "node:child_process";
import { appendFile, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { parseArgs, promisify } from "node:util";
import { makeAgentDir } from "./agentdir.ts";
import { BUGFIX_PROMPT, bugfixPolicy, checkBugfix, setupBugfix } from "./coding/bugfix.ts";
import {
	checkTranscript,
	prepareTranscript,
	setupTranscript,
	TRANSCRIPT_PROMPT,
	TRANSCRIPT_REPO,
	transcriptPassed,
	transcriptPolicy,
} from "./coding/transcript.ts";
import { MOCK_MODEL, mockModels, type Policy, startMock } from "./mock.ts";
import { runPi } from "./pi.ts";
import { ARMS, type Arm, claims, type RunRecord, tables } from "./report.ts";
import { accuracy, episode, type Report, render } from "./warehouse/env.ts";
import { WAREHOUSE_SYSTEM_PROMPT, warehousePolicy, warehouseSchema } from "./warehouse/task.ts";

const BENCH = import.meta.dirname;
const PROBE = join(BENCH, "extensions", "probe.ts");
const STATE = join(BENCH, "extensions", "state.ts");
const WAREHOUSE = join(BENCH, "warehouse", "extension.ts");

/** One line of `log.jsonl`, written by bench/extensions/probe.ts and bench/warehouse/extension.ts. */
interface LogEntry {
	promptChars?: number;
	summaryRequests?: number;
	report?: Report;
	uncounted?: Report;
}

/** One run's task side: its setup in `dir/work`, its pi invocation, and its scoring. */
interface Job {
	task: string;
	arm: Arm;
	params: Record<string, number>;
	prompt: string;
	args: string[];
	extensions: string[];
	env: Record<string, string>;
	contextWindow?: number;
	timeoutMs: number;
	maxCalls: number;
	setup(dir: string): Promise<void>;
	/** Scores the run from its directory and the probe and tool log (`log.jsonl`). */
	score(dir: string, log: LogEntry[]): Promise<{ accuracy: number | null; success: boolean | null; check?: object }>;
	policy(dir: string): Policy;
}

const { values: opt, positionals } = parseArgs({
	allowPositionals: true,
	options: {
		model: { type: "string", default: "astera/qwen4-35b-a3b" },
		thinking: { type: "string", default: "xhigh" },
		pi: { type: "string", default: "pi" },
		"agent-dir": { type: "string", default: join(homedir(), ".pi", "agent") },
		out: { type: "string", default: join(BENCH, "out") },
		arms: { type: "string", default: ARMS.join(",") },
		horizons: { type: "string", default: "10,25,50,100,200" },
		seeds: { type: "string", default: "42,43,44,45,46" },
		shelves: { type: "string", default: "12" },
		repeats: { type: "string", default: "1" },
		"context-window": { type: "string" },
		"pi-repo": { type: "string", default: TRANSCRIPT_REPO },
		jobs: { type: "string", default: "1" },
		mock: { type: "boolean", default: false },
		"mock-status": { type: "string", default: "200" },
	},
});
const out = resolve(opt.out);
/** A comma-separated list of distinct numbers. */
function list(text: string): number[] {
	const values = text.split(",").map(Number);
	if (new Set(values).size !== values.length) throw new Error(`${text} repeats a value; use --repeats to rerun`);
	return values;
}
const arms = opt.arms.split(",") as Arm[];
for (const arm of arms) if (!ARMS.includes(arm)) throw new Error(`unknown arm ${arm}; arms are ${ARMS.join(", ")}`);
const repeats = Number(opt.repeats);
const contextWindow = opt["context-window"] === undefined ? undefined : Number(opt["context-window"]);
const model = opt.mock ? MOCK_MODEL : opt.model;
const thinking = opt.mock ? "off" : opt.thinking;

function forEachRun(params: Array<Record<string, number>>, make: (arm: Arm, p: Record<string, number>) => Job): Job[] {
	return params.flatMap((p) =>
		Array.from({ length: repeats }, (_, repeat) => arms.map((arm) => make(arm, { ...p, repeat }))).flat(),
	);
}

function warehouseJobs(): Job[] {
	const shelves = Number(opt.shelves);
	const params = list(opt.horizons).flatMap((horizon) => list(opt.seeds).map((seed) => ({ horizon, seed, shelves })));
	return forEachRun(params, (arm, p) => {
		const { events, truth } = episode(p.shelves!, p.horizon!, p.seed!);
		return {
			task: "warehouse",
			arm,
			params: p,
			prompt: render(1, events[0]!),
			args: ["--tools", "report", "--system-prompt", WAREHOUSE_SYSTEM_PROMPT, "-ns", "-nc", "-np"],
			extensions: [WAREHOUSE],
			env: { PI_BENCH_WAREHOUSE: JSON.stringify({ nShelves: p.shelves, horizon: p.horizon, seed: p.seed }) },
			contextWindow,
			timeoutMs: (5 + 3 * p.horizon!) * 60_000,
			maxCalls: 3 * p.horizon! + 10,
			setup: async (dir) => {
				await mkdir(join(dir, "work"));
				await writeFile(join(dir, "schema.json"), JSON.stringify(warehouseSchema(p.shelves!)));
			},
			score: async (_dir, log) => ({
				accuracy: accuracy(
					truth,
					log.flatMap((e) => (e.report ? [e.report] : [])),
				),
				success: null,
				check: { uncountedReports: log.filter((e) => e.uncounted).length },
			}),
			policy: () => warehousePolicy,
		};
	});
}

function bugfixJobs(): Job[] {
	return forEachRun([{}], (arm, params) => ({
		task: "bugfix",
		arm,
		params,
		prompt: BUGFIX_PROMPT,
		args: ["-ns", "-np"],
		extensions: [],
		env: {},
		contextWindow: contextWindow ?? 64_000,
		timeoutMs: 180 * 60_000,
		maxCalls: 500,
		setup: (dir) => setupBugfix(join(dir, "work")),
		score: async (dir) => {
			const check = await checkBugfix(join(dir, "work"));
			return { accuracy: check.fixed / check.total, success: check.fixed === check.total, check };
		},
		policy: (dir) => bugfixPolicy(join(dir, "work")),
	}));
}

async function transcriptJobs(): Promise<Job[]> {
	const template = join(out, "cache", "pi");
	await mkdir(join(out, "cache"), { recursive: true });
	await prepareTranscript(template, opt["pi-repo"]);
	return forEachRun([{}], (arm, params) => ({
		task: "transcript",
		arm,
		params,
		prompt: TRANSCRIPT_PROMPT,
		args: ["-ns", "-np"],
		extensions: [],
		env: {},
		contextWindow,
		timeoutMs: 120 * 60_000,
		maxCalls: 500,
		setup: (dir) => setupTranscript(template, join(dir, "work")),
		score: async (dir) => {
			const work = join(dir, "work");
			const check = await checkTranscript(work);
			// The change is kept as a diff; the clone (about 1 GB) is removed.
			const git = (...args: string[]) => promisify(execFile)("git", args, { cwd: work, maxBuffer: 256 << 20 });
			await git("add", "--all");
			await writeFile(join(dir, "changes.diff"), (await git("diff", "--cached")).stdout);
			await rm(work, { recursive: true, force: true });
			return { accuracy: null, success: transcriptPassed(check), check };
		},
		policy: () => transcriptPolicy,
	}));
}

async function execute(job: Job): Promise<RunRecord> {
	const name = [job.task, ...Object.entries(job.params).map(([k, v]) => `${k}${v}`), job.arm].join("-");
	const dir = join(out, "runs", `${name}-${new Date().toISOString().replace(/[:.]/g, "")}`);
	await mkdir(dir, { recursive: true });
	await job.setup(dir);
	const mock = opt.mock ? await startMock(job.policy(dir), Number(opt["mock-status"])) : undefined;
	await makeAgentDir(join(dir, "agent"), {
		source: opt["agent-dir"],
		model,
		contextWindow: job.contextWindow,
		models: mock && mockModels(mock.baseUrl),
	});
	const log = join(dir, "log.jsonl");
	await writeFile(log, "");
	const state = job.arm === "pi-state";
	const metrics = await runPi({
		bin: opt.pi,
		cwd: join(dir, "work"),
		agentDir: join(dir, "agent"),
		model,
		thinking,
		prompt: job.prompt,
		extensions: [PROBE, ...(state ? [STATE] : []), ...job.extensions],
		args: job.args,
		env: {
			...job.env,
			PI_BENCH_LOG: log,
			...(state && job.task === "warehouse" ? { PI_BENCH_STATE_SCHEMA: join(dir, "schema.json") } : {}),
		},
		timeoutMs: job.timeoutMs,
		maxCalls: job.maxCalls,
		eventsPath: join(dir, "events.jsonl"),
		stderrPath: join(dir, "stderr.log"),
	});
	if (mock) {
		await mock.close();
		await writeFile(join(dir, "mock.json"), `${JSON.stringify(mock.requests)}\n`);
	}
	const entries: LogEntry[] = (await readFile(log, "utf8"))
		.split("\n")
		.filter(Boolean)
		.map((line) => JSON.parse(line));
	const chars = entries.flatMap((e) => (e.promptChars === undefined ? [] : [e.promptChars]));
	const summaryCalls = entries.reduce((n, e) => n + (e.summaryRequests ?? 0), 0) + metrics.summaryRetries;
	const score = await job.score(dir, entries);
	await writeFile(join(dir, "check.json"), `${JSON.stringify(score, null, "\t")}\n`);
	return {
		task: job.task,
		arm: job.arm,
		model,
		thinking,
		contextWindow: job.contextWindow ?? null,
		params: job.params,
		accuracy: score.accuracy,
		success: score.success,
		calls: metrics.calls + summaryCalls,
		summaryCalls,
		errorCalls: metrics.errorCalls + metrics.summaryErrors,
		missingUsage: metrics.missingUsage,
		compactions: metrics.compactions,
		promptTokens: metrics.tokens.prompt,
		uncachedPromptTokens: metrics.tokens.uncachedPrompt,
		outputTokens: metrics.tokens.output,
		meanPromptChars: chars.length ? chars.reduce((a, b) => a + b, 0) / chars.length : null,
		wallMs: metrics.wallMs,
		stop: metrics.stop,
		dir,
	};
}

async function runAll(jobs: Job[]): Promise<void> {
	await mkdir(out, { recursive: true });
	const queue = [...jobs];
	const worker = async () => {
		for (let job = queue.shift(); job !== undefined; job = queue.shift()) {
			const record = await execute(job);
			await appendFile(join(out, "runs.jsonl"), `${JSON.stringify(record)}\n`);
			console.error(JSON.stringify(record));
		}
	};
	await Promise.all(Array.from({ length: Number(opt.jobs) }, worker));
}

async function report(): Promise<void> {
	const text = await readFile(join(out, "runs.jsonl"), "utf8").catch(() => "");
	const records: RunRecord[] = text
		.split("\n")
		.filter(Boolean)
		.map((line) => JSON.parse(line));
	const config = {
		model,
		thinking,
		shelves: Number(opt.shelves),
		contextWindow: contextWindow ?? null,
		seeds: list(opt.seeds),
	};
	const verdicts = claims(records, config).map((line) => `- ${line}`);
	// Claims are about a model; the mock's runs check only the harness.
	console.log(
		opt.mock ? tables(records) : `${tables(records)}\n## Claims (${model}, ${thinking})\n\n${verdicts.join("\n")}`,
	);
}

const command = positionals[0];
if (command === "warehouse") await runAll(warehouseJobs());
else if (command === "bugfix") await runAll(bugfixJobs());
else if (command === "transcript") await runAll(await transcriptJobs());
else if (command === "report") await report();
else throw new Error("usage: node bench/run.ts <warehouse|bugfix|transcript|report> [options]; see bench/README.md");
