/**
 * One step's output (§3.2, Eq. 3), read from a finalized assistant message: the state patch
 * ΔΣ_t is a fenced `state_patch` block in the message text, and the action a_t is the
 * message's first tool call.
 */
export interface Step {
    /** The message content without its `state_patch` blocks and without tool calls after the first. */
    content: unknown[];
    /** True when `content` differs from the message's content. */
    changed: boolean;
    /** ΔΣ_t's JSON text; `{}` when the message has no block. */
    patch: string;
    /** Why the message carries no usable patch, when it does not. */
    error?: string;
    /** a_t's tool call id, when the message has a tool call. */
    actionId?: string;
}
/** Splits an assistant message's content into ΔΣ_t, a_t, and the content that remains. */
export declare function readStep(content: readonly unknown[]): Step;
//# sourceMappingURL=step.d.ts.map