/**
 * Paper mode: the prompt is rebuilt on every model call as [Σ, newest user turn, last N
 * complete tool cycles], and each assistant message is one step: a state patch ΔΣ_t and one
 * action a_t (step.ts). ΔΣ_t is applied at `message_end`, before a_t runs.
 * pi's transcript keeps every message; only the per-call context is projected.
 *
 * Paper terms: P is the system prompt (PAPER_CONTRACT and the patch schema appended),
 * Σ_t is the Σ message, O_t is the trailing cycles.
 */

import { type BoundaryAPI, boundaryMessages } from "./stateboundary.js";
import type { StateWindowConfig } from "./statewindow.js";
import { readStep } from "./step.js";

export const PAPER_CONTRACT =
	"You are an execution agent working from a persisted state Σ. You do NOT see earlier turns: " +
	"each model call shows only Σ (the first message), the user's request, and the latest tool results. " +
	"Everything else has been discarded.\n\n" +
	"Each reply is one step: your reasoning, then one state patch, then exactly one tool call. " +
	"Write the patch as a JSON object in a fenced block tagged state_patch, e.g.\n\n" +
	'```state_patch\n{"key": "new value", "stale_key": null}\n```\n\n' +
	"The patch is merged into Σ before the tool call runs: an object merges into the stored object, any other value " +
	"(lists included) replaces the stored one, and null deletes the key. Write {} to change nothing. " +
	"Persist everything you will need later (plans, findings, progress, file paths, decisions) in Σ; nothing else survives.\n\n" +
	"An invalid patch leaves Σ unchanged and the tool call does not run; its result is the error. " +
	"Only the first tool call of a reply runs.";

/** Prefixes the error a rejected patch returns as the action's result. */
export const PATCH_REJECTED = "state_patch rejected; Σ is unchanged and this tool call did not run";

/** Stop reasons of an assistant message whose tool calls pi does not run. */
const INCOMPLETE = new Set(["error", "aborted", "length"]);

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
export function paperMessages(
	sigma: string,
	cycles: number,
	messages: readonly PiMessage[],
	timestamp: number,
): { messages: PiMessage[]; narrowed?: string } {
	const plan = boundaryMessages(sigma, cycles, messages, timestamp);
	const narrowed = plan.narrowed === undefined ? {} : { narrowed: plan.narrowed };
	if (plan.messages.length > 1) return { messages: plan.messages, ...narrowed };
	const newestUser = messages.filter((m) => m.role === "user").at(-1);
	return { messages: newestUser === undefined ? plan.messages : [...plan.messages, newestUser], ...narrowed };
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
	log?: (message: string) => void;
}

/**
 * Registers the paper-mode handlers: the contract on `before_agent_start`, the projection on
 * `context`, the step on `message_end` (ΔΣ_t applied; the patch block and every tool call after
 * the first removed), and on `tool_call` the block of an action whose patch was rejected.
 */
export function installPaperMode(
	pi: BoundaryAPI,
	config: StateWindowConfig,
	store: PaperStore,
	deps: PaperDeps = {},
): void {
	const log = deps.log ?? ((message: string) => console.error(message));
	const now = deps.now ?? Date.now;

	/** The action of the latest assistant message, when its patch was rejected. */
	let refused: { id: string; reason: string } | undefined;

	pi.on("before_agent_start", (event) => ({
		systemPrompt: `${(event as { systemPrompt: string }).systemPrompt}\n\n${PAPER_CONTRACT}\n\n${store.schema()}`,
	}));

	pi.on("context", async (event, ctx) => {
		const held = (event as { messages: PiMessage[] }).messages;
		const projected = paperMessages(await store.read(ctx), config.cycles, held, now());
		if (projected.narrowed !== undefined) log(`[pi-state] trailing cycles dropped: ${projected.narrowed}`);
		return { messages: projected.messages };
	});

	pi.on("message_end", async (event, ctx) => {
		const message = (event as { message: PiMessage }).message;
		if (message.role !== "assistant" || !Array.isArray(message.content)) return undefined;
		refused = undefined;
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
			const reason = `${PATCH_REJECTED}: ${error}`;
			if (step.actionId === undefined) log(`[pi-state] ${reason}`);
			else refused = { id: step.actionId, reason };
		}
		return step.changed ? { message: { ...message, content: step.content } } : undefined;
	});

	pi.on("tool_call", (event) => {
		if (refused === undefined || (event as { toolCallId?: unknown }).toolCallId !== refused.id) return undefined;
		return { block: true, reason: refused.reason };
	});
}
