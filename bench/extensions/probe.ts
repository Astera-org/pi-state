// Loaded in every run. Appends to `$PI_BENCH_LOG`:
// - `{"promptChars": n}` for each agent model call, where n counts the characters of the
//   request's messages as sent (system prompt, text, thinking, tool-call names and arguments,
//   tool results), without tool declarations;
// - `{"summaryRequests": n}` for each compaction pi ran (`session_compact`, or
//   `session_compact_failed` when not aborted): the summary requests its preparation called for,
//   one, or two for a split turn with earlier history (pi's `compact`). pi's provider hooks do not
//   fire for these requests; retries are in the event stream (`summarization_retry_attempt_start`).

import { appendFileSync } from "node:fs";

/** The part of pi's compaction preparation that decides its summary requests. */
interface CompactionPreparation {
	isSplitTurn: boolean;
	messagesToSummarize: unknown[];
	turnPrefixMessages: unknown[];
}

/** Characters of one message's content, and of a system message's sections. */
export function messageChars(message: { content?: unknown; sections?: Record<string, string | null> }): number {
	const blocks = typeof message.content === "string" ? [{ type: "text", text: message.content }] : message.content;
	let chars = Object.values(message.sections ?? {}).reduce((n, s) => n + (s?.length ?? 0), 0);
	for (const block of Array.isArray(blocks) ? blocks : []) {
		if (block.type === "text") chars += block.text.length;
		else if (block.type === "thinking") chars += block.thinking.length;
		else if (block.type === "toolCall") chars += block.name.length + JSON.stringify(block.arguments).length;
	}
	return chars;
}

export default function probe(pi: { on(event: string, handler: (event: any) => undefined): void }): void {
	const log = process.env.PI_BENCH_LOG;
	if (log === undefined) throw new Error("PI_BENCH_LOG is not set");
	pi.on("context_with_system", (event: { messages: Array<Parameters<typeof messageChars>[0]> }) => {
		const promptChars = event.messages.reduce((n, m) => n + messageChars(m), 0);
		appendFileSync(log, `${JSON.stringify({ promptChars })}\n`);
		return undefined;
	});
	let summaryRequests = 0;
	pi.on("session_before_compact", ({ preparation: p }: { preparation: CompactionPreparation }) => {
		summaryRequests = p.isSplitTurn && p.turnPrefixMessages.length > 0 && p.messagesToSummarize.length > 0 ? 2 : 1;
		return undefined;
	});
	const ran = () => {
		appendFileSync(log, `${JSON.stringify({ summaryRequests })}\n`);
		return undefined;
	};
	pi.on("session_compact", (event: { fromExtension?: boolean }) => (event.fromExtension ? undefined : ran()));
	pi.on("session_compact_failed", (event: { aborted?: boolean; fromExtension?: boolean }) =>
		event.aborted || event.fromExtension ? undefined : ran(),
	);
}
