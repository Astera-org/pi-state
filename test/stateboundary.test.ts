// Window construction tests: pairing over pi's native message shape, refusals, the Σ
// message, and the [Σ, newest user turn, trailing cycles] list.

import { describe, expect, test } from "vitest";
import { boundaryMessages, segmentCycles, sigmaMessage } from "../src/stateboundary/stateboundary.js";
import { sigmaFromResult, stateWindowPreamble } from "../src/stateboundary/statewindow.js";

/**
 * A successful state_commit payload as an MCP-backed `state_commit` tool renders it:
 * compact, numeric `version`, the committed document under `doc`, transport beside them.
 */
const commitText = (version: number | string, doc: string) =>
	`{"doc":${doc},"maxStateBytes":4096,"updatedAt":"2026-09-16T00:00:00Z","version":${version}}`;

const sigmaOf = (version: number | string, doc: string) =>
	sigmaFromResult({ toolName: "mcp__sproot__state_commit", toolCallId: "call-1", text: commitText(version, doc) })!;

const user = (text: string) => ({ role: "user", content: text, timestamp: 1 });
const callsMsg = (...ids: string[]) => ({
	role: "assistant",
	content: ids.map((id) => ({ type: "toolCall", id, name: "read", arguments: {} })),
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

/** One user turn followed by N complete read cycles. */
const conversation = (cycles: number) => {
	const messages: Record<string, unknown>[] = [user("go")];
	for (let i = 0; i < cycles; i++) messages.push(callsMsg(`c${i}`), toolRes(`c${i}`));
	return messages;
};

describe("segmentCycles over pi's native message shape", () => {
	test("pairs an assistant toolCall block with the contiguous run of toolResult messages", () => {
		const out = segmentCycles(conversation(2));
		expect((out as { cycles: unknown }).cycles).toEqual([
			{ start: 1, end: 2 },
			{ start: 3, end: 4 },
		]);
	});

	// One assistant message carries N toolCall blocks, each answered by its own toolResult
	// message bearing the matching id.
	test("pairs a MULTI-CALL cycle: N calls in one message, N results after it", () => {
		const held = [user("go"), callsMsg("a", "b", "c"), toolRes("a"), toolRes("b"), toolRes("c")];
		expect((segmentCycles(held) as { cycles: unknown }).cycles).toEqual([{ start: 1, end: 4 }]);
	});
});

/**
 * Refusal table for the pi-native adapter. `pairing.test.ts` covers the rule through a
 * synthetic shape; this table covers how calls, results and ids are read from pi's messages.
 */
describe("the pi-native adapter refuses every unpairable shape", () => {
	const CASES: Array<{ name: string; want: string; native: Record<string, unknown>[] }> = [
		{
			name: "a result before any call",
			want: "the tool result at message 0 answers no tool call before it",
			native: [toolRes("orphan")],
		},
		{
			name: "a result carrying no id",
			want: "the tool result at message 1 carries no toolCallId",
			native: [callsMsg("a"), { role: "toolResult", toolName: "read", content: [], timestamp: 1 }],
		},
		{
			name: "an id answered twice",
			want: "the tool result at message 2 answers a twice",
			native: [callsMsg("a", "b"), toolRes("a"), toolRes("a")],
		},
		{
			// Three calls, one result.
			name: "a call left unanswered in a multi-call cycle",
			want: "the tool call b at message 0 has no matching tool result",
			native: [callsMsg("a", "b", "c"), toolRes("a")],
		},
		{
			name: "a result answering a call this assistant did not make",
			want: "a tool result after message 0 answers ghost, which that message did not request",
			native: [callsMsg("a"), toolRes("a"), toolRes("ghost")],
		},
		// Zero-result cases must also reject unusable call ids.
		{
			name: "a call with NO results at all",
			want: "the tool call a at message 0 has no matching tool result",
			native: [callsMsg("a")],
		},
		{
			name: "a call with an unusable id and NO results — unverifiable, not call-free",
			want: "the assistant message at 0 carries a tool call with no id, so this cycle cannot be verified",
			native: [{ role: "assistant", content: [{ type: "toolCall", name: "read", arguments: {} }], timestamp: 1 }],
		},
	];

	// Each row asserts the refusal wording.
	test.each(CASES.map((c) => [c.name, c] as const))("refuses: %s", (_name, c) => {
		const got = segmentCycles(c.native);
		expect(
			"reason" in got,
			`stateboundary accepted ${c.name}: ${JSON.stringify(got)} — a cut here sends an unpaired tool call`,
		).toBe(true);
		expect((got as { reason: string }).reason).toBe(c.want);
	});

	test("covers both the with-results and the zero-result shapes", () => {
		const zero = CASES.filter((c) => !c.native.some((m) => (m as { role?: string }).role === "toolResult"));
		const some = CASES.filter((c) => c.native.some((m) => (m as { role?: string }).role === "toolResult"));
		expect(
			zero.length,
			`only ${zero.length} zero-result rows — the shape that hid a real hole`,
		).toBeGreaterThanOrEqual(2);
		expect(some.length, `only ${some.length} rows with results`).toBeGreaterThanOrEqual(3);
	});

	// The adapter must accept a well-formed multi-call cycle.
	test("accepts a well-formed multi-call cycle", () => {
		const got = segmentCycles([user("go"), callsMsg("a", "b"), toolRes("a"), toolRes("b")]);
		expect("cycles" in got, `stateboundary refused a valid cycle: ${JSON.stringify(got)}`).toBe(true);
	});
});

describe("sigmaMessage", () => {
	test("carries the committed document's OWN BYTES, never a reserialization", () => {
		// 9999999999999999 becomes 10000000000000000 through JSON.parse/stringify.
		const doc = '{"cursor":9999999999999999,"ratio":0.30000000000000004441}';
		const m = sigmaMessage(sigmaOf(7, doc), 123);
		expect(m.role).toBe("user");
		expect(m.content).toBe(stateWindowPreamble("7") + doc);
		expect(m.content, "the arbitrary-precision integer was rewritten").toContain("9999999999999999");
		expect(m.content, "the high-precision float was rewritten").toContain("0.30000000000000004441");
	});

	test("quotes the version back as its own bytes, so a CAS token survives a JavaScript number", () => {
		const m = sigmaMessage(sigmaOf("9007199254740993", "{}"), 1);
		expect((m.content as string).includes("version 9007199254740993"), (m.content as string).slice(0, 120)).toBe(
			true,
		);
	});
});

describe("boundaryMessages", () => {
	const doc = '{"step":3}';

	test("at N=0 returns Σ alone", () => {
		const plan = boundaryMessages(sigmaOf(1, doc), 0, conversation(3), 1);
		expect(plan.messages.length).toBe(1);
		expect(plan.messages[0]!.role).toBe("user");
		expect(plan.narrowed).toBeUndefined();
	});

	test("keeps Σ, the newest user turn and the last N complete cycles", () => {
		const held = conversation(4);
		const plan = boundaryMessages(sigmaOf(1, doc), 2, held, 1);
		expect(plan.messages.slice(1)).toEqual([held[0], ...held.slice(5)]);
	});

	test("keeps everything when the conversation holds fewer than N cycles", () => {
		const held = conversation(1);
		const plan = boundaryMessages(sigmaOf(1, doc), 4, held, 1);
		expect(plan.messages.length).toBe(1 + held.length);
	});

	test("puts Σ first", () => {
		const plan = boundaryMessages(sigmaOf(5, doc), 2, conversation(1), 1);
		expect((plan.messages[0]!.content as string).startsWith(stateWindowPreamble("5"))).toBe(true);
	});

	test("keeps the messages as pi's own objects, by reference", () => {
		const held = conversation(2);
		const plan = boundaryMessages(sigmaOf(1, doc), 1, held, 1);
		for (const m of plan.messages.slice(1)) {
			expect(
				held.includes(m as Record<string, unknown>),
				"a kept message was rebuilt rather than passed through",
			).toBe(true);
		}
	});

	test("falls back to Σ ALONE when the conversation cannot be segmented, and says why", () => {
		const held = [user("go"), toolRes("orphan")];
		const plan = boundaryMessages(sigmaOf(1, doc), 4, held, 1);
		expect(plan.messages.length).toBe(1);
		expect(plan.narrowed).toMatch(/answers no tool call/);
	});
});
