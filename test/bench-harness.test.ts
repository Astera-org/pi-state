// The harness's metrics, agent directory, probe, coding-task checks, and report.

import { execFileSync, spawnSync } from "node:child_process";
import { lstat, mkdtemp, readdir, readFile, readlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, test } from "vitest";
import { capContextWindow, makeAgentDir } from "../bench/agentdir.js";
import { bugfixPolicy, checkBugfix, setupBugfix } from "../bench/coding/bugfix.js";
import { countReferences } from "../bench/coding/transcript.js";
import { messageChars } from "../bench/extensions/probe.js";
import { emptyMetrics, readEvent } from "../bench/pi.js";
import { type ClaimConfig, claims, HORIZONS, invalid, type RunRecord, tables } from "../bench/report.js";

const usage = (input: number, cacheRead: number, cacheWrite: number, output: number) => ({
	input,
	cacheRead,
	cacheWrite,
	output,
});

describe("readEvent", () => {
	test("sums assistant and compaction usage; counts calls, failures, retries and missing usage", () => {
		const metrics = emptyMetrics();
		const records = [
			{ type: "message_end", message: { role: "user", usage: usage(9, 9, 9, 9) } },
			{ type: "message_end", message: { role: "assistant", stopReason: "toolUse", usage: usage(100, 900, 0, 50) } },
			{ type: "message_end", message: { role: "assistant", stopReason: "error", usage: usage(0, 0, 0, 0) } },
			{ type: "message_end", message: { role: "assistant", stopReason: "stop", usage: usage(0, 0, 0, 3) } },
			{ type: "summarization_retry_scheduled", attempt: 1 },
			{ type: "summarization_retry_attempt_start", source: "compaction" },
			{ type: "compaction_end", result: { usage: usage(40, 0, 10, 5) } },
			{ type: "compaction_end", aborted: true },
			{ type: "compaction_end", aborted: false, errorMessage: "401" },
		];
		for (const record of records) expect(readEvent(metrics, record)).toBe(false);
		expect(readEvent(metrics, { type: "agent_settled" })).toBe(true);
		expect(metrics).toMatchObject({
			calls: 3,
			errorCalls: 1,
			compactions: 1,
			summaryRetries: 1,
			summaryErrors: 2,
			missingUsage: 1,
			tokens: { prompt: 1050, uncachedPrompt: 150, output: 58 },
		});
	});
});

describe("agent directory", () => {
	test("caps a model models.json defines in its entry, and any other through modelOverrides", () => {
		const models = { providers: { astera: { models: [{ id: "qwen", contextWindow: 256000 }] } } };
		expect(capContextWindow(models, "astera/qwen", 64000)).toEqual({
			providers: { astera: { models: [{ id: "qwen", contextWindow: 64000 }] } },
		});
		expect(capContextWindow(models, "openai/gpt", 64000)).toMatchObject({
			providers: { openai: { modelOverrides: { gpt: { contextWindow: 64000 } } } },
		});
		expect(models.providers.astera.models[0]!.contextWindow).toBe(256000);
	});

	test("copies models.json with the cap and links auth.json", async () => {
		const source = await mkdtemp(join(tmpdir(), "bench-source-"));
		await writeFile(join(source, "models.json"), JSON.stringify({ providers: { p: { models: [{ id: "m" }] } } }));
		await writeFile(join(source, "auth.json"), "{}");
		const dir = join(await mkdtemp(join(tmpdir(), "bench-agent-")), "agent");
		await makeAgentDir(dir, { source, model: "p/m", contextWindow: 64000 });
		expect(JSON.parse(await readFile(join(dir, "models.json"), "utf8"))).toEqual({
			providers: { p: { models: [{ id: "m", contextWindow: 64000 }] } },
		});
		expect((await lstat(join(dir, "auth.json"))).isSymbolicLink()).toBe(true);
		expect(await readlink(join(dir, "auth.json"))).toBe(join(source, "auth.json"));
	});
});

