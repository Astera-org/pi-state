/**
 * The state loop's kill switch, and exact member extraction from JSON text. An unrecognized
 * kill switch disables the mode.
 */
const KILL_SWITCH_AFFIRMATIVES = new Set(["1", "true", "yes", "on"]);
const KILL_SWITCH_NEGATIVES = new Set(["0", "false", "no", "off"]);
/**
 * How the kill switch reads: `allow` (unset, empty or an affirmative), `off` (a recognized
 * negative, the operator's decision) or `unrecognized` (any other value). `off` and
 * `unrecognized` both refuse; only `unrecognized` is a fault.
 */
function killSwitch(raw) {
    if (raw === undefined)
        return "allow";
    const value = raw.trim().toLowerCase();
    if (value === "" || KILL_SWITCH_AFFIRMATIVES.has(value))
        return "allow";
    return KILL_SWITCH_NEGATIVES.has(value) ? "off" : "unrecognized";
}
/** The longest raw value quoted into a diagnostic. */
const MAX_QUOTED = 60;
function quoted(raw) {
    if (raw === undefined)
        return "(unset)";
    return JSON.stringify(raw.length > MAX_QUOTED ? `${raw.slice(0, MAX_QUOTED)}…` : raw);
}
/** Why the kill switch turns the mode off, or undefined when it allows it. */
export function stateWindowOff(options) {
    const kill = killSwitch(options.killSwitch);
    if (kill === "allow")
        return undefined;
    return {
        fault: kill === "unrecognized",
        reason: kill === "off"
            ? `killSwitch=${quoted(options.killSwitch)} — the operator kill switch is off, so the state loop is not installed`
            : `killSwitch=${quoted(options.killSwitch)} is not one of 1/true/yes/on; the kill switch refuses every value it does not recognize`,
    };
}
/** Prefix of the install-time refusal report. */
const STATE_BOUNDARY_SOURCE = "pi-state-loop";
/**
 * Install-time refusal report. `[condition=… fault=…]` is parsed from stderr;
 * the leading text is for display. fault=false identifies an operator-set kill switch.
 */
export function stateBoundaryNotInstalled(off) {
    const lead = off.fault ? "state loop NOT INSTALLED" : "state loop off by operator configuration";
    return `[${STATE_BOUNDARY_SOURCE}] ${lead} [condition=kill-switch fault=${off.fault ? "yes" : "no"}]: ${off.reason}`;
}
/**
 * The exact bytes of a top-level member's value in a JSON object text, or null when the text
 * is not an object or has no such member.
 *
 * A scanner that tracks string boundaries and backslash escapes, so a `}` or `"doc":` inside
 * a string value does not end the span early. Duplicate keys resolve to the last one,
 * matching JSON.parse.
 */
export function rawJsonMember(text, key) {
    let i = skipWhitespace(text, 0);
    if (text[i] !== "{")
        return null;
    i++;
    let found = null;
    for (;;) {
        i = skipWhitespace(text, i);
        if (text[i] === "}")
            return found;
        if (text[i] !== '"')
            return null;
        const keyEnd = scanString(text, i);
        if (keyEnd < 0)
            return null;
        let name;
        try {
            name = JSON.parse(text.slice(i, keyEnd));
        }
        catch {
            return null;
        }
        i = skipWhitespace(text, keyEnd);
        if (text[i] !== ":")
            return null;
        const valueStart = skipWhitespace(text, i + 1);
        const valueEnd = scanValue(text, valueStart);
        if (valueEnd < 0)
            return null;
        if (name === key)
            found = text.slice(valueStart, valueEnd);
        i = skipWhitespace(text, valueEnd);
        if (text[i] === ",") {
            i++;
            continue;
        }
        if (text[i] === "}")
            return found;
        return null;
    }
}
function skipWhitespace(text, i) {
    while (i < text.length && (text[i] === " " || text[i] === "\t" || text[i] === "\n" || text[i] === "\r"))
        i++;
    return i;
}
/** Index just past the string starting at `i`, or -1. */
function scanString(text, i) {
    if (text[i] !== '"')
        return -1;
    i++;
    while (i < text.length) {
        if (text[i] === "\\") {
            i += 2;
            continue;
        }
        if (text[i] === '"')
            return i + 1;
        i++;
    }
    return -1;
}
/** Index just past the JSON value starting at `i`, or -1. */
function scanValue(text, i) {
    const c = text[i];
    if (c === '"')
        return scanString(text, i);
    if (c === "{" || c === "[") {
        const open = c;
        const close = c === "{" ? "}" : "]";
        let depth = 0;
        while (i < text.length) {
            const ch = text[i];
            if (ch === '"') {
                const end = scanString(text, i);
                if (end < 0)
                    return -1;
                i = end;
                continue;
            }
            if (ch === open)
                depth++;
            else if (ch === close) {
                depth--;
                if (depth === 0)
                    return i + 1;
            }
            i++;
        }
        return -1;
    }
    // number / true / false / null: runs to the next structural delimiter.
    const start = i;
    while (i < text.length && !",}] \t\n\r".includes(text[i]))
        i++;
    return i > start ? i : -1;
}
//# sourceMappingURL=statewindow.js.map