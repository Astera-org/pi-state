/**
 * State-loop configuration, the Σ preamble, and exact member extraction from JSON text.
 * Malformed configuration disables the mode.
 */

/**
 * Caller-supplied configuration. This module, stateboundary.ts, and pairing.ts read
 * no environment variables. Kill-switch and cycle-count parsing fail closed.
 */
export interface StateWindowOptions {
	/**
	 * The operator kill switch in its raw spelling: unset/empty, a recognized affirmative
	 * (`1`/`true`/`yes`/`on`, trimmed and case-folded), a recognized negative
	 * (`0`/`false`/`no`/`off`), or anything else. Parsed here: only an affirmative or
	 * empty/unset allows the mode; a negative or unrecognized value refuses.
	 */
	killSwitch?: string;
	/**
	 * N, raw: unset/empty means the default depth. Otherwise it must be a plain base-10 integer
	 * within 1..MAX_TOOL_CYCLES; anything else turns the mode off. See parseToolCycles.
	 */
	cycles?: string;
}

/** The trailing tool-cycle depth used when N is not configured. Constant; Σ carries anything older. */
export const DEFAULT_TOOL_CYCLES = 1;

/** Maximum trailing cycles. At roughly 500–2000 tokens per cycle, 20 cycles occupy 10–40k tokens. */
export const MAX_TOOL_CYCLES = 20;

/** Precedes Σ in the prompt. */
export const STATE_WINDOW_PREAMBLE =
	"Your durable working state Σ. Earlier turns of this run are not in this prompt; what follows is what survives of them.\n\n";

export interface StateWindowConfig {
	/** N, already parsed and validated. */
	cycles: number;
}

const CYCLES_PATTERN = /^[0-9]+$/;

/**
 * Parses a base-10 integer in 1..MAX_TOOL_CYCLES; at least one cycle keeps the latest
 * observation, including a rejected patch's error, in the prompt. Unset or empty uses
 * DEFAULT_TOOL_CYCLES. Invalid values, including surrounding whitespace, return null
 * and disable the mode; values are never clamped.
 */
export function parseToolCycles(raw: string | undefined): number | null {
	if (raw === undefined || raw === "") return DEFAULT_TOOL_CYCLES;
	if (!CYCLES_PATTERN.test(raw)) return null;
	const n = Number.parseInt(raw, 10);
	if (!Number.isInteger(n) || n < 1 || n > MAX_TOOL_CYCLES) return null;
	return n;
}

const KILL_SWITCH_AFFIRMATIVES = new Set(["1", "true", "yes", "on"]);
const KILL_SWITCH_NEGATIVES = new Set(["0", "false", "no", "off"]);

/**
 * How the kill switch reads: `allow` (unset, empty or an affirmative), `off` (a recognized
 * negative, the operator's decision) or `unrecognized` (any other value). `off` and
 * `unrecognized` both refuse; only `unrecognized` is a fault.
 */
function killSwitch(raw: string | undefined): "allow" | "off" | "unrecognized" {
	if (raw === undefined) return "allow";
	const value = raw.trim().toLowerCase();
	if (value === "" || KILL_SWITCH_AFFIRMATIVES.has(value)) return "allow";
	return KILL_SWITCH_NEGATIVES.has(value) ? "off" : "unrecognized";
}

/** Which condition refused. */
export type StateWindowCondition = "kill-switch" | "cycles";

/** Why the state loop is off, when it is. */
export interface StateWindowOff {
	condition: StateWindowCondition;
	/** False only for a recognized negative kill switch. Invalid switches and cycle counts are faults. */
	fault: boolean;
	reason: string;
}

/** The longest raw value quoted into a diagnostic. */
const MAX_QUOTED = 60;

function quoted(raw: string | undefined): string {
	if (raw === undefined) return "(unset)";
	return JSON.stringify(raw.length > MAX_QUOTED ? `${raw.slice(0, MAX_QUOTED)}…` : raw);
}

/** The mode's configuration, or the condition that turned it off. */
export function stateWindowSetting(options: StateWindowOptions): StateWindowConfig | StateWindowOff {
	const kill = killSwitch(options.killSwitch);
	if (kill !== "allow") {
		return {
			condition: "kill-switch",
			fault: kill === "unrecognized",
			reason:
				kill === "off"
					? `killSwitch=${quoted(options.killSwitch)} — the operator kill switch is off, so the state loop is not installed`
					: `killSwitch=${quoted(options.killSwitch)} is not one of 1/true/yes/on; the kill switch refuses every value it does not recognize`,
		};
	}
	const cycles = parseToolCycles(options.cycles);
	if (cycles === null) {
		return {
			condition: "cycles",
			fault: true,
			reason: `cycles=${quoted(options.cycles)} is not a plain base-10 integer in 1..${MAX_TOOL_CYCLES}`,
		};
	}
	return { cycles };
}

/**
 * The exact bytes of a top-level member's value in a JSON object text, or null when the text
 * is not an object or has no such member.
 *
 * A scanner that tracks string boundaries and backslash escapes, so a `}` or `"doc":` inside
 * a string value does not end the span early. Duplicate keys resolve to the last one,
 * matching JSON.parse.
 */
export function rawJsonMember(text: string, key: string): string | null {
	let i = skipWhitespace(text, 0);
	if (text[i] !== "{") return null;
	i++;
	let found: string | null = null;
	for (;;) {
		i = skipWhitespace(text, i);
		if (text[i] === "}") return found;
		if (text[i] !== '"') return null;
		const keyEnd = scanString(text, i);
		if (keyEnd < 0) return null;
		let name: string;
		try {
			name = JSON.parse(text.slice(i, keyEnd)) as string;
		} catch {
			return null;
		}
		i = skipWhitespace(text, keyEnd);
		if (text[i] !== ":") return null;
		const valueStart = skipWhitespace(text, i + 1);
		const valueEnd = scanValue(text, valueStart);
		if (valueEnd < 0) return null;
		if (name === key) found = text.slice(valueStart, valueEnd);
		i = skipWhitespace(text, valueEnd);
		if (text[i] === ",") {
			i++;
			continue;
		}
		if (text[i] === "}") return found;
		return null;
	}
}

function skipWhitespace(text: string, i: number): number {
	while (i < text.length && (text[i] === " " || text[i] === "\t" || text[i] === "\n" || text[i] === "\r")) i++;
	return i;
}

/** Index just past the string starting at `i`, or -1. */
function scanString(text: string, i: number): number {
	if (text[i] !== '"') return -1;
	i++;
	while (i < text.length) {
		if (text[i] === "\\") {
			i += 2;
			continue;
		}
		if (text[i] === '"') return i + 1;
		i++;
	}
	return -1;
}

/** Index just past the JSON value starting at `i`, or -1. */
function scanValue(text: string, i: number): number {
	const c = text[i];
	if (c === '"') return scanString(text, i);
	if (c === "{" || c === "[") {
		const open = c;
		const close = c === "{" ? "}" : "]";
		let depth = 0;
		while (i < text.length) {
			const ch = text[i]!;
			if (ch === '"') {
				const end = scanString(text, i);
				if (end < 0) return -1;
				i = end;
				continue;
			}
			if (ch === open) depth++;
			else if (ch === close) {
				depth--;
				if (depth === 0) return i + 1;
			}
			i++;
		}
		return -1;
	}
	// number / true / false / null: runs to the next structural delimiter.
	const start = i;
	while (i < text.length && !",}] \t\n\r".includes(text[i]!)) i++;
	return i > start ? i : -1;
}
