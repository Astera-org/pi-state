// Paper mode: per-call projection, the contract, and the step (ΔΣ_t applied before a_t runs),
// driven through the handlers `installPaperMode` registers on a fake `pi` over an in-memory store.

import { describe, expect, test } from "vitest";
import { type DocObject, marshal, merge, parsePatch, type Schema } from "../src/agentstate/index.js";
import {
	installPaperMode,
	PAPER_CONTRACT,
	PATCH_REJECTED,
	type PaperStore,
	paperMessages,
} from "../src/stateboundary/paper.js";
import { STATE_WINDOW_PREAMBLE } from "../src/stateboundary/statewindow.js";

const user = (text: string) => ({ role: "user", content: text, timestamp: 1 });
const callsMsg = (...calls: Array<[id: string, name: string]>) => ({
	role: "assistant",
	content: calls.map(([id, name]) => ({ type: "toolCall", id, name, arguments: {} })),
	timestamp: 1,
});
const toolRes = (id: string) => ({
	role: "toolResult",
	toolCallId: id,
	toolName: "read",
	content: [] as unknown[],
	isError: false,
	timestamp: 1,
});

/** One user turn followed by `cycles` complete read cycles. */
const conversation = (cycles: number) => {
	const out: Array<Record<string, unknown>> = [user("go")];
	for (let i = 0; i < cycles; i++) out.push(callsMsg([`c${i}`, "read"]), toolRes(`c${i}`));
	return out;
};

const sigma = '{"step":3}';

/** An assistant message: `text`, then one tool call per id. */
const reply = (text: string, ids: string[] = [], over: Record<string, unknown> = {}) => ({
	role: "assistant",
	content: [{ type: "text", text }, ...ids.map((id) => ({ type: "toolCall", id, name: "read", arguments: {} }))],
	stopReason: ids.length > 0 ? "toolUse" : "stop",
	timestamp: 1,
	...over,
});
const patchBlock = (patch: string) => `Next step.\n\n\`\`\`state_patch\n${patch}\n\`\`\``;

type Handler = (event: unknown, ctx: unknown) => unknown;

/** Σ in memory, validated and merged by agentstate under a 64-byte cap. */
function memoryStore() {
	const schema: Schema = { maxStateBytes: 64, keys: { objective: { type: "string" }, step: { type: "number" } } };
	let doc: DocObject = parsePatch(sigma);
	const store: PaperStore = {
		read: async () => marshal(doc),
		apply: async (_ctx, patch) => {
			doc = merge(doc, parsePatch(patch), schema);
		},
		schema: () => "SCHEMA",
	};
	return { store, sigma: () => marshal(doc) };
}

function install(cycles = 1) {
	const handlers = new Map<string, Handler>();
	const logs: string[] = [];
	const memory = memoryStore();
	installPaperMode({ on: (event, handler) => handlers.set(event, handler) }, { cycles }, memory.store, {
		now: () => 7,
		log: (m) => logs.push(m),
	});
	const call = async (event: string, payload: unknown) => handlers.get(event)?.(payload, {});
	const context = async (messages: unknown[]) =>
		((await call("context", { messages })) as { messages: unknown[] }).messages;
	const roles = (messages: unknown[]) => messages.map((m) => (m as { role: string }).role);
	/** Runs `message` as pi does: `message_end`, then `tool_call` for each tool call left in it. */
	const step = async (message: ReturnType<typeof reply>) => {
		const replaced = (await call("message_end", { message })) as { message?: typeof message } | undefined;
		const final = replaced?.message ?? message;
		const outcomes: Record<string, unknown> = {};
		for (const block of final.content) {
			if (block.type !== "toolCall") continue;
			const id = (block as { id: string }).id;
			outcomes[id] = await call("tool_call", { toolName: "read", toolCallId: id, input: {} });
		}
		return { final, outcomes };
	};
	return { handlers, logs, call, context, roles, step, sigma: memory.sigma };
}

