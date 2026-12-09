/**
 * One step's output (§3.2, Eq. 3), read from a finalized assistant message: the state patch
 * ΔΣ_t is a fenced `state_patch` block in the message text, and the action a_t is the
 * message's first tool call.
 */

/** Opens the fenced block that carries ΔΣ_t. */
const STATE_PATCH_FENCE = "```state_patch";

/** One complete block: the opening and closing fences each on a line of their own, so a
 * closing fence cannot fall inside a JSON string (JSON strings hold no raw newline).
 * Group 1 is the patch text, undefined for an empty block. */
const STATE_PATCH_BLOCK = /^[^\S\n]*```state_patch[^\S\n]*\n(?:([\s\S]*?)\n)?[^\S\n]*```[^\S\n]*$/gm;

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

interface Block {
	type?: unknown;
	text?: unknown;
	id?: unknown;
}

/** Splits an assistant message's content into ΔΣ_t, a_t, and the content that remains. */
export function readStep(content: readonly unknown[]): Step {
	const out: unknown[] = [];
	const patches: string[] = [];
	let changed = false;
	let unclosed = false;
	let action: Block | undefined;
	for (const item of content) {
		const block = (item ?? {}) as Block;
		if (block.type === "toolCall") {
			if (action === undefined) {
				action = block;
				out.push(item);
			} else changed = true;
			continue;
		}
		if (block.type !== "text" || typeof block.text !== "string") {
			out.push(item);
			continue;
		}
		const text = block.text.replace(STATE_PATCH_BLOCK, (_, patch: string | undefined) => {
			patches.push((patch ?? "").trim());
			return "";
		});
		if (text.includes(STATE_PATCH_FENCE)) unclosed = true;
		if (text === block.text) {
			out.push(item);
			continue;
		}
		changed = true;
		if (text.trim() !== "") out.push({ ...block, text: text.trim() });
	}
	const step: Step = { content: out, changed, patch: patches[0] ?? "{}" };
	if (unclosed)
		step.error = "a state_patch block must open with ```state_patch and close with ```, each on its own line";
	else if (patches.length > 1) step.error = `the reply has ${patches.length} state_patch blocks; write exactly one`;
	else if (patches[0] === "") step.error = "the state_patch block is empty; write {} to change nothing";
	if (typeof action?.id === "string") step.actionId = action.id;
	return step;
}
