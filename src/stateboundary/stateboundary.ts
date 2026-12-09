/**
 * The message list paper mode (paper.ts) projects on every model call: newest Σ, newest
 * user turn, and trailing tool cycles. statewindow.ts supplies the cache, extraction, and config.
 *
 * Retained messages preserve object identity and tool pairing. An invalid trailing window
 * falls back to Σ alone and reports the reason.
 */

import { type PairingRefusal, type PairingShape, pairCycles } from "./pairing.js";
import { type Sigma, type StateWindowOff, stateWindowPreamble } from "./statewindow.js";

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
 * Call ids from an assistant's ToolCall content blocks, in order; null for no calls.
 * Each parallel call requires a toolResult with a matching toolCallId.
 * Returns "unverifiable" if any call lacks a usable id.
 */
function toolCallIdsOf(message: PiMessage): string[] | "unverifiable" | null {
	if (message.role !== "assistant" || !Array.isArray(message.content)) return null;
	const ids: string[] = [];
	let sawCall = false;
	let missing = false;
	for (const block of message.content) {
		if (block === null || typeof block !== "object") continue;
		const b = block as { type?: unknown; id?: unknown };
		if (b.type !== "toolCall") continue;
		sawCall = true;
		if (typeof b.id === "string" && b.id !== "") ids.push(b.id);
		else missing = true;
	}
	if (!sawCall) return null;
	// Missing ids must refuse even when there are zero results to check.
	if (missing) return "unverifiable";
	return ids;
}

/** pi's native message shape, as `pairCycles` reads it. */
function nativeShape(messages: readonly PiMessage[]): PairingShape {
	return {
		length: messages.length,
		isResult: (i) => messages[i]!.role === "toolResult",
		callIds: (i) => toolCallIdsOf(messages[i]!),
		resultId: (i) => {
			const id = messages[i]!.toolCallId;
			return typeof id === "string" && id !== "" ? id : null;
		},
	};
}

/** Renders a pairing refusal using pi's field names. */
function nativeReason(r: PairingRefusal): string {
	switch (r.code) {
		case "stray-result":
			return `the tool result at message ${r.at} answers no tool call before it`;
		case "unverifiable-call":
			return `the assistant message at ${r.at} carries a tool call with no id, so this cycle cannot be verified`;
		case "result-without-id":
			return `the tool result at message ${r.at} carries no toolCallId`;
		case "answered-twice":
			return `the tool result at message ${r.at} answers ${r.id} twice`;
		case "unanswered-call":
			return `the tool call ${r.id} at message ${r.at} has no matching tool result`;
		case "unrequested-result":
			return `a tool result after message ${r.at} answers ${r.id}, which that message did not request`;
	}
}

/**
 * Adapts pi messages to pairCycles and returns complete cycles or a refusal reason.
 * Unusable call ids refuse pairing; the caller falls back to Σ alone.
 */
export function segmentCycles(messages: readonly PiMessage[]): { cycles: Cycle[] } | { reason: string } {
	const paired = pairCycles(nativeShape(messages));
	if ("refusal" in paired) return { reason: nativeReason(paired.refusal) };
	return { cycles: paired.cycles };
}

/**
 * Σ as a user message containing the preamble and exact committed bytes.
 * String content reaches the provider without parsing, preserving number precision
 * and canonical byte size. The caller supplies the timestamp.
 */
export function sigmaMessage(sigma: Sigma, timestamp: number): PiMessage {
	return {
		role: "user",
		content: stateWindowPreamble(sigma.versionText) + sigma.doc,
		timestamp,
	} as PiMessage;
}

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
export function boundaryMessages(
	sigma: Sigma,
	cycles: number,
	held: readonly PiMessage[],
	timestamp: number,
): BoundaryPlan {
	const alone = (narrowed?: string): BoundaryPlan => ({
		messages: [sigmaMessage(sigma, timestamp)],
		...(narrowed === undefined ? {} : { narrowed }),
	});

	if (cycles === 0) return alone();
	const segmented = segmentCycles(held);
	if ("reason" in segmented) return alone(segmented.reason);

	// O is the newest user message; the trailing cycles are the work after it.
	let o = -1;
	for (let i = held.length - 1; i >= 0; i--) {
		if (held[i]!.role === "user") {
			o = i;
			break;
		}
	}
	const tailStart = o === -1 ? held.length : o + 1;
	const tailCycles = segmented.cycles.filter((c) => c.start >= tailStart);
	let keepFrom = tailStart;
	if (tailCycles.length > cycles) {
		keepFrom = tailCycles[tailCycles.length - cycles]!.start;
	}

	const kept: PiMessage[] = [];
	if (o !== -1) kept.push(held[o]!);
	for (let i = keepFrom; i < held.length; i++) kept.push(held[i]!);

	// Guard against a leading tool result without its call, which causes a provider 400.
	const opener = kept.find((m) => m !== held[o]);
	if (opener !== undefined && opener.role === "toolResult") {
		return alone("the trailing window would open on a tool result whose call was cut away");
	}

	return { messages: [sigmaMessage(sigma, timestamp), ...kept] };
}

/** The slice of pi's extension API this module drives. */
export interface BoundaryAPI {
	on(event: string, handler: (event: unknown, ctx: unknown) => unknown): void;
}

/** Prefix of the install-time refusal report. */
const STATE_BOUNDARY_SOURCE = "pi-state-loop";

/**
 * Install-time refusal report. `[condition=… fault=…]` is parsed from stderr;
 * the leading text is for display. fault=false identifies an operator-set kill switch.
 */
export function stateBoundaryNotInstalled(off: StateWindowOff): string {
	const lead = off.fault ? "state loop NOT INSTALLED" : "state loop off by operator configuration";
	return `[${STATE_BOUNDARY_SOURCE}] ${lead} [condition=${off.condition} fault=${off.fault ? "yes" : "no"}]: ${off.reason}`;
}
