// Reading one step (ΔΣ_t, a_t) out of an assistant message's content.

import { describe, expect, test } from "vitest";
import { readStep } from "../src/stateboundary/step.js";

const text = (t: string) => ({ type: "text", text: t });
const call = (id: string) => ({ type: "toolCall", id, name: "read", arguments: {} });
const block = (patch: string) => `\`\`\`state_patch\n${patch}\n\`\`\``;

describe("readStep", () => {
	test("returns the patch text and the first tool call's id, and strips the block", () => {
		const step = readStep([text(`Reading the file.\n\n${block('{"objective":"a"}')}`), call("c1")]);
		expect(step).toEqual({
			content: [text("Reading the file."), call("c1")],
			changed: true,
			patch: '{"objective":"a"}',
			actionId: "c1",
		});
	});

	test("drops a text block that held only the patch", () => {
		const step = readStep([text(block("{}")), call("c1")]);
		expect(step.content).toEqual([call("c1")]);
		expect(step.patch).toBe("{}");
	});

	test("reads a block written on one line", () => {
		expect(readStep([text('```state_patch {"objective":"a"}```')]).patch).toBe('{"objective":"a"}');
	});

	test("a message without a block is the empty patch and is unchanged", () => {
		const content = [text("No change."), call("c1")];
		expect(readStep(content)).toEqual({ content, changed: false, patch: "{}", actionId: "c1" });
	});

	test("keeps only the first tool call", () => {
		const step = readStep([call("c1"), text("and"), call("c2"), call("c3")]);
		expect(step.content).toEqual([call("c1"), text("and")]);
		expect(step.changed).toBe(true);
		expect(step.actionId).toBe("c1");
	});

	test("leaves thinking blocks and other ```-fenced blocks in place", () => {
		const thinking = { type: "thinking", thinking: block('{"objective":"draft"}') };
		const other = text('```json\n{"a":1}\n```');
		const step = readStep([thinking, other, call("c1")]);
		expect(step).toEqual({ content: [thinking, other, call("c1")], changed: false, patch: "{}", actionId: "c1" });
	});

	test("two blocks are an error, and both are stripped", () => {
		const step = readStep([text(`${block("{}")}\n${block('{"objective":"a"}')}`), call("c1")]);
		expect(step.error).toBe("the reply has 2 state_patch blocks; write exactly one");
		expect(step.content).toEqual([call("c1")]);
	});

	test("an unclosed block is an error", () => {
		const step = readStep([text('```state_patch\n{"objective":"a"}'), call("c1")]);
		expect(step.error).toBe("a state_patch block has no closing ```");
	});

	test("a message without a tool call has no action", () => {
		expect(readStep([text(block("{}"))]).actionId).toBeUndefined();
	});
});
