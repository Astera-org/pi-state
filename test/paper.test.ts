// Paper mode: the per-call projection (P, Σ_t, O_t), the contract, and the step (ΔΣ_t applied
// before a_t runs), driven through the handlers `installPaperMode` registers on a fake `pi` over
// an in-memory store.

import { describe, expect, test } from "vitest";
import { type DocObject, marshal, merge, parsePatch, type Schema } from "../src/agentstate/index.js";
import {
	installPaperMode,
	OBSERVATION_HEADING,
	PAPER_CONTRACT,
	PATCH_REJECTED,
	type PaperStore,
	paperMessages,
	STATE_HEADING,
} from "../src/stateboundary/paper.js";

const user = (text: string) => ({ role: "user", content: text, timestamp: 1 });
const callsMsg = (...calls: Array<[id: string, name: string]>) => ({
	role: "assistant",
	content: calls.map(([id, name]) => ({ type: "toolCall", id, name, arguments: {} })),
	timestamp: 1,
});
const toolRes = (id: string, text = `result of ${id}`) => ({
	role: "toolResult",
	toolCallId: id,
	toolName: "read",
	content: [{ type: "text", text }] as unknown[],
	isError: false,
	timestamp: 1,
});

const sigma = '{"step":3}';

/** pi-state's retry message after a reply without an action. */
const retry = { role: "custom", customType: "pi-state-patch-rejected", content: `${PATCH_REJECTED}: bad` };
/** A message another extension appends. */
const notice = { role: "custom", customType: "unrelated-notice", content: "unrelated notice" };

/** The user message carrying Σ_t and, when given, O_t's content blocks. */
const stateMessage = (sigmaText: string, observation?: unknown[], timestamp = 1) => ({
	role: "user",
	content: [
		{ type: "text", text: `${STATE_HEADING}\n\`\`\`json\n${sigmaText}\n\`\`\`` },
		...(observation === undefined ? [] : [{ type: "text", text: OBSERVATION_HEADING }, ...observation]),
	],
	timestamp,
});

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

function install() {
	const handlers = new Map<string, Handler>();
	const memory = memoryStore();
	installPaperMode({ on: (event, handler) => handlers.set(event, handler) }, memory.store, { now: () => 7 });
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
	return { handlers, call, context, roles, step, sigma: memory.sigma };
}

describe("paperMessages", () => {
	test("before the first action: the task and Σ_t, no observation", () => {
		const task = user("go");
		expect(paperMessages(sigma, [task], 1)).toEqual([task, stateMessage(sigma)]);
	});

	test("after an action: the task, then Σ_t and O_t in one user message, without the action", () => {
		const held = [user("go"), reply("Reading.", ["a"]), toolRes("a")];
		expect(paperMessages(sigma, held, 1)).toEqual([
			held[0],
			stateMessage(sigma, [{ type: "text", text: "result of a" }]),
		]);
	});

	test("O_t is only the last action's result", () => {
		const held = [user("go"), callsMsg(["a", "read"]), toolRes("a"), callsMsg(["b", "read"]), toolRes("b")];
		expect(paperMessages(sigma, held, 1)[1]).toEqual(stateMessage(sigma, [{ type: "text", text: "result of b" }]));
	});

	test("O_t is a rejected patch's error when it is the action's result", () => {
		const rejection = `${PATCH_REJECTED} and this tool call did not run: bad`;
		const held = [user("go"), callsMsg(["a", "read"]), { ...toolRes("a", rejection), isError: true }];
		expect(paperMessages(sigma, held, 1)[1]).toEqual(stateMessage(sigma, [{ type: "text", text: rejection }]));
	});

	test("O_t is the rejection message after a reply without an action", () => {
		const held = [user("go"), callsMsg(["a", "read"]), toolRes("a"), reply("Done."), retry];
		expect(paperMessages(sigma, held, 1)[1]).toEqual(
			stateMessage(sigma, [{ type: "text", text: `${PATCH_REJECTED}: bad` }]),
		);
	});

	test("O_t can be the rejection message before the run's first action", () => {
		const held = [user("go"), reply("Done."), retry];
		expect(paperMessages(sigma, held, 1)).toEqual([
			held[0],
			stateMessage(sigma, [{ type: "text", text: `${PATCH_REJECTED}: bad` }]),
		]);
	});

	test("O_t excludes every other message after the reply", () => {
		const afterAction = [user("go"), callsMsg(["a", "read"]), notice, toolRes("a"), notice, toolRes("x")];
		expect(paperMessages(sigma, afterAction, 1)[1]).toEqual(
			stateMessage(sigma, [{ type: "text", text: "result of a" }]),
		);
		const afterRetry = [user("go"), reply("Done."), notice, retry, notice];
		expect(paperMessages(sigma, afterRetry, 1)[1]).toEqual(
			stateMessage(sigma, [{ type: "text", text: `${PATCH_REJECTED}: bad` }]),
		);
		expect(paperMessages(sigma, [user("go"), reply("Done."), notice], 1)[1]).toEqual(stateMessage(sigma));
	});

	test("O_t carries the result's images with its text", () => {
		const image = { type: "image", data: "iVBORw0KGgo=", mimeType: "image/png" };
		const result = { ...toolRes("a"), content: [{ type: "text", text: "Read image file [image/png]" }, image] };
		const held = [user("go"), callsMsg(["a", "read"]), result];
		expect(paperMessages(sigma, held, 1)[1]).toEqual(
			stateMessage(sigma, [{ type: "text", text: "Read image file [image/png]" }, image]),
		);
	});

	test("the task is the newest user message; a new task has no observation yet", () => {
		const held = [user("first"), callsMsg(["a", "read"]), toolRes("a"), user("second")];
		expect(paperMessages(sigma, held, 1)).toEqual([held[3], stateMessage(sigma)]);
	});

	test("Σ_t alone when there is no user message", () => {
		expect(paperMessages(sigma, [], 1)).toEqual([stateMessage(sigma)]);
	});

	test("passes the task message through by reference and Σ_t's text unchanged", () => {
		const held = [user("go")];
		const out = paperMessages('{"step":9999999999999999}', held, 1);
		expect(out[0]).toBe(held[0]);
		expect(out[1]).toEqual(stateMessage('{"step":9999999999999999}'));
	});
});

