/**
 * Paper mode: the prompt is rebuilt on every model call as [Σ, newest user turn, last N
 * complete tool cycles], and each assistant message is one step: a state patch ΔΣ_t and one
 * action a_t (step.ts). ΔΣ_t is applied at `message_end`, before a_t runs. A message without
 * a tool call is the final step: its ΔΣ_t is applied and the run ends.
 * pi's transcript keeps every message; only the per-call context is projected.
 *
 * Paper terms: P is the system prompt (PAPER_CONTRACT and the patch schema appended),
 * Σ_t is the Σ message, O_t is the trailing cycles.
 */
import { type BoundaryAPI } from "./stateboundary.js";
import type { StateWindowConfig } from "./statewindow.js";
export declare const PAPER_CONTRACT: string;
/** Prefixes the error a rejected patch returns as the next observation. */
export declare const PATCH_REJECTED = "state_patch rejected; \u03A3 is unchanged";
/** Message shape read here; messages pass through by reference. */
interface PiMessage {
    role?: unknown;
    content?: unknown;
    stopReason?: unknown;
    toolCallId?: unknown;
    isError?: unknown;
}
/** The first block of the user message that carries O_t. */
export declare const OBSERVATION_PREAMBLE = "The result of your last action:";
/**
 * [Σ, newest user turn, last N complete cycles]. `sigma` is Σ's JSON text. When the trailing
 * window is dropped (N=0, or it cannot be paired), Σ is followed by the newest user turn and a
 * user message carrying O_t's text and images, so the latest observation, a rejected patch's
 * error included, stays in the prompt.
 */
export declare function paperMessages(sigma: string, cycles: number, messages: readonly PiMessage[], timestamp: number): {
    messages: PiMessage[];
    narrowed?: string;
};
/** Σ storage. `ctx` is the context pi passes to the handler. */
export interface PaperStore {
    /** Σ_t as JSON text. */
    read(ctx: unknown): Promise<string>;
    /** Validates ΔΣ_t (JSON text), merges it into Σ (Eq. 4), checks the byte cap, and stores
     * the result. Throws the validation error and leaves Σ unchanged. */
    apply(ctx: unknown, patch: string): Promise<void>;
    /** The patch's schema and Σ's byte cap, as text for P. */
    schema(): string;
}
export interface PaperDeps {
    now?: () => number;
    log?: (message: string) => void;
}
/**
 * Registers the paper-mode handlers:
 * - `before_agent_start`: appends the contract and the patch schema to the system prompt;
 * - `context`: the projection;
 * - `message_end` of an assistant message: the step. ΔΣ_t is applied; the patch block and every
 *   tool call after the first are removed;
 * - after a rejected ΔΣ_t, the error is the next observation (§7): `tool_call` blocks a_t, and
 *   `message_end` of a_t's result puts the error first even when pi answered the call before
 *   `tool_call` (unknown tool, invalid arguments). A message without a tool call is retried:
 *   `turn_end` appends the error as a message and continues the run;
 * - `session_before_compact`: cancels pi's compaction (§3: no history).
 */
export declare function installPaperMode(pi: BoundaryAPI, config: StateWindowConfig, store: PaperStore, deps?: PaperDeps): void;
export {};
//# sourceMappingURL=paper.d.ts.map