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

	test("a ``` inside a JSON string does not close the block", () => {
		const patch = '{"objective":"fence ``` inside",\n "step": 1}';
		const step = readStep([text(`${block(patch)}\nThen run it.`), call("c1")]);
		expect(step.patch).toBe(patch);
		expect(step.error).toBeUndefined();
		expect(step.content).toEqual([text("Then run it."), call("c1")]);
	});

	test("a blank block is an error, not the empty patch", () => {
		for (const blank of ["```state_patch\n```", "```state_patch\n  \n```"]) {
			expect(readStep([text(blank), call("c1")]).error, blank).toBe(
				"the state_patch block is empty; write {} to change nothing",
			);
		}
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

	test("an unclosed block, or fences not on their own lines, is an error", () => {
		for (const bad of ['```state_patch\n{"objective":"a"}', '```state_patch {"objective":"a"}```']) {
			expect(readStep([text(bad), call("c1")]).error, bad).toBe(
				"a state_patch block must open with ```state_patch and close with ```, each on its own line",
			);
		}
	});

	test("a message without a tool call has no action", () => {
		expect(readStep([text(block("{}"))]).actionId).toBeUndefined();
	});
});
