// The harness end to end against the scripted mock model, through the `pi` on PATH (skipped
// without one): both arms of the Warehouse (T = 10) and bugfix tasks run, score and report;
// calls equal the requests the mock received; the bugfix baseline compacts at the 64,000-token
// cap, and a baseline that does not compact is kept with the pressure reported not met; and runs
// whose requests all fail are excluded.

import { execFileSync, spawnSync } from "node:child_process";
import { mkdtemp, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, test } from "vitest";
import type { RunRecord } from "../bench/report.js";

const hasPi = spawnSync("pi", ["--version"]).status === 0;

async function bench(...args: string[]): Promise<{ records: RunRecord[]; report: string }> {
	const out = await mkdtemp(join(tmpdir(), "bench-smoke-"));
	const run = (...more: string[]) =>
		execFileSync(process.execPath, ["bench/run.ts", ...more, "--mock", "--out", out], {
			encoding: "utf8",
			stdio: ["ignore", "pipe", "ignore"],
		});
	run(...args);
	const records = (await readFile(join(out, "runs.jsonl"), "utf8"))
		.trim()
		.split("\n")
		.map((line) => JSON.parse(line));
	return { records, report: run("report") };
}

describe.skipIf(!hasPi)("mock smoke run", () => {
	test("both arms of warehouse and bugfix complete, score, count every request and report", async () => {
		const warehouse = await bench("warehouse", "--horizons", "10", "--seeds", "42");
		const bugfix = await bench("bugfix");
		const records = [...warehouse.records, ...bugfix.records];
		expect(records.map((r) => [r.task, r.arm, r.accuracy, r.success, r.errorCalls, r.missingUsage, r.stop])).toEqual([
			["warehouse", "pi-state", 1, null, 0, 0, "settled"],
			["warehouse", "compaction", 1, null, 0, 0, "settled"],
			["bugfix", "pi-state", 1, true, 0, 0, "settled"],
			["bugfix", "compaction", 1, true, 0, 0, "settled"],
		]);
		for (const r of records) {
			const requests = JSON.parse(await readFile(join(r.dir, "mock.json"), "utf8"));
			expect([r.calls, r.summaryCalls]).toEqual([requests.tools + requests.summaries, requests.summaries]);
			expect(r.meanPromptChars).toBeGreaterThan(0);
		}
		const [state, compaction] = bugfix.records;
		expect([state!.contextWindow, state!.compactions]).toEqual([64000, 0]);
		expect(compaction!.compactions).toBeGreaterThan(0);
		expect(compaction!.summaryCalls).toBeGreaterThanOrEqual(compaction!.compactions);
		expect(warehouse.report).toContain("| mock/scripted (off) | — | 10 | pi-state | 1/1 | 1.00 |");
		expect(bugfix.report).toContain(
			"Compaction pressure, mock/scripted (off), context window 64,000: met (1 of 1 valid `compaction` runs compacted)",
		);
	}, 180_000);

	test("a bugfix baseline that succeeds without compacting is kept and reported, with compaction pressure not met", async () => {
		const { records, report } = await bench("bugfix", "--arms", "compaction", "--context-window", "1000000");
		expect(records.map((r) => [r.success, r.compactions])).toEqual([[true, 0]]);
		expect(report).toContain("| mock/scripted (off) | 1,000,000 | — | compaction | 1/1 | 1.00 | 1.00 |");
		expect(report).toContain(
			"Compaction pressure, mock/scripted (off), context window 1,000,000: not met (0 of 1 valid `compaction` runs compacted)",
		);
	}, 120_000);

	test("runs whose every request gets HTTP 401 are excluded", async () => {
		const { records, report } = await bench("warehouse", "--horizons", "10", "--seeds", "42", "--mock-status", "401");
		for (const r of records) expect(r.errorCalls).toBeGreaterThan(0);
		expect(report).toContain(
			"| mock/scripted (off) | — | 10 | pi-state | 0/1 | — | — | — | — | — | — | — | — | 0/0 | — | — | failed model calls ×1 |",
		);
	}, 60_000);
});
