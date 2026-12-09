/**
 * The state loop's kill switch, and exact member extraction from JSON text. An unrecognized
 * kill switch disables the mode.
 */
/**
 * Caller-supplied configuration. This module reads no environment variables.
 */
export interface StateWindowOptions {
    /**
     * The operator kill switch in its raw spelling: unset/empty, a recognized affirmative
     * (`1`/`true`/`yes`/`on`, trimmed and case-folded), a recognized negative
     * (`0`/`false`/`no`/`off`), or anything else. Only an affirmative or empty/unset allows
     * the mode; a negative or unrecognized value refuses.
     */
    killSwitch?: string;
}
/** Why the state loop is off, when it is. */
export interface StateWindowOff {
    /** False only for a recognized negative kill switch. An unrecognized one is a fault. */
    fault: boolean;
    reason: string;
}
/** Why the kill switch turns the mode off, or undefined when it allows it. */
export declare function stateWindowOff(options: StateWindowOptions): StateWindowOff | undefined;
/**
 * Install-time refusal report. `[condition=… fault=…]` is parsed from stderr;
 * the leading text is for display. fault=false identifies an operator-set kill switch.
 */
export declare function stateBoundaryNotInstalled(off: StateWindowOff): string;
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