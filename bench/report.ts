// Results tables and claim verdicts from run records.

import { MOCK_MODEL } from "./mock.ts";

export type Arm = "pi-state" | "compaction";

export const ARMS: Arm[] = ["pi-state", "compaction"];

/** Table 1's horizons. */
export const HORIZONS = [10, 25, 50, 100, 200];

/** Seeds per arm and horizon a Table 1 verdict needs. */
export const MIN_SEEDS = 5;

export interface RunRecord {
	task: string;
	arm: Arm;
	model: string;
	thinking: string;
	/** The context window the run's `models.json` capped, or null. */
	contextWindow: number | null;
	params: Record<string, number>;
	/** Warehouse: share of correct reports. Bugfix: share of modules fixed. Transcript: null. */
	accuracy: number | null;
	/** Bugfix and transcript: the check passed. Warehouse: null. */
	success: boolean | null;
	/** Model requests: agent calls and compaction summary requests. */
	calls: number;
	/** The compaction summary requests in `calls`. */
	summaryCalls: number;
	/** Requests that failed: agent calls with stop reason `error`, failed summary requests. */
	errorCalls: number;
	/** Completed calls and compactions that reported no prompt tokens. */
	missingUsage: number;
	compactions: number;
	promptTokens: number;
	uncachedPromptTokens: number;
	outputTokens: number;
	/** Mean characters of the messages sent per agent call (bench/extensions/probe.ts). */
	meanPromptChars: number | null;
	wallMs: number;
	stop: string;
	dir: string;
}

/** Why a run measures nothing, or undefined for a valid run: every model request succeeded and
 * reported usage, and the run ended by itself or at its call limit. */
