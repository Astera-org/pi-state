// Runs one `pi --mode json` process and reads its metrics from the event stream (pi's
// docs/json.md): model calls, provider-reported tokens, compactions and wall time.

import { spawn } from "node:child_process";
import { createWriteStream } from "node:fs";

export interface PiInvocation {
	/** The `pi` executable. */
	bin: string;
	cwd: string;
	agentDir: string;
	/** `provider/id`. */
	model: string;
	thinking: string;
	prompt: string;
	/** Extension paths passed as `-e`. */
	extensions: string[];
	/** Further `pi` arguments. */
	args: string[];
	env: Record<string, string>;
	timeoutMs: number;
	/** Model calls after which the run is stopped. */
	maxCalls: number;
	/** Where the event stream, without `message_update` records, and stderr are written. */
	eventsPath: string;
	stderrPath: string;
}

/** Totals of provider-reported usage. Prompt tokens are `input + cacheRead + cacheWrite`;
 * uncached prompt tokens leave out `cacheRead`. */
export interface Tokens {
	prompt: number;
	uncachedPrompt: number;
	output: number;
}

export interface PiMetrics {
	/** Assistant messages: one agent model call each. */
	calls: number;
	/** Assistant messages that ended with stop reason `error`. */
	errorCalls: number;
	/** Compactions that produced a summary. */
	compactions: number;
	/** Compaction summary requests retried (`summarization_retry_attempt_start`): each is one more
	 * request beyond those the probe logs. */
	summaryRetries: number;
	/** Failed compaction summary requests (`summarization_retry_scheduled`) and failed compactions. */
	summaryErrors: number;
	/** Completed assistant messages and compactions without a positive prompt-token count. */
	missingUsage: number;
	/** Agent calls and compaction calls together. */
	tokens: Tokens;
	wallMs: number;
	/** `settled`, `timeout`, `max_calls`, or `exit <code>` when pi exited before settling. */
	stop: string;
}

interface Usage {
	input?: number;
	output?: number;
	cacheRead?: number;
	cacheWrite?: number;
}

/** Folds one event-stream record into `metrics`. Returns true for `agent_settled`. */
export function readEvent(metrics: PiMetrics, record: Record<string, any>): boolean {
	const add = (usage: Usage | undefined) => {
		const cached = usage?.cacheRead ?? 0;
		const uncached = (usage?.input ?? 0) + (usage?.cacheWrite ?? 0);
		if (cached + uncached <= 0) metrics.missingUsage++;
		metrics.tokens.prompt += cached + uncached;
		metrics.tokens.uncachedPrompt += uncached;
		metrics.tokens.output += usage?.output ?? 0;
	};
	if (record.type === "message_end" && record.message?.role === "assistant") {
		metrics.calls++;
		const stop = record.message.stopReason;
		if (stop === "error") metrics.errorCalls++;
		if (stop === "error" || stop === "aborted") metrics.tokens.output += record.message.usage?.output ?? 0;
		else add(record.message.usage);
	} else if (record.type === "compaction_end") {
		if (record.result !== undefined) {
			metrics.compactions++;
			add(record.result.usage);
		} else if (!record.aborted) metrics.summaryErrors++;
	} else if (record.type === "summarization_retry_scheduled") metrics.summaryErrors++;
	else if (record.type === "summarization_retry_attempt_start" && record.source === "compaction") {
		metrics.summaryRetries++;
	}
	return record.type === "agent_settled";
}

export function emptyMetrics(): PiMetrics {
	return {
		calls: 0,
		errorCalls: 0,
		compactions: 0,
		summaryRetries: 0,
		summaryErrors: 0,
		missingUsage: 0,
		tokens: { prompt: 0, uncachedPrompt: 0, output: 0 },
		wallMs: 0,
		stop: "",
	};
}

/** Runs pi to completion, a timeout, or `maxCalls` model calls. */
export function runPi(run: PiInvocation): Promise<PiMetrics> {
	const metrics = emptyMetrics();
	const args = [
		"--mode",
		"json",
		"--model",
		run.model,
		"--thinking",
		run.thinking,
		"--no-extensions",
		...run.extensions.flatMap((path) => ["-e", path]),
		"--no-approve",
		...run.args,
		run.prompt,
	];
	const started = performance.now();
	const child = spawn(run.bin, args, {
		cwd: run.cwd,
		env: { ...process.env, ...run.env, PI_CODING_AGENT_DIR: run.agentDir },
		stdio: ["ignore", "pipe", "pipe"],
	});
	const events = createWriteStream(run.eventsPath);
	const stderr = createWriteStream(run.stderrPath);
	child.stderr.pipe(stderr);
	const stop = (reason: string) => {
		if (metrics.stop !== "") return;
		metrics.stop = reason;
		child.kill("SIGTERM");
	};
	const timer = setTimeout(() => stop("timeout"), run.timeoutMs);
	const decoder = new TextDecoder();
	let pending = "";
	const onLine = (line: string) => {
		if (line.trim() === "") return;
		let record: Record<string, any>;
		try {
			record = JSON.parse(line);
		} catch {
			return;
		}
		if (record.type !== "message_update") events.write(`${line}\n`);
		if (readEvent(metrics, record) && metrics.stop === "") metrics.stop = "settled";
		if (metrics.calls >= run.maxCalls) stop("max_calls");
	};
	// JSONL records end with LF only (docs/json.md); readline would also split on U+2028/U+2029.
	child.stdout.on("data", (chunk: Buffer) => {
		const lines = (pending + decoder.decode(chunk, { stream: true })).split("\n");
		pending = lines.pop()!;
		for (const line of lines) onLine(line.replace(/\r$/, ""));
	});
	return new Promise((resolve, reject) => {
		child.on("error", reject);
		child.on("close", (code) => {
			clearTimeout(timer);
			onLine(pending + decoder.decode());
			metrics.wallMs = Math.round(performance.now() - started);
			if (metrics.stop === "") metrics.stop = `exit ${code}`;
			events.end();
			stderr.end();
			resolve(metrics);
		});
	});
}
