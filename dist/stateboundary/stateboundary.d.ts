/**
 * The message list paper mode (paper.ts) projects on every model call: newest Σ, newest
 * user turn, and trailing tool cycles. statewindow.ts supplies the cache, extraction, and config.
 *
 * Retained messages preserve object identity and tool pairing. An invalid trailing window
 * falls back to Σ alone and reports the reason.
 */
import { type Sigma, type StateWindowOff } from "./statewindow.js";
/**
 * pi's message shape, structurally. Only the fields this module reads are named; messages are
 * passed through by reference and never rebuilt.
 */
interface PiMessage {
    role?: unknown;
    content?: unknown;
    /** `ToolResultMessage.toolCallId` — what pairs a result back to the call it answers. */
    toolCallId?: unknown;
}
/** One `assistant(toolCall…)` message plus the contiguous run of results answering it. */
interface Cycle {
    start: number;
    /** Inclusive index of the last tool result in the cycle. */
    end: number;
}
/**
 * Adapts pi messages to pairCycles and returns complete cycles or a refusal reason.
 * Unusable call ids refuse pairing; the caller falls back to Σ alone.
 */
export declare function segmentCycles(messages: readonly PiMessage[]): {
    cycles: Cycle[];
} | {
    reason: string;
};
/**
 * Σ as a user message containing the preamble and exact committed bytes.
 * String content reaches the provider without parsing, preserving number precision
 * and canonical byte size. The caller supplies the timestamp.
 */
export declare function sigmaMessage(sigma: Sigma, timestamp: number): PiMessage;
export interface BoundaryPlan {
    /** Σ, then the retained messages, in order. */
    messages: PiMessage[];
    /** Why the trailing window was narrowed below N, or undefined when it was not. */
    narrowed?: string;
}
/**
 * Order: Σ, newest user turn (O), then its last N complete tool cycles.
 * Retained pi message objects preserve every field and tool pairing.
 */
export declare function boundaryMessages(sigma: Sigma, cycles: number, held: readonly PiMessage[], timestamp: number): BoundaryPlan;
/** The slice of pi's extension API this module drives. */
export interface BoundaryAPI {
    on(event: string, handler: (event: unknown, ctx: unknown) => unknown): void;
}
/**
 * Install-time refusal report. `[condition=… fault=…]` is parsed from stderr;
 * the leading text is for display. fault=false identifies an operator-set kill switch.
 */
export declare function stateBoundaryNotInstalled(off: StateWindowOff): string;
export {};
//# sourceMappingURL=stateboundary.d.ts.map