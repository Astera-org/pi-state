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

import { readStep } from "./step.js";

export const PAPER_CONTRACT =
	"You are an execution agent working from a persisted state Σ. You do NOT see earlier turns: " +
	"each model call shows only the user's request, Σ, and the result of your last action. " +
	"Everything else has been discarded.\n\n" +
	"Each reply is one step: your reasoning, then one state patch, then exactly one tool call. " +
	"Write the patch as a JSON object in a fenced block tagged state_patch, e.g.\n\n" +
	'```state_patch\n{"key": "new value", "stale_key": null}\n```\n\n' +
	"The patch is merged into Σ before the tool call runs: an object merges into the stored object, any other value " +
	"(lists included) replaces the stored one, and null deletes the key. Write {} to change nothing. " +
	"Persist everything you will need later (plans, findings, progress, file paths, decisions) in Σ; nothing else survives.\n\n" +
	"An invalid patch leaves Σ unchanged and the tool call does not run; the error is the next result, " +
	"and you reply again. Only the first tool call of a reply runs. A reply without a tool call ends the task.";

/** Prefixes the error a rejected patch returns as the next observation. */
export const PATCH_REJECTED = "state_patch rejected; Σ is unchanged";

/** Heads Σ_t in the user message that carries Σ_t and O_t. */
export const STATE_HEADING = "## Current state (Σ)";

/** Heads O_t in the user message that carries Σ_t and O_t. */
export const OBSERVATION_HEADING = "## Latest observation";

/** `customType` of the message that carries a rejection when the reply had no action. */
const REJECTION_MESSAGE_TYPE = "pi-state-patch-rejected";

/** Stop reasons of an assistant message whose tool calls pi does not run. */
const INCOMPLETE = new Set(["error", "aborted", "length"]);

/** Message shape read here. */
interface PiMessage {
	role?: unknown;
	content?: unknown;
	stopReason?: unknown;
	toolCallId?: unknown;
	isError?: unknown;
	customType?: unknown;
}

/** A message's non-empty text blocks and its image blocks, by reference; string content
 * becomes one text block. */
function contentBlocks(content: unknown): unknown[] {
	if (typeof content === "string") return content === "" ? [] : [{ type: "text", text: content }];
	if (!Array.isArray(content)) return [];
	return content.filter((part) => {
		const block = (part ?? {}) as { type?: unknown; text?: unknown };
		return block.type === "image" || (block.type === "text" && typeof block.text === "string" && block.text !== "");
	});
}

/** The index of the last message with `role`, or -1. */
function lastIndexOfRole(messages: readonly PiMessage[], role: string): number {
	for (let i = messages.length - 1; i >= 0; i--) if (messages[i]!.role === role) return i;
	return -1;
}

/** The id of the first tool call in an assistant message's content (a_t's), or undefined. */
function actionId(content: unknown): unknown {
	if (!Array.isArray(content)) return undefined;
	const action = content.find((block) => (block as { type?: unknown } | null)?.type === "toolCall");
	return (action as { id?: unknown } | undefined)?.id;
}

/** The outcome of the assistant message at `reply`: the result of its tool call or, for a
 * message without one, the rejection that retries it; undefined when neither follows it. */
function outcome(messages: readonly PiMessage[], reply: number): PiMessage | undefined {
	const id = actionId(messages[reply]!.content);
	return messages
		.slice(reply + 1)
		.find((m) =>
			id === undefined
				? m.role === "custom" && m.customType === REJECTION_MESSAGE_TYPE
				: m.role === "toolResult" && m.toolCallId === id,
		);
}

/**
 * The context of one model call: the newest user message, then one user message holding Σ_t
 * under STATE_HEADING and O_t under OBSERVATION_HEADING. O_t is the text and images of the
 * outcome of the last assistant message after the newest user message, without that assistant
 * message; absent when it has none. No other message is sent. `sigma` is Σ_t's JSON text.
 */
export function paperMessages(sigma: string, messages: readonly PiMessage[], timestamp: number): PiMessage[] {
	const task = lastIndexOfRole(messages, "user");
	const reply = lastIndexOfRole(messages, "assistant");
	const observation = reply > task ? outcome(messages, reply) : undefined;
	const content: unknown[] = [{ type: "text", text: `${STATE_HEADING}\n\`\`\`json\n${sigma}\n\`\`\`` }];
	if (observation !== undefined) {
		content.push({ type: "text", text: OBSERVATION_HEADING }, ...contentBlocks(observation.content));
	}
	const state = { role: "user", content, timestamp } as PiMessage;
	return task === -1 ? [state] : [messages[task]!, state];
}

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
export function installPaperMode(pi: BoundaryAPI, store: PaperStore, deps: PaperDeps = {}): void {
	const now = deps.now ?? Date.now;

	/** The latest assistant message's rejection, with its action's id when it had one. */
	let rejected: { reason: string; actionId?: string } | undefined;

	pi.on("before_agent_start", (event) => ({
		systemPrompt: `${(event as { systemPrompt: string }).systemPrompt}\n\n${PAPER_CONTRACT}\n\n${store.schema()}`,
	}));

	pi.on("context", async (event, ctx) => {
		const held = (event as { messages: PiMessage[] }).messages;
		return { messages: paperMessages(await store.read(ctx), held, now()) };
	});

	pi.on("message_end", async (event, ctx) => {
		const message = (event as { message: PiMessage }).message;
		if (message.role === "toolResult") return rejectedResult(message);
		if (message.role !== "assistant" || !Array.isArray(message.content)) return undefined;
		rejected = undefined;
		if (INCOMPLETE.has(message.stopReason as string)) return undefined;
		const step = readStep(message.content);
		let error = step.error;
		if (error === undefined) {
			try {
				await store.apply(ctx, step.patch);
			} catch (err) {
				error = err instanceof Error ? err.message : String(err);
			}
		}
		if (error !== undefined) {
			rejected =
				step.actionId === undefined
					? { reason: `${PATCH_REJECTED}: ${error}` }
					: { reason: `${PATCH_REJECTED} and this tool call did not run: ${error}`, actionId: step.actionId };
		}
		return step.changed ? { message: { ...message, content: step.content } } : undefined;
	});

	/** a_t's result with the rejection first, when ΔΣ_t was rejected and pi's result lacks it. */
	function rejectedResult(message: PiMessage): { message: PiMessage } | undefined {
		if (rejected?.actionId === undefined || message.toolCallId !== rejected.actionId) return undefined;
		const content = Array.isArray(message.content) ? message.content : [];
		if ((content[0] as { text?: unknown } | undefined)?.text === rejected.reason) return undefined;
		return { message: { ...message, content: [{ type: "text", text: rejected.reason }, ...content], isError: true } };
	}

	pi.on("tool_call", (event) => {
		if (rejected?.actionId === undefined || (event as { toolCallId?: unknown }).toolCallId !== rejected.actionId) {
			return undefined;
		}
		return { block: true, reason: rejected.reason };
	});

	pi.on("turn_end", (event) => {
		if (rejected === undefined || rejected.actionId !== undefined) return undefined;
		const { reason } = rejected;
		rejected = undefined;
		const entries = (event as { entries?: unknown[] }).entries ?? [];
		return {
			entries: [
				...entries,
				{ type: "custom_message", customType: REJECTION_MESSAGE_TYPE, content: reason, display: true },
			],
			continue: true,
		};
	});

	pi.on("session_before_compact", () => ({ cancel: true }));
}
