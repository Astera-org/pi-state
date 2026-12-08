/**
 * Paper mode: the prompt is rebuilt on every model call as [Σ, newest user turn, last N
 * complete tool cycles, the commit reminder], and every action must arrive with a `state_commit`;
 * `state_get` is exempt. Nothing here calls `replaceTranscript`; pi's transcript is left as is
 * and only the per-call context is projected.
 *
 * Paper terms: P is the system prompt (PAPER_CONTRACT appended), Σ_t is the Σ message,
 * O_t is the trailing cycles.
 */
import { boundaryMessages, segmentCycles } from "./stateboundary.js";
import { isStateCommitToolName, isStateGetToolName, quoted, sigmaFromResult, stateCommitCache, stateWindowSetting, } from "./statewindow.js";
export const PAPER_CONTRACT = "You are an execution agent working from a persisted state. You do NOT see earlier turns: " +
    "each model call shows only your durable state Σ (the first message), the user's request, and the latest tool results. " +
    "Everything else has been discarded.\n\n" +
    "Persist everything you will need later (plans, findings, progress, file paths, decisions) with state_commit; nothing else survives. " +
    "state_commit merges a patch onto Σ; a null value deletes a key. Pass the version shown in Σ.\n\n" +
    "Call state_commit in the same message as each action (every other tool call except state_get).";
export const PAPER_COMMIT_REQUIRED_REASON = "this action was refused: every action needs a state_commit in the same message. " +
    "Call state_commit with the version shown in Σ, then repeat this action.";
/** Restated after the projected window, where a long tail of tool output buries the system prompt. */
export const PAPER_COMMIT_REMINDER = "Call state_commit in the same message as every action (state_get excepted); anything else is discarded.";
const POSITIVE_INTEGER = /^[1-9][0-9]*$/;
/** `paper` for unset, empty or `paper`, `boundary` for `boundary`, otherwise the refusal. */
export function stateModeSetting(raw) {
    if (raw === undefined || raw === "" || raw === "paper")
        return "paper";
    if (raw === "boundary")
        return "boundary";
    return {
        condition: "state-mode",
        fault: true,
        reason: `mode=${quoted(raw)} is not one of boundary/paper`,
    };
}
function parseRequireCommit(raw) {
    if (raw === undefined || raw === "")
        return "every";
    if (raw === "every" || raw === "off")
        return raw;
    if (!POSITIVE_INTEGER.test(raw))
        return null;
    const k = Number(raw);
    return Number.isSafeInteger(k) ? k : null;
}
/** Paper configuration, or the condition that refused it. The kill switch and cycle parsing are the boundary mode's. */
export function paperSetting(options) {
    const window = stateWindowSetting({ enabled: true, killSwitch: options.killSwitch, cycles: options.cycles });
    if ("condition" in window)
        return window;
    const requireCommit = parseRequireCommit(options.requireCommit);
    if (requireCommit === null) {
        return {
            condition: "require-commit",
            fault: true,
            reason: `requireCommit=${quoted(options.requireCommit)} is not one of every/off or a positive integer`,
        };
    }
    return { cycles: window.cycles, requireCommit };
}
const EMPTY_SIGMA = { toolCallId: "", text: "", version: 0, versionText: "0", doc: "{}" };
const NO_REFUSALS = new Set();
/** True when every tool result of a complete cycle answers a call named in `refused`. */
function refusedCycle(messages, cycle, refused) {
    for (let i = cycle.start; i <= cycle.end; i++) {
        const message = messages[i];
        if (message.role !== "toolResult")
            continue;
        if (typeof message.toolCallId !== "string" || !refused.has(message.toolCallId))
            return false;
    }
    return true;
}
/**
 * Depth handed to `boundaryMessages`: the last `cycles` cycles that produced a real result, plus
 * every cycle after them, so a refused cycle does not evict the last real output. Only cycles
 * after the newest user turn count. `cycles` comes back unchanged when nothing was refused or the
 * tail cannot be paired, which leaves `boundaryMessages` to report that refusal.
 */