test("messageChars counts text, thinking, tool calls and system sections", () => {
	expect(messageChars({ content: "abc", sections: { a: "12", b: null } })).toBe(5);
	expect(
		messageChars({
			content: [
				{ type: "text", text: "ab" },
				{ type: "thinking", thinking: "xyz" },
				{ type: "toolCall", name: "bash", arguments: { c: 1 } },
				{ type: "image", data: "zzzz" },
			],
		}),
	).toBe(2 + 3 + 4 + 7);
});

describe("bugfix task", () => {
	test("the planted project fails every module and the fixed one passes every module", async () => {
		const buggy = await mkdtemp(join(tmpdir(), "bench-bugfix-"));
		await setupBugfix(buggy);
		expect(await checkBugfix(buggy)).toEqual({ fixed: 0, total: 20 });
		const fixed = await mkdtemp(join(tmpdir(), "bench-bugfix-"));
		await setupBugfix(fixed, true);
		expect(await checkBugfix(fixed)).toEqual({ fixed: 20, total: 20 });
	});

	test("running the suite after each fix prints enough to compact a 64,000-token window, in any fix order", async () => {
		const fixed = await mkdtemp(join(tmpdir(), "bench-bugfix-"));
		await setupBugfix(fixed, true);
		const buggy = await mkdtemp(join(tmpdir(), "bench-bugfix-"));
		await setupBugfix(buggy);
		const printed = () =>
			spawnSync(process.execPath, ["--test", "--test-reporter=tap"], { cwd: fixed, encoding: "utf8" }).stdout.length;
		const passing = printed();
		const failing: number[] = [];
		for (const file of await readdir(join(fixed, "src"))) {
			const correct = await readFile(join(fixed, "src", file), "utf8");
			await writeFile(join(fixed, "src", file), await readFile(join(buggy, "src", file), "utf8"));
			failing.push(printed() - passing);
			await writeFile(join(fixed, "src", file), correct);
		}
		// Fixing the module with the most failing output first prints the least in total.
		failing.sort((a, b) => b - a);
		const least = failing.reduce((sum, _, k) => sum + passing + failing.slice(k + 1).reduce((a, b) => a + b, 0), 0);
		expect(failing).toHaveLength(20);
		expect(least).toBeGreaterThan(4 * (64_000 - 16_384));
	}, 60_000);

	test("the check restores edited tests", async () => {
		const dir = await mkdtemp(join(tmpdir(), "bench-bugfix-"));
		await setupBugfix(dir);
		await writeFile(join(dir, "test", "clamp.test.js"), 'import { test } from "node:test";\ntest("x", () => {});\n');
		expect((await checkBugfix(dir)).fixed).toBe(0);
	});

	test("the mock policy runs the suite, fixes the first failing module after a failing run, and stops after a passing one", async () => {
		const dir = await mkdtemp(join(tmpdir(), "bench-bugfix-"));
		await setupBugfix(dir);
		const policy = bugfixPolicy(dir);
		const following = (content: string) =>
			policy([
				{ role: "user", content: "fix" },
				{ role: "tool", content },
			]);
		expect(policy([{ role: "user", content: "fix" }]).toolCalls?.[0]?.name).toBe("bash");
		expect(following("Edited src/x.js").toolCalls?.[0]?.name).toBe("bash");
		expect(following("# tests 45\n# pass 20\n# fail 25").toolCalls).toEqual([
			{
				name: "edit",
				arguments: {
					path: "src/clamp.js",
					edits: [{ oldText: "Math.max(Math.min(x, lo), hi)", newText: "Math.min(Math.max(x, lo), hi)" }],
				},
			},
		]);
		expect(following("# tests 45\n# pass 45\n# fail 0")).toEqual({ text: "\nAll tests pass." });
	});
});