describe("paperMessages", () => {
	test("returns Σ, the newest user turn and the last N complete cycles", () => {
		const out = paperMessages(sigma, 2, conversation(4), 1).messages;
		expect(out.map((m) => m.role)).toEqual(["user", "user", "assistant", "toolResult", "assistant", "toolResult"]);
		expect(out[0]!.content).toBe(`${STATE_WINDOW_PREAMBLE}{"step":3}`);
	});

	test("with N=0 returns Σ and the newest user turn only", () => {
		const out = paperMessages(sigma, 0, conversation(3), 1).messages;
		expect(out.map((m) => m.role)).toEqual(["user", "user"]);
		expect(out[1]).toMatchObject({ content: "go" });
	});

	test("selects the newest of several user turns", () => {
		const held = [user("first"), ...conversation(1), user("second"), callsMsg(["z", "read"]), toolRes("z")];
		const out = paperMessages(sigma, 1, held, 1).messages;
		expect(out.map((m) => m.content)).toContain("second");
		expect(out.map((m) => m.content)).not.toContain("first");
	});

	test("falls back to Σ and the newest user turn, with the reason, when the tail cannot be paired", () => {
		const held = [user("go"), callsMsg(["a", "read"]), toolRes("a"), callsMsg(["b", "read"])];
		const out = paperMessages(sigma, 2, held, 1);
		expect(out.messages.map((m) => m.role)).toEqual(["user", "user"]);
		expect(out.messages[1]).toBe(held[0]);
		expect(out.narrowed).toMatch(/no matching tool result/);
	});

	test("returns Σ alone when there is no user turn and no cycles", () => {
		expect(paperMessages(sigma, 1, [], 1).messages.length).toBe(1);
	});

	test("passes retained messages through by reference", () => {
		const held = conversation(2);
		const out = paperMessages(sigma, 1, held, 1).messages;
		for (const m of out.slice(1)) expect(held.includes(m as Record<string, unknown>)).toBe(true);
	});
});

describe("installPaperMode: context", () => {
	test("projects Σ from the store, the user turn and the trailing cycles", async () => {
		const h = install(1);
		const out = await h.context(conversation(3));
		expect(h.roles(out)).toEqual(["user", "user", "assistant", "toolResult"]);
		expect((out[0] as { content: string }).content).toBe(STATE_WINDOW_PREAMBLE + sigma);
	});

	test("keeps only Σ and the user turn at N=0", async () => {
		const h = install(0);
		expect(h.roles(await h.context(conversation(3)))).toEqual(["user", "user"]);
	});

	test("falls back to Σ and the user turn on an unpairable tail and logs the reason", async () => {
		const h = install(2);
		const out = await h.context([user("go"), callsMsg(["a", "read"])]);
		expect(h.roles(out)).toEqual(["user", "user"]);
		expect(h.logs.length).toBe(1);
	});
});

describe("installPaperMode: system prompt", () => {
	test("appends the contract and the store's schema text to the current system prompt", async () => {
		const h = install();
		const out = (await h.call("before_agent_start", { systemPrompt: "base prompt" })) as { systemPrompt: string };
		expect(out.systemPrompt).toBe(`base prompt\n\n${PAPER_CONTRACT}\n\nSCHEMA`);
		expect(PAPER_CONTRACT).toContain("```state_patch");
	});
});

