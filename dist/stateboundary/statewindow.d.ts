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
export declare const DEFAULT_TOOL_CYCLES = 1;
/** Maximum trailing cycles. At roughly 500–2000 tokens per cycle, 20 cycles occupy 10–40k tokens. */
export declare const MAX_TOOL_CYCLES = 20;
/** Precedes Σ in the prompt. */
export declare const STATE_WINDOW_PREAMBLE = "Your durable working state \u03A3. Earlier turns of this run are not in this prompt; what follows is what survives of them.\n\n";
export interface StateWindowConfig {
    /** N, already parsed and validated. */
    cycles: number;
}
/**
 * Parses a base-10 integer in 1..MAX_TOOL_CYCLES; at least one cycle keeps the latest
 * observation, including a rejected patch's error, in the prompt. Unset or empty uses
 * DEFAULT_TOOL_CYCLES. Invalid values, including surrounding whitespace, return null
 * and disable the mode; values are never clamped.
 */
export declare function parseToolCycles(raw: string | undefined): number | null;
/** Which condition refused. */
export type StateWindowCondition = "kill-switch" | "cycles";
/** Why the state loop is off, when it is. */
export interface StateWindowOff {
    condition: StateWindowCondition;
    /** False only for a recognized negative kill switch. Invalid switches and cycle counts are faults. */
    fault: boolean;
    reason: string;
}
/** The mode's configuration, or the condition that turned it off. */
export declare function stateWindowSetting(options: StateWindowOptions): StateWindowConfig | StateWindowOff;
/**
 * The exact bytes of a top-level member's value in a JSON object text, or null when the text
 * is not an object or has no such member.
 *
 * A scanner that tracks string boundaries and backslash escapes, so a `}` or `"doc":` inside
 * a string value does not end the span early. Duplicate keys resolve to the last one,
 * matching JSON.parse.
 */
export declare function rawJsonMember(text: string, key: string): string | null;
//# sourceMappingURL=statewindow.d.ts.map