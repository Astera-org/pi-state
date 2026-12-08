/**
 * Paper mode: the prompt is rebuilt on every model call as [Σ, newest user turn, last N
 * complete tool cycles, the commit reminder], and every action must arrive with a `state_commit`;
 * `state_get` is exempt. Nothing here calls `replaceTranscript`; pi's transcript is left as is
 * and only the per-call context is projected.
 *
 * Paper terms: P is the system prompt (PAPER_CONTRACT appended), Σ_t is the Σ message,
 * O_t is the trailing cycles.
 */
import { type BoundaryAPI, type BoundaryDeps } from "./stateboundary.js";
import { type Sigma, type StateWindowOff } from "./statewindow.js";
export type StateMode = "boundary" | "paper";
/** `every`: each commit-less message blocks. `off`: never. A number K: blocks once K consecutive messages had no commit. */
export type RequireCommit = "every" | "off" | number;
export interface PaperConfig {
    cycles: number;
    requireCommit: RequireCommit;
}
/** Raw spellings, as read from the environment. */
export interface PaperOptions {
    killSwitch?: string;
    cycles?: string;
    requireCommit?: string;
}
export declare const PAPER_CONTRACT: string;
export declare const PAPER_COMMIT_REQUIRED_REASON: string;
/** A state_commit pi refused holds the action until one succeeds. */
export declare const PAPER_COMMIT_HELD_REASON: string;
/**
 * The message's own state_commit names a version older than the newest commit proven here. The
 * store's version only moves forward, so that commit cannot land. A commit naming a version at or
 * above Σ is admitted: an independent write can have moved the store there, and only the store
 * knows.
 */
export declare const PAPER_COMMIT_STALE_REASON: string;
/** A message's state_commit licenses one action; the actions after it are refused with this. */
export declare const PAPER_COMMIT_LICENSE_REASON = "this action was refused: a state_commit licenses one action. Send it in its own message with a state_commit.";
/** Restated after the projected window, where a long tail of tool output buries the system prompt. */
export declare const PAPER_COMMIT_REMINDER: string;
/** `paper` for unset, empty or `paper`, `boundary` for `boundary`, otherwise the refusal. */
export declare function stateModeSetting(raw: string | undefined): StateMode | StateWindowOff;
/** Paper configuration, or the condition that refused it. The kill switch and cycle parsing are the boundary mode's. */
export declare function paperSetting(options: PaperOptions): PaperConfig | StateWindowOff;
/** Message shape read here; messages pass through by reference. */
interface PiMessage {
    role?: unknown;
    content?: unknown;
    /** `ToolResultMessage.toolCallId` — the call this result answers. */
    toolCallId?: unknown;
    /** `ToolResultMessage.toolName` — the tool the result answers for. */
    toolName?: unknown;
    /** Set on the reminder the projection appends. */
    timestamp?: unknown;
}
/**
 * [Σ, newest user turn, last N complete cycles, the commit reminder]. Σ is `{}` at version 0
 * before any commit. `refused` names the tool calls pi refused; see `windowOf`. When the
 * trailing window is dropped (N=0, or it cannot be paired), the newest user turn still follows Σ.
 */
export declare function paperMessages(sigma: Sigma | null, cycles: number, messages: readonly PiMessage[], timestamp: number, refused?: ReadonlySet<string>): {
    messages: PiMessage[];
    narrowed?: string;
};
export interface PaperDeps extends Pick<BoundaryDeps, "sigma" | "now" | "log"> {
}
/**
 * Registers the paper-mode handlers: the contract on `before_agent_start`, the projection on
 * `context`, and, unless `requireCommit` is `off`, the commit requirement on `tool_call`, driven by
 * the tool calls of each finalized assistant message (`message_end`) and by what pi reports for
 * each `state_commit` (`tool_result`).
 *
 * The gate holds an action when Σ is not proven current: a commit pi refused, or one whose result
 * never arrived, holds every later action until a commit succeeds; a commit naming a version older
 * than Σ holds its own action, since the store's version only moves forward. It never holds a
 * commit that may land. In parallel execution it cannot hold the sibling of a message's own commit
 * beyond the one action that commit licenses: pi preflights the whole batch before executing any of
 * it, so that commit's outcome is unknown at `tool_call` time. A call another tool issued
 * (codemode) takes its parent's admission.
 */
export declare function installPaperMode(pi: BoundaryAPI, config: PaperConfig, deps?: PaperDeps): void;
export {};
//# sourceMappingURL=paper.d.ts.map