describe("transcript check", () => {
	const repo = async () => {
		const dir = await mkdtemp(join(tmpdir(), "bench-transcript-"));
		execFileSync("git", ["init", "--quiet"], { cwd: dir });
		return dir;
	};

	test("counts tracked and untracked lines, however large the output", async () => {
		const dir = await repo();
		await writeFile(join(dir, "a.ts"), "replaceTranscript\nother\nreplaceTranscript\n");
		execFileSync("git", ["add", "a.ts"], { cwd: dir });
		await writeFile(join(dir, "big.txt"), "pi.replaceTranscript(x);\n".repeat(200_000));
		expect(await countReferences(dir)).toBe(200_002);
	});

	test("is zero only when git grep finds nothing", async () => {
		const dir = await repo();
		await writeFile(join(dir, "a.ts"), "other\n");
		expect(await countReferences(dir)).toBe(0);
		await expect(countReferences(await mkdtemp(join(tmpdir(), "bench-not-a-repo-")))).rejects.toThrow();
	});
});

describe("report", () => {
	const SEEDS = [42, 43, 44, 45, 46];
	const config: ClaimConfig = { model: "m", thinking: "xhigh", shelves: 12, contextWindow: null, seeds: SEEDS };
	const record = (
		over: Partial<RunRecord> & { arm: RunRecord["arm"]; params: Record<string, number> },
	): RunRecord => ({
		task: "warehouse",
		model: "m",
		thinking: "xhigh",
		contextWindow: null,
		accuracy: 1,
		success: null,
		calls: 10,
		summaryCalls: 0,
		errorCalls: 0,
		missingUsage: 0,
		compactions: 0,
		promptTokens: 100,
		uncachedPromptTokens: 100,
		outputTokens: 0,
		meanPromptChars: 1800,
		wallMs: 61_000,
		stop: "settled",
		dir: "",
		...over,
	});
	/** Both arms, every horizon, every seed; `value` sets each run's fields. */
	const complete = (value: (arm: RunRecord["arm"], t: number) => Partial<RunRecord>) =>
		HORIZONS.flatMap((t) =>
			(["pi-state", "compaction"] as const).flatMap((arm) =>
				SEEDS.map((seed) => record({ arm, params: { horizon: t, seed, shelves: 12 }, ...value(arm, t) })),
			),
		);

	test("a run is invalid when it failed, lacks usage, or did not end by itself", () => {
		const base = { arm: "pi-state" as const, params: { horizon: 10, seed: 42, shelves: 12 } };
		expect(invalid(record(base))).toBeUndefined();
		expect(invalid(record({ ...base, stop: "max_calls" }))).toBeUndefined();
		expect(invalid(record({ ...base, stop: "timeout" }))).toBe("stop timeout");
		expect(invalid(record({ ...base, calls: 0 }))).toBe("no model calls");
		expect(invalid(record({ ...base, errorCalls: 1 }))).toBe("failed model calls");
		expect(invalid(record({ ...base, missingUsage: 1 }))).toBe("calls without usage");
		expect(invalid(record({ task: "bugfix", arm: "compaction", params: {}, compactions: 0 }))).toBeUndefined();
	});

	test("a bugfix baseline that succeeds without compacting is reported, with compaction pressure not met", () => {
		const run = (compactions: number) =>
			record({
				task: "bugfix",
				arm: "compaction",
				params: {},
				contextWindow: 64000,
				success: true,
				accuracy: 1,
				compactions,
			});
		const met = tables([run(2), run(1)]);
		expect(met).toContain("| m (xhigh) | 64,000 | — | compaction | 2/2 | 1.00 | 1.00 |");
		expect(met).toContain("| 2/2 |");
		expect(met).toContain(
			"Compaction pressure, m (xhigh), context window 64,000: met (2 of 2 valid `compaction` runs compacted)",
		);
		const notMet = tables([run(2), run(0)]);
		expect(notMet).toContain("| m (xhigh) | 64,000 | — | compaction | 2/2 | 1.00 | 1.00 |");
		expect(notMet).toContain("| 1/2 |");
		expect(notMet).toContain(
			"Compaction pressure, m (xhigh), context window 64,000: not met (1 of 2 valid `compaction` runs compacted)",
		);
	});

	test("tables average valid runs and count the excluded ones by reason", () => {
		const params = { horizon: 10, seed: 42, shelves: 12 };
		const text = tables([
			record({ arm: "pi-state", params, accuracy: 1, meanPromptChars: 900, promptTokens: 100 }),
			record({ arm: "pi-state", params, accuracy: 0.5, meanPromptChars: 1100, promptTokens: 300 }),
			record({ arm: "pi-state", params, accuracy: 0, errorCalls: 10 }),
		]);
		expect(text).toContain(
			"| m (xhigh) | — | 10 | pi-state | 2/3 | 0.75 | — | 200 | 100 | 0 | 10 | 0 | 0.00 | 0/2 | 1,000 | 1m01s | failed model calls ×1 |",
		);
	});

	test("runs whose every request failed leave every claim not tested", () => {
		const lines = claims(
			complete(() => ({ accuracy: 0, errorCalls: 10, promptTokens: 0, outputTokens: 0 })),
			config,
		);
		expect(lines).toHaveLength(4);
		for (const line of lines) expect(line).toContain("not tested");
		expect(lines[0]).toContain("50 of 50 required runs");
	});

	test("one seed per arm and horizon leaves the claims not tested", () => {
		const oneSeed = complete(() => ({})).filter((r) => r.params.seed === 42);
		expect(claims(oneSeed, config)[0]).toContain("not tested: 40 of 50 required runs");
		expect(claims(oneSeed, { ...config, seeds: [42] })[0]).toContain(
			"not tested: 1 distinct seeds; Table 1 verdicts need 5",
		);
	});

	test("five copies of one seed leave the claims not tested", () => {
		const oneSeed = complete(() => ({})).filter((r) => r.params.seed === 42);
		const lines = claims(oneSeed, { ...config, seeds: [42, 42, 42, 42, 42] });
		for (const line of lines.slice(0, 3))
			expect(line).toContain("not tested: 1 distinct seeds; Table 1 verdicts need 5");
	});

	test("runs of another effort, context window, shelf count or of the mock are not judged", () => {
		const runs = complete(() => ({}));
		expect(claims(runs, { ...config, thinking: "high" })[0]).toContain("not tested");
		expect(claims(runs, { ...config, contextWindow: 64000 })[0]).toContain("not tested");
		expect(claims(runs, { ...config, shelves: 500 })[0]).toContain("not tested");
		const mock = runs.map((r) => ({ ...r, model: "mock/scripted" }));
		expect(claims(mock, { ...config, model: "mock/scripted" })[0]).toContain("not tested: the mock is not a model");
	});

	test("Table 1 claims compare with the figures docs/paper.md states", () => {
		const [acc, chars, tokens] = claims(
			complete((arm, t) =>
				arm === "pi-state"
					? { accuracy: 0.9, meanPromptChars: 1800, promptTokens: 120_000, outputTokens: 2_000 }
					: { accuracy: t === 200 ? 0.95 : 0.8, meanPromptChars: 5000, promptTokens: 2_700_000 },
			),
			config,
		);
		expect(acc).toContain(": not reproduced (");
		expect(chars).toContain(": reproduced (pi-state: T=10 1,800;");
		expect(tokens).toContain(": reproduced (pi-state 122,000 vs compaction 2,700,000)");
	});

	test("prompt sizes outside 1,736–1,905 chars are not reproduced, however flat across T", () => {
		const [, chars, tokens] = claims(
			complete((arm) => (arm === "pi-state" ? { meanPromptChars: 900, promptTokens: 200_000 } : {})),
			config,
		);
		expect(chars).toContain(": not reproduced (pi-state: T=10 900;");
		expect(tokens).toContain(": not reproduced (pi-state 200,000 vs compaction 100)");
	});
});
