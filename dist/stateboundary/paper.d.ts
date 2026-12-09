/**
 * Paper mode: the prompt is rebuilt on every model call as [Σ, newest user turn, last N
 * complete tool cycles], and each assistant message is one step: a state patch ΔΣ_t and one
 * action a_t (step.ts). ΔΣ_t is applied at `message_end`, before a_t runs.
 * pi's transcript keeps every message; only the per-call context is projected.
 *
 * Paper terms: P is the system prompt (PAPER_CONTRACT and the patch schema appended),
 * Σ_t is the Σ message, O_t is the trailing cycles.
 */
import { type BoundaryAPI } from "./stateboundary.js";
import type { StateWindowConfig } from "./statewindow.js";
export declare const PAPER_CONTRACT: string;
/** Prefixes the error a rejected patch returns as the action's result. */
export declare const PATCH_REJECTED = "state_patch rejected; \u03A3 is unchanged and this tool call did not run";
/** Message shape read here; messages pass through by reference. */
interface PiMessage {
    role?: unknown;
    content?: unknown;
    stopReason?: unknown;
}
/**
 * [Σ, newest user turn, last N complete cycles]. `sigma` is Σ's JSON text. When the trailing
 * window is dropped (N=0, or it cannot be paired), the newest user turn still follows Σ.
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
 * Registers the paper-mode handlers: the contract on `before_agent_start`, the projection on
 * `context`, the step on `message_end` (ΔΣ_t applied; the patch block and every tool call after
 * the first removed), and on `tool_call` the block of an action whose patch was rejected.
 */
export declare function installPaperMode(pi: BoundaryAPI, config: StateWindowConfig, store: PaperStore, deps?: PaperDeps): void;
export {};
//# sourceMappingURL=paper.d.ts.map