describe("installPaperMode: context", () => {
	/**
	 * Runs `n` steps as pi does and returns the context of each model call. Step i's reply holds
	 * reasoning `reasoning i`, the patch {"step":i} and action `a<i>`, whose result is `result i`.
	 */
	async function run(n: number) {
		const h = install();
		const held: unknown[] = [user("the task")];
		const contexts: unknown[][] = [];
		for (let i = 0; i < n; i++) {
			contexts.push(await h.context(held));
			const message = reply(`reasoning ${i}\n\n\`\`\`state_patch\n{"step":${i}}\n\`\`\``, [`a${i}`]);
			const replaced = (await h.call("message_end", { message })) as { message?: typeof message } | undefined;
			held.push(replaced?.message ?? message, toolRes(`a${i}`, `result ${i}`), {
				...notice,
				content: `notice ${i}`,
			});
		}
		contexts.push(await h.context(held));
		return contexts;
	}

	test("each model call's context is (P, Σ_t, O_t) at step 0, step 1 and step n, and nothing else", async () => {
		const n = 6;
		const contexts = await run(n);
		expect(contexts[0]).toEqual([user("the task"), stateMessage(sigma, undefined, 7)]);
		for (const t of [1, 2, n]) {
			const observation = [{ type: "text", text: `result ${t - 1}` }];
			expect(contexts[t], `step ${t}`).toEqual([
				user("the task"),
				stateMessage(`{"step":${t - 1}}`, observation, 7),
			]);
			const text = JSON.stringify(contexts[t]);
			expect(text, `step ${t}`).not.toContain("notice");
			for (let earlier = 0; earlier < t; earlier++) {
				expect(text, `step ${t}`).not.toContain(`reasoning ${earlier}`);
				expect(text, `step ${t}`).not.toContain(`"a${earlier}"`);
				if (earlier < t - 1) expect(text, `step ${t}`).not.toContain(`result ${earlier}"`);
			}
		}
	});

	test("an actionless rejection at step 0 is O_t at step 1", async () => {
		const h = install();
		const { final, turnEnd } = await h.step(reply(patchBlock('{"nope":1}')));
		const entry = (turnEnd as { entries: Array<{ customType: string; content: string }> }).entries[0]!;
		const message = { role: "custom", customType: entry.customType, content: entry.content, display: true };
		expect(await h.context([user("the task"), final, message])).toEqual([
			user("the task"),
			stateMessage(sigma, [{ type: "text", text: entry.content }], 7),
		]);
	});

	test("the context stays the same size at every step", async () => {
		const sizes = (await run(8)).slice(1).map((c) => JSON.stringify(c).length);
		expect(new Set(sizes).size).toBe(1);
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