function windowDepth(messages, cycles, refused) {
    if (cycles === 0 || refused.size === 0)
        return cycles;
    const segmented = segmentCycles(messages);
    if ("reason" in segmented)
        return cycles;
    let tailStart = messages.length;
    for (let i = messages.length - 1; i >= 0; i--) {
        if (messages[i].role === "user") {
            tailStart = i + 1;
            break;
        }
    }
    const tail = segmented.cycles.filter((c) => c.start >= tailStart);
    const real = tail.filter((c) => !refusedCycle(messages, c, refused));
    // Nothing real to protect: the window stays at N.
    if (real.length === 0)
        return cycles;
    const keepFrom = real.length > cycles ? real[real.length - cycles].start : tailStart;
    const kept = tail.filter((c) => c.start >= keepFrom);
    return kept.length;
}
/**
 * [Σ, newest user turn, last N complete cycles, the commit reminder]. Σ is `{}` at version 0
 * before any commit. `refused` names the tool calls pi refused; see `windowDepth`. When the
 * trailing window is dropped (N=0, or it cannot be paired), the newest user turn still follows Σ.
 */
export function paperMessages(sigma, cycles, messages, timestamp, refused = NO_REFUSALS) {
    const plan = boundaryMessages(sigma ?? EMPTY_SIGMA, windowDepth(messages, cycles, refused), messages, timestamp);
    const narrowed = plan.narrowed === undefined ? {} : { narrowed: plan.narrowed };
    const reminder = { role: "user", content: PAPER_COMMIT_REMINDER, timestamp };
    if (plan.messages.length > 1)
        return { messages: [...plan.messages, reminder], ...narrowed };
    const newestUser = messages.filter((m) => m.role === "user").at(-1);
    const kept = newestUser === undefined ? plan.messages : [...plan.messages, newestUser];
    return { messages: [...kept, reminder], ...narrowed };
}
function toolCallNames(message) {
    if (message.role !== "assistant" || !Array.isArray(message.content))
        return null;
    const names = message.content
        .filter((b) => b !== null && typeof b === "object" && b.type === "toolCall")
        .map((b) => b.name);
    return names.length === 0 ? null : names;
}
/**
 * Registers the paper-mode handlers: the contract on `before_agent_start`, the projection on
 * `context`, and, unless `requireCommit` is `off`, the commit requirement on `tool_call`,
 * driven by the tool calls of each finalized assistant message (`message_end`).
 */
export function installPaperMode(pi, config, deps = {}) {
    const log = deps.log ?? ((message) => console.error(message));
    const sigmaOf = deps.sigma ?? (() => stateCommitCache().latest());
    const now = deps.now ?? Date.now;
    const { requireCommit } = config;
    // Consecutive tool-call messages without a state_commit, and whether the latest one had one.
    let commitless = 0;
    let latestHasCommit = true;
    // Calls this handler refused, by id. Their cycles carry no output of the agent's own, so the
    // projection reads them as not counting toward N (see paperMessages).
    const refused = new Set();
    pi.on("before_agent_start", (event) => {
        commitless = 0;
        latestHasCommit = true;
        refused.clear();
        return { systemPrompt: `${event.systemPrompt}\n\n${PAPER_CONTRACT}` };
    });
    pi.on("context", (event) => {
        const held = event.messages;
        const projected = paperMessages(sigmaFromResult(sigmaOf()), config.cycles, held, now(), refused);
        if (projected.narrowed !== undefined)
            log(`[pi-state] trailing cycles dropped: ${projected.narrowed}`);
        return { messages: projected.messages };
    });
    if (requireCommit === "off")
        return;
    pi.on("message_end", (event) => {
        const names = toolCallNames(event.message);
        if (names === null || names.every(isStateGetToolName))
            return undefined;
        latestHasCommit = names.some(isStateCommitToolName);
        commitless = latestHasCommit ? 0 : commitless + 1;
        return undefined;
    });
    pi.on("tool_call", (event) => {
        const e = event;
        if (latestHasCommit || isStateCommitToolName(e.toolName) || isStateGetToolName(e.toolName))
            return undefined;
        if (requireCommit !== "every" && commitless < requireCommit)
            return undefined;
        if (typeof e.toolCallId === "string" && e.toolCallId !== "")
            refused.add(e.toolCallId);
        return { block: true, reason: PAPER_COMMIT_REQUIRED_REASON };
    });
}
//# sourceMappingURL=paper.js.map