// The Warehouse environment of the reference implementation, `data/warehouse_env.py` at
// ASSERT-KTH/replication-structured-state-extraction@6e88769 (MIT, (c) 2026 Martin Monperrus):
// a scripted stream of inventory events, one per step; after each event the agent reports the
// current totals. Events do not depend on the agent's actions, so an episode is generated up
// front. `Mt19937` reproduces CPython's `random.Random(seed)`, so a seed gives the reference's
// event stream (test/warehouse.test.ts checks this against the reference's output).

/** The reference's TASK_SPEC, verbatim. */
export const TASK_SPEC =
	"You are tracking inventory for a warehouse with a fixed set of numbered " +
	"shelves. Each turn you are told about one event: a shelf was STOREd into " +
	"(now occupied), a shelf was SHIPped out of (now empty), or nothing " +
	"happened (WAIT). You must always report the CURRENT totals after " +
	"incorporating the latest event: how many shelves are occupied right now, " +
	"and how many items have been shipped in total since the start.";

/** The reference's `report` action, as the description of the native tool. */
export const REPORT_DESCRIPTION = "The only action; call it every turn with your current totals.";

/** The result of the last `report` call. */
export const EPISODE_COMPLETE = "Episode complete. Stop.";

/** An observation: the reference's `_render`, with the action named as the native `report` tool. */
export function render(eventNo: number, description: string): string {
	return (
		`Event #${eventNo}: ${description}\n` +
		'Report the CURRENT totals: call report with {"occupied_count": <int>, "shipped_total": <int>}.'
	);
}

/** CPython's MT19937 (`_randommodule.c`) seeded from a non-negative integer below 2^32. */
class Mt19937 {
	private readonly mt = new Uint32Array(624);
	private index = 624;

	constructor(seed: number) {
		if (!Number.isInteger(seed) || seed < 0 || seed >= 2 ** 32) throw new Error(`seed ${seed} is not in [0, 2^32)`);
		const mt = this.mt;
		mt[0] = 19650218;
		for (let i = 1; i < 624; i++) mt[i] = Math.imul(1812433253, mt[i - 1]! ^ (mt[i - 1]! >>> 30)) + i;
		// init_by_array with the one-word key [seed].
		let i = 1;
		for (let k = 624; k > 0; k--) {
			mt[i] = (mt[i]! ^ Math.imul(mt[i - 1]! ^ (mt[i - 1]! >>> 30), 1664525)) + seed;
			if (++i >= 624) {
				mt[0] = mt[623]!;
				i = 1;
			}
		}
		for (let k = 623; k > 0; k--) {
			mt[i] = (mt[i]! ^ Math.imul(mt[i - 1]! ^ (mt[i - 1]! >>> 30), 1566083941)) - i;
			if (++i >= 624) {
				mt[0] = mt[623]!;
				i = 1;
			}
		}
		mt[0] = 0x80000000;
	}

	private next(): number {
		const mt = this.mt;
		if (this.index >= 624) {
			for (let k = 0; k < 624; k++) {
				const y = (mt[k]! & 0x80000000) | (mt[(k + 1) % 624]! & 0x7fffffff);
				mt[k] = mt[(k + 397) % 624]! ^ (y >>> 1) ^ (y & 1 ? 0x9908b0df : 0);
			}
			this.index = 0;
		}
		let y = mt[this.index++]!;
		y ^= y >>> 11;
		y ^= (y << 7) & 0x9d2c5680;
		y ^= (y << 15) & 0xefc60000;
		y ^= y >>> 18;
		return y >>> 0;
	}

	/** `random.Random.choice`: `_randbelow_with_getrandbits(len(items))`. */
	choice<T>(items: readonly T[]): T {
		const k = 32 - Math.clz32(items.length);
		let r = this.next() >>> (32 - k);
		while (r >= items.length) r = this.next() >>> (32 - k);
		return items[r]!;
	}
}

export interface Episode {
	/** The description of event #(k+1), e.g. `STORE shelf_003`. */
	events: string[];
	/** The correct `[occupied_count, shipped_total]` after event #(k+1). */
	truth: Array<[number, number]>;
}

/** The reference's `WarehouseEnv(nShelves, horizon, seed)`: its `horizon` events and `gt_log`. */
export function episode(nShelves: number, horizon: number, seed: number): Episode {
	const rng = new Mt19937(seed);
	const occupied = new Array<boolean>(nShelves).fill(false);
	let shipped = 0;
	const out: Episode = { events: [], truth: [] };
	const shelf = (i: number) => `shelf_${String(i).padStart(3, "0")}`;
	for (let t = 0; t < horizon; t++) {
		const empty = occupied.flatMap((occ, i) => (occ ? [] : [i]));
		const full = occupied.flatMap((occ, i) => (occ ? [i] : []));
		const kind = rng.choice([...(empty.length ? ["STORE"] : []), ...(full.length ? ["SHIP"] : []), "WAIT"]);
		if (kind === "STORE") {
			const i = rng.choice(empty);
			occupied[i] = true;
			out.events.push(`STORE ${shelf(i)}`);
		} else if (kind === "SHIP") {
			const i = rng.choice(full);
			occupied[i] = false;
			shipped++;
			out.events.push(`SHIP ${shelf(i)}`);
		} else out.events.push("WAIT (no change)");
		out.truth.push([occupied.filter(Boolean).length, shipped]);
	}
	return out;
}

/** One executed `report` call's arguments. */
export interface Report {
	occupied_count?: unknown;
	shipped_total?: unknown;
}

/** The reference's `score`: the share of the `truth.length` events whose report matches. A
 * missing report (the run ended early) counts as wrong. */
export function accuracy(truth: ReadonlyArray<[number, number]>, reports: readonly Report[]): number {
	const correct = truth.filter(
		([occ, shipped], k) => reports[k]?.occupied_count === occ && reports[k]?.shipped_total === shipped,
	);
	return truth.length === 0 ? 0 : correct.length / truth.length;
}
