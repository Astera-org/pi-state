// An OpenAI-compatible streaming chat-completions endpoint that answers from a scripted
// policy, for smoke runs of the harness without a model. Its usage is an estimate
// (characters / 4), not a measurement.

import { createServer } from "node:http";

export interface ChatMessage {
	role: string;
	content?: unknown;
}

export interface MockReply {
	text?: string;
	toolCalls?: Array<{ name: string; arguments: object }>;
}

/** Decides the reply to one request from its messages. */
export type Policy = (messages: ChatMessage[]) => MockReply;

/** The text of a message's content. */
export function messageText(message: ChatMessage): string {
	if (typeof message.content === "string") return message.content;
	if (!Array.isArray(message.content)) return "";
	return message.content
		.map((part: { text?: unknown }) => (typeof part.text === "string" ? part.text : ""))
		.join("\n");
}

/** True when the request's system prompt carries pi-state's contract. */
export function usesState(messages: ChatMessage[]): boolean {
	return messages.some(
		(m) => (m.role === "system" || m.role === "developer") && messageText(m).includes("state_patch"),
	);
}

/** A reply text holding one `state_patch` block. */
export function patchText(patch: object): string {
	return `\`\`\`state_patch\n${JSON.stringify(patch)}\n\`\`\``;
}

export const MOCK_MODEL = "mock/scripted";

/** The reply to a request without tools. */
const SUMMARY = "No summary: scripted mock model.";

/** `models.json` declaring MOCK_MODEL at `baseUrl`. */
export function mockModels(baseUrl: string): object {
	const cost = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 };
	return {
		providers: {
			mock: {
				baseUrl,
				api: "openai-completions",
				apiKey: "mock",
				models: [{ id: "scripted", contextWindow: 128000, maxTokens: 4096, input: ["text"], cost }],
			},
		},
	};
}

export interface Mock {
	baseUrl: string;
	/** Replaces the policy for later requests. */
	policy: Policy;
	/** Requests received: with tools (agent calls) and without (summaries). */
	requests: { tools: number; summaries: number };
	close(): Promise<void>;
}

/** Starts the endpoint. With `status` other than 200, every request gets that HTTP status. */
export async function startMock(policy: Policy, status = 200): Promise<Mock> {
	const mock = { policy, requests: { tools: 0, summaries: 0 } } as Mock;
	let calls = 0;
	const server = createServer((req, res) => {
		let body = "";
		req.on("data", (chunk) => {
			body += chunk;
		});
		req.on("end", () => {
			const { messages, model, tools } = JSON.parse(body) as { messages: ChatMessage[]; model: string; tools?: [] };
			if (tools?.length) mock.requests.tools++;
			else mock.requests.summaries++;
			if (status !== 200) {
				res.writeHead(status, { "content-type": "application/json" });
				res.end(JSON.stringify({ error: { message: `mock status ${status}` } }));
				return;
			}
			// A request without tools, such as pi's compaction summary, gets a fixed text.
			const reply = tools?.length ? mock.policy(messages) : { text: SUMMARY };
			const id = `mock-${++calls}`;
			const chunk = (choices: object[], extra: object = {}) =>
				`data: ${JSON.stringify({ id, object: "chat.completion.chunk", created: 0, model, choices, ...extra })}\n\n`;
			const toolCalls = (reply.toolCalls ?? []).map((call, index) => ({
				index,
				id: `call_${calls}_${index}`,
				type: "function",
				function: { name: call.name, arguments: JSON.stringify(call.arguments) },
			}));
			const delta = {
				role: "assistant",
				content: reply.text ?? "",
				...(toolCalls.length ? { tool_calls: toolCalls } : {}),
			};
			const usage = {
				prompt_tokens: Math.ceil(body.length / 4),
				completion_tokens: Math.ceil(JSON.stringify(delta).length / 4),
			};
			res.writeHead(200, { "content-type": "text/event-stream" });
			res.write(chunk([{ index: 0, delta }]));
			res.write(chunk([{ index: 0, delta: {}, finish_reason: toolCalls.length ? "tool_calls" : "stop" }]));
			res.write(chunk([], { usage: { ...usage, total_tokens: usage.prompt_tokens + usage.completion_tokens } }));
			res.end("data: [DONE]\n\n");
		});
	});
	await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
	const { port } = server.address() as { port: number };
	mock.baseUrl = `http://127.0.0.1:${port}/v1`;
	mock.close = () => new Promise((resolve) => server.close(() => resolve()));
	return mock;
}
