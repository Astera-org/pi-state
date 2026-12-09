/**
 * Paper mode: every model call's context is A_t = (P, Σ_t, O_t) (§3, Eq. 2), rebuilt from the
 * newest user message (the task, part of P), Σ_t and O_t; nothing from earlier steps. Each
 * assistant message is one step: a state patch ΔΣ_t and one action a_t (step.ts). ΔΣ_t is
 * applied at `message_end`, before a_t runs. A message without a tool call is the final step:
 * its ΔΣ_t is applied and the run ends. pi's transcript keeps every message.
 *
 * P is also the system prompt with PAPER_CONTRACT and the patch schema appended, and the tool
 * catalog; pi restores both after `context`.
 */
export declare const PAPER_CONTRACT: string;
/** Prefixes the error a rejected patch returns as the next observation. */
export declare const PATCH_REJECTED = "state_patch rejected; \u03A3 is unchanged";
/** Heads Σ_t in the user message that carries Σ_t and O_t. */
export declare const STATE_HEADING = "## Current state (\u03A3)";
/** Heads O_t in the user message that carries Σ_t and O_t. */
export declare const OBSERVATION_HEADING = "## Latest observation";
/** Message shape read here. */
interface PiMessage {
    role?: unknown;
    content?: unknown;
    stopReason?: unknown;
    toolCallId?: unknown;
    isError?: unknown;
    customType?: unknown;
}
/**
 * The context of one model call: the newest user message, then one user message holding Σ_t
 * under STATE_HEADING and O_t under OBSERVATION_HEADING. O_t is the text and images of the
 * outcome of the last assistant message after the newest user message, without that assistant
 * message; absent when it has none. No other message is sent. `sigma` is Σ_t's JSON text.
 */
export declare function paperMessages(sigma: string, messages: readonly PiMessage[], timestamp: number): PiMessage[];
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
}
/** The slice of pi's extension API paper mode drives. */
export interface BoundaryAPI {
    on(event: string, handler: (event: unknown, ctx: unknown) => unknown): void;
}
/**
 * Registers the paper-mode handlers:
 * - `before_agent_start`: appends the contract and the patch schema to the system prompt;
 * - `context`: the projection (paperMessages);
 * - `message_end` of an assistant message: the step. ΔΣ_t is applied; the patch block and every
 *   tool call after the first are removed;
 * - after a rejected ΔΣ_t, the error is the next observation (§7): `tool_call` blocks a_t, and
 *   `message_end` of a_t's result puts the error first even when pi answered the call before
 *   `tool_call` (unknown tool, invalid arguments). A message without a tool call is retried:
 *   `turn_end` appends the error as a message and continues the run;
 * - `session_before_compact`: cancels pi's compaction (§3: no history).
 */
export declare function installPaperMode(pi: BoundaryAPI, store: PaperStore, deps?: PaperDeps): void;
export {};
//# sourceMappingURL=paper.d.ts.map