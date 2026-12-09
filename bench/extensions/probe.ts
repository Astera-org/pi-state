// Loaded in every run: appends `{"promptChars": n}` to `$PI_BENCH_LOG` for each model call,
// where n counts the characters of the request's messages as sent (system prompt, text,
// thinking, tool-call names and arguments, tool results), without tool declarations.

import { appendFileSync } from "node:fs";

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
}