export function invalid(r: RunRecord): string | undefined {
	if (r.stop !== "settled" && r.stop !== "max_calls") return `stop ${r.stop}`;
	if (r.calls === 0) return "no model calls";
	if (r.errorCalls > 0) return "failed model calls";
	if (r.missingUsage > 0) return "calls without usage";
	return undefined;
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

/** One markdown table per task: per model, effort, context window, horizon (Warehouse) and arm,
 * the mean over valid runs; `Compacted` counts the valid runs that compacted, `Excluded` the
 * invalid runs by reason. Under the `bugfix` table, one line per group of the `compaction` arm
 * states whether the compaction pressure the task is for was met: every valid run compacted. */
export function tables(records: RunRecord[]): string {
	const out: string[] = [];
	for (const task of [...new Set(records.map((r) => r.task))]) {
		out.push(
			`### ${task}`,
			"",
			"| Model | Context window | T | Arm | Valid runs | Accuracy | Success | Prompt tokens | Uncached prompt tokens | Output tokens | Calls | Summary calls | Compactions | Compacted | Mean prompt chars | Wall time | Excluded |",
			"| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |",
		);
		const groups = new Map<string, RunRecord[]>();
		const order = (r: RunRecord) => [
			r.model,
			r.thinking,
			String(r.contextWindow ?? 0).padStart(9),
			String(r.params.horizon ?? 0).padStart(9),
			ARMS.indexOf(r.arm),
		];
		const runs = records.filter((r) => r.task === task);
		for (const r of runs.sort((a, b) => JSON.stringify(order(a)).localeCompare(JSON.stringify(order(b))))) {
			const key = JSON.stringify(order(r));
			groups.set(key, [...(groups.get(key) ?? []), r]);
		}
		const pressure: string[] = [];
		for (const group of groups.values()) {
			const { model, thinking, contextWindow, params, arm } = group[0]!;
			const valid = group.filter((r) => invalid(r) === undefined);
			const compacted = valid.filter((r) => r.compactions > 0).length;
			if (task === "bugfix" && arm === "compaction") {
				pressure.push(
					`Compaction pressure, ${model} (${thinking}), context window ${contextWindow === null ? "—" : int(contextWindow)}: ${
						valid.length > 0 && compacted === valid.length ? "met" : "not met"
					} (${compacted} of ${valid.length} valid \`compaction\` runs compacted)`,
				);
			}
			const reasons = group.flatMap((r) => invalid(r) ?? []);
			const cells = [
				`${model} (${thinking})`,
				contextWindow === null ? "—" : int(contextWindow),
				params.horizon ?? "—",
				arm,
				`${valid.length}/${group.length}`,
				fixed(mean(numbers(valid, (r) => r.accuracy))),
				fixed(mean(numbers(valid, (r) => r.success))),
				int(mean(numbers(valid, (r) => r.promptTokens))),
				int(mean(numbers(valid, (r) => r.uncachedPromptTokens))),
				int(mean(numbers(valid, (r) => r.outputTokens))),
				int(mean(numbers(valid, (r) => r.calls))),
				int(mean(numbers(valid, (r) => r.summaryCalls))),
				fixed(mean(numbers(valid, (r) => r.compactions))),
				`${compacted}/${valid.length}`,
				int(mean(numbers(valid, (r) => r.meanPromptChars))),
				duration(mean(numbers(valid, (r) => r.wallMs))),
				[...new Set(reasons)].map((s) => `${s} ×${reasons.filter((x) => x === s).length}`).join(", "),
			];
			out.push(`| ${cells.join(" | ")} |`);
		}
		out.push("", ...pressure.flatMap((line) => [line, ""]));
	}
	return out.join("\n");
}

/** The Warehouse configuration a verdict is judged for. */
export interface ClaimConfig {
	model: string;
	thinking: string;
	shelves: number;
	contextWindow: number | null;
	/** Seeds every arm and horizon needs; at least MIN_SEEDS distinct ones. */
	seeds: number[];
}

/**
 * One line per claim in docs/paper.md's Claims. Table 1's claims are judged from the valid
 * Warehouse runs of `config`, against the figures as docs/paper.md states them, only when both
 * arms have a valid run for each of at least MIN_SEEDS distinct seeds at every horizon; otherwise
 * they are not tested.
 */
export function claims(records: RunRecord[], config: ClaimConfig): string[] {
	const seeds = [...new Set(config.seeds)];
	const table4 =
		"Table 4, highest pass rate and fewest tokens on InterCode CTF, τ-Bench Retail and τ-Bench Airline: not tested: these benchmarks are not part of this harness";
	const titles = [
		"Table 1, accuracy ≥ every baseline at every T (paper, T = 200: 0.94 vs ≤ 0.88)",
		"Table 1, mean prompt 1,736–1,905 chars at every T",
		"Table 1, 122,384 total tokens vs ≥ 2,608,755 at T = 200",
	];
	const runs = records.filter(
		(r) =>
			r.task === "warehouse" &&
			r.model === config.model &&
			r.thinking === config.thinking &&
			r.contextWindow === config.contextWindow &&
			r.params.shelves === config.shelves &&
			invalid(r) === undefined,
	);
	const at = (arm: Arm, t: number) =>
		runs.filter((r) => r.arm === arm && r.params.horizon === t && seeds.includes(r.params.seed!));
	const missing = HORIZONS.flatMap((t) =>
		ARMS.flatMap((arm) =>
			seeds
				.filter((seed) => !at(arm, t).some((r) => r.params.seed === seed))
				.map((seed) => `${arm} T=${t} seed ${seed}`),
		),
	);
	const required = HORIZONS.length * ARMS.length * seeds.length;
	const reason =
		config.model === MOCK_MODEL
			? "the mock is not a model"
			: seeds.length < MIN_SEEDS
				? `${seeds.length} distinct seeds; Table 1 verdicts need ${MIN_SEEDS}`
				: missing.length
					? `${missing.length} of ${required} required runs (${seeds.length} seeds × ${HORIZONS.length} T × ${ARMS.length} arms) missing or invalid, first ${missing[0]}`
					: undefined;
	if (reason !== undefined) return [...titles.map((title) => `${title}: not tested: ${reason}`), table4];

	const verdict = (ok: boolean) => (ok ? "reproduced" : "not reproduced");
	const accuracy = (arm: Arm, t: number) => mean(numbers(at(arm, t), (r) => r.accuracy));
	const chars = HORIZONS.map((t) => mean(numbers(at("pi-state", t), (r) => r.meanPromptChars)));
	const total = (arm: Arm) => mean(numbers(at(arm, 200), (r) => r.promptTokens + r.outputTokens));
	const accuracies = HORIZONS.map(
		(t) => `T=${t} ${fixed(accuracy("pi-state", t))} vs ${fixed(accuracy("compaction", t))}`,
	);
	return [
		`${titles[0]}: ${verdict(HORIZONS.every((t) => accuracy("pi-state", t) >= accuracy("compaction", t)))} (pi-state vs compaction: ${accuracies.join("; ")})`,
		`${titles[1]}: ${verdict(chars.every((c) => c >= 1736 && c <= 1905))} (pi-state: ${HORIZONS.map((t, i) => `T=${t} ${int(chars[i]!)}`).join("; ")})`,
		`${titles[2]}: ${verdict(total("pi-state") <= 122_384 && total("compaction") >= 2_608_755)} (pi-state ${int(total("pi-state"))} vs compaction ${int(total("compaction"))})`,
		table4,
	];
}
