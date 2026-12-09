// The harness's metrics, agent directory, probe, bugfix fixture and check, and report.

import { lstat, mkdtemp, readFile, readlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, test } from "vitest";
import { capContextWindow, makeAgentDir } from "../bench/agentdir.js";
import { bugfixPolicy, checkBugfix, setupBugfix } from "../bench/coding/bugfix.js";
import { messageChars } from "../bench/extensions/probe.js";
import { emptyMetrics, readEvent } from "../bench/pi.js";
import { claims, HORIZONS, type RunRecord, tables } from "../bench/report.js";

const usage = (input: number, cacheRead: number, cacheWrite: number, output: number) => ({
	input,
	cacheRead,
	cacheWrite,
	output,
});

describe("readEvent", () => {
	test("sums assistant and compaction usage; counts calls, error calls and compactions", () => {
		const metrics = emptyMetrics();
		const records = [
			{ type: "message_end", message: { role: "user", usage: usage(9, 9, 9, 9) } },
			{ type: "message_end", message: { role: "assistant", stopReason: "toolUse", usage: usage(100, 900, 0, 50) } },
			{ type: "message_end", message: { role: "assistant", stopReason: "error", usage: usage(0, 0, 0, 0) } },
			{ type: "compaction_end", result: { usage: usage(40, 0, 10, 5) } },
			{ type: "compaction_end", aborted: true },
		];
		for (const record of records) expect(readEvent(metrics, record)).toBe(false);
		expect(readEvent(metrics, { type: "agent_settled" })).toBe(true);
		expect(metrics).toMatchObject({
			calls: 2,
			errorCalls: 1,
			compactions: 1,
			tokens: { prompt: 1050, uncachedPrompt: 150, output: 55 },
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

	test("the check restores edited tests", async () => {
		const dir = await mkdtemp(join(tmpdir(), "bench-bugfix-"));
		await setupBugfix(dir);
		await writeFile(join(dir, "test", "clamp.test.js"), 'import { test } from "node:test";\ntest("x", () => {});\n');
		expect((await checkBugfix(dir)).fixed).toBe(0);
	});

	test("the mock policy edits the first module still holding its bug", async () => {
		const dir = await mkdtemp(join(tmpdir(), "bench-bugfix-"));
		await setupBugfix(dir);
		const reply = bugfixPolicy(dir)([{ role: "user", content: "fix" }]);
		expect(reply.toolCalls).toEqual([
			{
				name: "edit",
				arguments: {
					path: "src/clamp.js",
					edits: [{ oldText: "Math.max(Math.min(x, lo), hi)", newText: "Math.min(Math.max(x, lo), hi)" }],
				},
			},
		]);
	});
});

describe("report", () => {
	const record = (arm: RunRecord["arm"], horizon: number, accuracy: number, chars: number, tokens: number) =>
		({
			task: "warehouse",
			arm,
			model: "m",
			thinking: "xhigh",
			params: { horizon, seed: 42 },
			accuracy,
			success: null,
			calls: horizon,
			errorCalls: 0,
			compactions: 0,
			promptTokens: tokens,
			uncachedPromptTokens: tokens,
			outputTokens: 0,
			meanPromptChars: chars,
			wallMs: 61_000,
			stop: "settled",
			dir: "",
		}) satisfies RunRecord;

	test("tables hold one row per model, horizon and arm", () => {
		const text = tables([record("pi-state", 10, 1, 900, 100), record("pi-state", 10, 0.5, 1100, 300)]);
		expect(text).toContain(
			"| m (xhigh) | 10 | pi-state | 2 | 0.75 | — | 200 | 200 | 0 | 10 | 0.00 | 1,000 | 1m01s | settled ×2 |",
		);
	});

	test("every claim is not tested without runs at every horizon for both arms", () => {
		const lines = claims([record("pi-state", 10, 1, 900, 100)], "m");
		expect(lines).toHaveLength(4);
		for (const line of lines) expect(line).toContain("not tested");
	});

	test("Table 1 claims are judged from both arms at every horizon", () => {
		const records = HORIZONS.flatMap((t) => [
			record("pi-state", t, 0.9, 1800, 1000 * t),
			record("compaction", t, t === 200 ? 0.95 : 0.8, 5000, 2000 * t),
		]);
		const [acc, chars, tokens] = claims(records, "m");
		expect(acc).toContain(": not reproduced (");
		expect(chars).toContain(": reproduced (");
		expect(tokens).toContain(": reproduced (200,000 vs 400,000)");
	});
});
