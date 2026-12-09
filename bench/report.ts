// Results tables and claim verdicts from run records.

export type Arm = "pi-state" | "compaction";

export const ARMS: Arm[] = ["pi-state", "compaction"];

/** Table 1's horizons. */
export const HORIZONS = [10, 25, 50, 100, 200];

export interface RunRecord {
	task: string;
	arm: Arm;
	model: string;
	thinking: string;
	params: Record<string, number>;
	/** Warehouse: share of correct reports. Bugfix: share of modules fixed. Transcript: null. */
	accuracy: number | null;
	/** Bugfix and transcript: the check passed. Warehouse: null. */
	success: boolean | null;
	calls: number;
	errorCalls: number;
	compactions: number;
	promptTokens: number;
	uncachedPromptTokens: number;
	outputTokens: number;
	/** Mean characters of the messages sent per model call (bench/extensions/probe.ts). */
	meanPromptChars: number | null;
	wallMs: number;
	stop: string;
	dir: string;
}

const mean = (values: number[]) => (values.length ? values.reduce((a, b) => a + b, 0) / values.length : Number.NaN);
const int = (n: number) => (Number.isNaN(n) ? "—" : Math.round(n).toLocaleString("en-US"));
const fixed = (n: number) => (Number.isNaN(n) ? "—" : n.toFixed(2));
const duration = (ms: number) =>
	Number.isNaN(ms) ? "—" : `${Math.floor(ms / 60000)}m${String(Math.round((ms % 60000) / 1000)).padStart(2, "0")}s`;
const numbers = (runs: RunRecord[], value: (r: RunRecord) => number | boolean | null) =>
	runs
		.map(value)
		.filter((v) => v !== null)
		.map(Number);

/** One markdown table per task: per model, horizon (Warehouse) and arm, the mean over runs. */
export function tables(records: RunRecord[]): string {
	const out: string[] = [];
	for (const task of [...new Set(records.map((r) => r.task))]) {
		const runs = records.filter((r) => r.task === task);
		out.push(
			`### ${task}`,
			"",
			"| Model | T | Arm | Runs | Accuracy | Success | Prompt tokens | Uncached prompt tokens | Output tokens | Calls | Compactions | Mean prompt chars | Wall time | Stops |",
			"| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |",
		);
		const groups = new Map<string, RunRecord[]>();
		const order = (r: RunRecord) => [
			r.model,
			r.thinking,
			String(r.params.horizon ?? 0).padStart(9),
			ARMS.indexOf(r.arm),
		];
		for (const r of [...runs].sort((a, b) => JSON.stringify(order(a)).localeCompare(JSON.stringify(order(b))))) {
			const key = JSON.stringify(order(r));
			groups.set(key, [...(groups.get(key) ?? []), r]);
		}
		for (const group of groups.values()) {
			const { model, thinking, params, arm } = group[0]!;
			const stops = [...new Set(group.map((r) => r.stop))].map(
				(s) => `${s} ×${group.filter((r) => r.stop === s).length}`,
			);
			const cells = [
				`${model} (${thinking})`,
				params.horizon ?? "—",
				arm,
				group.length,
				fixed(mean(numbers(group, (r) => r.accuracy))),
				fixed(mean(numbers(group, (r) => r.success))),
				int(mean(numbers(group, (r) => r.promptTokens))),
				int(mean(numbers(group, (r) => r.uncachedPromptTokens))),
				int(mean(numbers(group, (r) => r.outputTokens))),
				int(mean(numbers(group, (r) => r.calls))),
				fixed(mean(numbers(group, (r) => r.compactions))),
				int(mean(numbers(group, (r) => r.meanPromptChars))),
				duration(mean(numbers(group, (r) => r.wallMs))),
				stops.join(", "),
			];
			out.push(`| ${cells.join(" | ")} |`);
		}
		out.push("");
	}
	return out.join("\n");
}

/** One line per claim in docs/paper.md's Claims, judged from `model`'s Warehouse runs. */
export function claims(records: RunRecord[], model: string): string[] {
	const runs = records.filter((r) => r.task === "warehouse" && r.model === model);
	const at = (arm: Arm, horizon: number) => runs.filter((r) => r.arm === arm && r.params.horizon === horizon);
	const missing = HORIZONS.flatMap((t) => ARMS.filter((arm) => at(arm, t).length === 0).map((arm) => `${arm} T=${t}`));
	const untested = `not tested: no ${model} Warehouse runs${runs.length ? ` for ${missing.join(", ")}` : ""}`;
	const lines: string[] = [];

	const accuracy = (arm: Arm, t: number) => mean(numbers(at(arm, t), (r) => r.accuracy));
	const accuracies = HORIZONS.map(
		(t) => `T=${t} ${fixed(accuracy("pi-state", t))} vs ${fixed(accuracy("compaction", t))}`,
	);
	lines.push(
		`Table 1, accuracy ≥ every baseline at every T: ${
			missing.length
				? untested
				: `${HORIZONS.every((t) => accuracy("pi-state", t) >= accuracy("compaction", t)) ? "reproduced" : "not reproduced"} (pi-state vs compaction: ${accuracies.join("; ")})`
		}`,
	);

	const chars = HORIZONS.map((t) => mean(numbers(at("pi-state", t), (r) => r.meanPromptChars)));
	const spread = Math.max(...chars) / Math.min(...chars);
	lines.push(
		`Table 1, mean prompt 1,736–1,905 chars at every T (judged as a max/min ratio ≤ 1905/1736): ${
			missing.length
				? untested
				: `${spread <= 1905 / 1736 ? "reproduced" : "not reproduced"} (pi-state mean prompt chars ${chars.map(int).join(", ")}; ratio ${spread.toFixed(3)})`
		}`,
	);

	const total = (arm: Arm) => mean(numbers(at(arm, 200), (r) => r.promptTokens + r.outputTokens));
	lines.push(
		`Table 1, fewer total tokens at T = 200 (122,384 vs ≥ 2,608,755): ${
			missing.length
				? untested
				: `${total("pi-state") < total("compaction") ? "reproduced" : "not reproduced"} (${int(total("pi-state"))} vs ${int(total("compaction"))})`
		}`,
	);

	lines.push(
		"Table 4, highest pass rate and fewest tokens on InterCode CTF, τ-Bench Retail and τ-Bench Airline: not tested: these benchmarks are not part of this harness",
	);
	return lines;
}