describe("installPaperMode: step", () => {
	test("a valid patch is merged into Σ and the action runs", async () => {
		const h = install();
		const { final, outcomes } = await h.step(reply(patchBlock('{"objective":"ship it"}'), ["a"]));
		expect(h.sigma()).toBe('{"objective":"ship it","step":3}');
		expect(outcomes).toEqual({ a: undefined });
		expect(final.content).toEqual([
			{ type: "text", text: "Next step." },
			{ type: "toolCall", id: "a", name: "read", arguments: {} },
		]);
	});

	test("{} leaves Σ unchanged and the action runs", async () => {
		const h = install();
		expect((await h.step(reply(patchBlock("{}"), ["a"]))).outcomes).toEqual({ a: undefined });
		expect(h.sigma()).toBe(sigma);
	});

	test("a reply without a patch block is {}", async () => {
		const h = install();
		const message = reply("Next step.", ["a"]);
		const { final, outcomes } = await h.step(message);
		expect(outcomes).toEqual({ a: undefined });
		expect(final).toBe(message);
		expect(h.sigma()).toBe(sigma);
	});

	test("an invalid patch leaves Σ unchanged and blocks the action with the error", async () => {
		const cases: Array<[patch: string, error: RegExp]> = [
			['{"nope":"x"}', /not declared/],
			['{"step":"three"}', /declared number/],
			[`{"objective":"${"x".repeat(64)}"}`, /bytes/],
			['{"objective":', /./],
			['["objective"]', /must be a JSON object/],
		];
		for (const [patch, error] of cases) {
			const h = install();
			const { outcomes } = await h.step(reply(patchBlock(patch), ["a"]));
			const outcome = outcomes.a as { block: boolean; reason: string };
			expect(outcome.block, patch).toBe(true);
			expect(outcome.reason.startsWith(`${PATCH_REJECTED}: `), patch).toBe(true);
			expect(outcome.reason, patch).toMatch(error);
			expect(h.sigma(), patch).toBe(sigma);
		}
	});

	test("two patch blocks block the action and leave Σ unchanged", async () => {
		const h = install();
		const text = `${patchBlock('{"objective":"a"}')}\n${patchBlock('{"objective":"b"}')}`;
		const { outcomes } = await h.step(reply(text, ["a"]));
		expect(outcomes.a).toMatchObject({ block: true, reason: expect.stringContaining("2 state_patch blocks") });
		expect(h.sigma()).toBe(sigma);
	});

	test("only the first of two actions remains, and runs", async () => {
		const h = install();
		const { final, outcomes } = await h.step(reply(patchBlock("{}"), ["a", "b"]));
		expect(outcomes).toEqual({ a: undefined });
		expect(final.content.filter((b) => b.type === "toolCall")).toHaveLength(1);
	});

	test("a rejection blocks only the action of its own message", async () => {
		const h = install();
		await h.step(reply(patchBlock('{"nope":1}'), ["a"]));
		expect(await h.call("tool_call", { toolName: "read", toolCallId: "other", input: {} })).toBeUndefined();
		expect((await h.step(reply(patchBlock("{}"), ["b"]))).outcomes).toEqual({ b: undefined });
	});

	test("an invalid patch in a reply without an action is logged", async () => {
		const h = install();
		await h.step(reply(patchBlock('{"nope":1}')));
		expect(h.logs).toEqual([expect.stringContaining(PATCH_REJECTED)]);
		expect(h.sigma()).toBe(sigma);
	});

	test("a valid patch in a reply without an action is merged", async () => {
		const h = install();
		await h.step(reply(patchBlock('{"step":4}')));
		expect(h.sigma()).toBe('{"step":4}');
	});

	test("a reply pi does not run (error, aborted, length) applies nothing and is not replaced", async () => {
		for (const stopReason of ["error", "aborted", "length"]) {
			const h = install();
			const result = await h.call("message_end", {
				message: reply(patchBlock('{"step":4}'), ["a", "b"], { stopReason }),
			});
			expect(result, stopReason).toBeUndefined();
			expect(h.sigma(), stopReason).toBe(sigma);
		}
	});

	test("ignores messages that are not from the assistant", async () => {
		const h = install();
		expect(await h.call("message_end", { message: user(patchBlock('{"step":4}')) })).toBeUndefined();
		expect(await h.call("message_end", { message: toolRes("a") })).toBeUndefined();
		expect(h.sigma()).toBe(sigma);
	});
});
