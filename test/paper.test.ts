// Paper mode: per-call projection, the contract, and the step (ΔΣ_t applied before a_t runs),
// driven through the handlers `installPaperMode` registers on a fake `pi` over an in-memory store.

import { describe, expect, test } from "vitest";
import { type DocObject, marshal, merge, parsePatch, type Schema } from "../src/agentstate/index.js";
import {
	installPaperMode,
	OBSERVATION_PREAMBLE,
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
	/**
	 * Runs one turn as pi does: `message_end` of `message`; per tool call left in it, `tool_call`
	 * (skipped when `preflight` is set: pi answers the call itself with that error), its result's
	 * `message_end`; then `turn_end`. Returns each call's `tool_call` outcome and final result text.
	 */
	const step = async (message: ReturnType<typeof reply>, preflight?: string) => {
		const replaced = (await call("message_end", { message })) as { message?: typeof message } | undefined;
		const final = replaced?.message ?? message;
		const outcomes: Record<string, unknown> = {};
		const results: Record<string, string> = {};
		for (const block of final.content) {
			if (block.type !== "toolCall") continue;
			const id = (block as { id: string }).id;
			let text = preflight;
			if (text === undefined) {
				const outcome = (await call("tool_call", { toolName: "read", toolCallId: id, input: {} })) as
					| { reason: string }
					| undefined;
				outcomes[id] = outcome;
				text = outcome?.reason ?? "ok";
			}
			const result = { role: "toolResult", toolCallId: id, content: [{ type: "text", text }], isError: false };
			const end = (await call("message_end", { message: result })) as { message?: typeof result } | undefined;
			results[id] = (end?.message ?? result).content.map((c) => c.text).join("\n");
		}
		const turnEnd = await call("turn_end", { message: final, toolResults: [], entries: [] });
		return { final, outcomes, results, turnEnd };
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

	test("when an earlier unanswered call prevents pairing, carries the latest observation after the user turn", () => {
		// A resumed session: the first run was aborted with its call unanswered.
		const aborted = { ...callsMsg(["z", "read"]), stopReason: "aborted" };
		const rejection = `${PATCH_REJECTED} and this tool call did not run: bad`;
		const result = { ...toolRes("x"), content: [{ type: "text", text: rejection }], isError: true };
		const held = [user("first"), aborted, user("continue"), callsMsg(["x", "read"]), result];
		const out = paperMessages(sigma, 1, held, 1);
		expect(out.narrowed).toMatch(/call z .* no matching tool result/);
		expect(out.messages.slice(1)).toEqual([
			held[2],
			{ role: "user", content: [{ type: "text", text: OBSERVATION_PREAMBLE }, ...result.content], timestamp: 1 },
		]);
	});

	test("carries a rejection message after a reply without an action as the latest observation", () => {
		const aborted = { ...callsMsg(["z", "read"]), stopReason: "aborted" };
		const retry = { role: "custom", customType: "pi-state-patch-rejected", content: `${PATCH_REJECTED}: bad` };
		const held = [user("first"), aborted, user("continue"), reply("Done."), retry];
		expect(paperMessages(sigma, 1, held, 1).messages.at(-1)).toEqual({
			role: "user",
			content: [
				{ type: "text", text: OBSERVATION_PREAMBLE },
				{ type: "text", text: `${PATCH_REJECTED}: bad` },
			],
			timestamp: 1,
		});
	});

	test("carries the observation's images with its text", () => {
		const aborted = { ...callsMsg(["z", "read"]), stopReason: "aborted" };
		const image = { type: "image", data: "iVBORw0KGgo=", mimeType: "image/png" };
		const result = { ...toolRes("x"), content: [{ type: "text", text: "Read image file [image/png]" }, image] };
		const held = [user("first"), aborted, user("continue"), callsMsg(["x", "read"]), result];
		expect(paperMessages(sigma, 1, held, 1).messages.at(-1)).toEqual({
			role: "user",
			content: [
				{ type: "text", text: OBSERVATION_PREAMBLE },
				{ type: "text", text: "Read image file [image/png]" },
				image,
			],
			timestamp: 1,
		});
	});

	test("carries no observation before the run's first action", () => {
		const aborted = { ...callsMsg(["z", "read"]), stopReason: "aborted" };
		const held = [user("first"), aborted, toolRes("y"), user("continue")];
		expect(paperMessages(sigma, 1, held, 1).messages.slice(1)).toEqual([held[3]]);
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

	test("falls back to Σ and the user turn on an unpairable tail and logs the reason", async () => {
		const h = install(2);
		const out = await h.context([user("go"), callsMsg(["a", "read"])]);
		expect(h.roles(out)).toEqual(["user", "user"]);
		expect(h.logs.length).toBe(1);
	});
});

describe("installPaperMode: compaction", () => {
	test("cancels pi's compaction", async () => {
		expect(await install().call("session_before_compact", { reason: "threshold" })).toEqual({ cancel: true });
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

	test("an invalid patch leaves Σ unchanged, blocks the action, and its error is the action's result", async () => {
		const cases: Array<[patch: string, error: RegExp]> = [
			['{"nope":"x"}', /not declared/],
			['{"step":"three"}', /declared number/],
			[`{"objective":"${"x".repeat(64)}"}`, /bytes/],
			['{"objective":', /./],
			['["objective"]', /must be a JSON object/],
		];
		for (const [patch, error] of cases) {
			const h = install();
			const { outcomes, results, turnEnd } = await h.step(reply(patchBlock(patch), ["a"]));
			const outcome = outcomes.a as { block: boolean; reason: string };
			expect(outcome.block, patch).toBe(true);
			expect(outcome.reason.startsWith(`${PATCH_REJECTED} and this tool call did not run: `), patch).toBe(true);
			expect(outcome.reason, patch).toMatch(error);
			expect(results.a, patch).toBe(outcome.reason);
			expect(turnEnd, patch).toBeUndefined();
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

	test("a rejection reaches the action's result when pi answers the call before tool_call", async () => {
		const h = install();
		const { results } = await h.step(reply(patchBlock('{"nope":1}'), ["a"]), "Tool no_such_tool not found");
		expect(results.a).toMatch(
			new RegExp(`^${PATCH_REJECTED} and this tool call did not run: .*\nTool no_such_tool not found$`),
		);
		expect(h.sigma()).toBe(sigma);
	});

	test("an accepted step's result is left as pi produced it", async () => {
		const h = install();
		const { results } = await h.step(reply(patchBlock("{}"), ["a"]), "Tool no_such_tool not found");
		expect(results.a).toBe("Tool no_such_tool not found");
	});

	test("an invalid patch in a reply without an action is retried with the error as the next message", async () => {
		const h = install();
		const { turnEnd } = await h.step(reply(patchBlock('{"nope":1}')));
		expect(turnEnd).toEqual({
			entries: [
				{
					type: "custom_message",
					customType: "pi-state-patch-rejected",
					content: expect.stringMatching(new RegExp(`^${PATCH_REJECTED}: .*not declared`)),
					display: true,
				},
			],
			continue: true,
		});
		expect(h.sigma()).toBe(sigma);
		expect((await h.step(reply(patchBlock('{"step":4}')))).turnEnd).toBeUndefined();
	});

	test("a reply without an action is the final step: its valid patch is merged and the run ends", async () => {
		const h = install();
		expect((await h.step(reply(patchBlock('{"step":4}')))).turnEnd).toBeUndefined();
		expect(h.sigma()).toBe('{"step":4}');
	});

	test("a blank patch block blocks the action", async () => {
		const h = install();
		const { outcomes } = await h.step(reply("```state_patch\n```", ["a"]));
		expect(outcomes.a).toMatchObject({ block: true, reason: expect.stringContaining("empty") });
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
