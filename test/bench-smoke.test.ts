// The harness end to end against the scripted mock model, through the `pi` on PATH (skipped
// without one): both arms of the Warehouse (T = 10) and bugfix tasks run, score and report.

import { execFileSync, spawnSync } from "node:child_process";
import { mkdtemp, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, test } from "vitest";
import type { RunRecord } from "../bench/report.js";

const hasPi = spawnSync("pi", ["--version"]).status === 0;

describe.skipIf(!hasPi)("mock smoke run", () => {
	test("both arms of warehouse and bugfix complete, score and report", async () => {
		const out = await mkdtemp(join(tmpdir(), "bench-smoke-"));
		const bench = (...args: string[]) =>
			execFileSync(process.execPath, ["bench/run.ts", ...args, "--mock", "--out", out], {
				encoding: "utf8",
				stdio: ["ignore", "pipe", "ignore"],
			});
		bench("warehouse", "--horizons", "10", "--seeds", "42");
		bench("bugfix");
		const records: RunRecord[] = (await readFile(join(out, "runs.jsonl"), "utf8"))
			.trim()
			.split("\n")
			.map((line) => JSON.parse(line));
		expect(records.map((r) => [r.task, r.arm, r.accuracy, r.success, r.calls, r.compactions, r.stop])).toEqual([
			["warehouse", "pi-state", 1, null, 10, 0, "settled"],
			["warehouse", "compaction", 1, null, 10, 0, "settled"],
			["bugfix", "pi-state", 1, true, 22, 0, "settled"],
			["bugfix", "compaction", 1, true, 22, 0, "settled"],
		]);
		for (const r of records) expect(r.meanPromptChars).toBeGreaterThan(0);
		expect(bench("report")).toContain("| mock/scripted (off) | 10 | pi-state | 1 | 1.00 |");
	}, 120_000);
});
