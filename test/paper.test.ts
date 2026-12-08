// Paper mode: settings parsing, per-call projection, and commit enforcement, driven
// through the handlers `installPaperMode` registers on a fake `pi`.

import { beforeEach, describe, expect, test } from "vitest";
import {
	installPaperMode,
	PAPER_COMMIT_HELD_REASON,
	PAPER_COMMIT_REMINDER,
	PAPER_COMMIT_REQUIRED_REASON,
	PAPER_CONTRACT,
	paperMessages,
	paperSetting,
	stateModeSetting,
} from "../src/stateboundary/paper.js";
import { resetStateCommitCache, sigmaFromResult, stateWindowPreamble } from "../src/stateboundary/statewindow.js";

const user = (text: string) => ({ role: "user", content: text, timestamp: 1 });
const callsMsg = (...calls: Array<[id: string, name: string]>) => ({
	role: "assistant",
	content: calls.map(([id, name]) => ({ type: "toolCall", id, name, arguments: {} })),
	timestamp: 1,
});
const toolRes = (id: string, text = "") => ({
	role: "toolResult",
	toolCallId: id,
	toolName: "read",
	content: text === "" ? ([] as unknown[]) : [{ type: "text", text }],
	isError: false,
	timestamp: 1,
});
/** An assistant message whose state_commit names `version`, followed by `rest`. */
const commitMsg = (version: number, ...rest: Array<[id: string, name: string]>) => ({
	role: "assistant",
	content: [
		{ type: "toolCall", id: "k", name: "state_commit", arguments: { version } },
		...rest.map(([id, name]) => ({ type: "toolCall", id, name, arguments: {} })),
	],
	timestamp: 1,
});
/** pi's report for a state_commit call: `isError` false proves it, anything else refuses it. */
const commitReport = (isError?: boolean) => ({
	toolName: "state_commit",
	toolCallId: "k",
	content: [] as unknown[],
	...(isError === undefined ? {} : { isError }),
});

/** One user turn followed by `cycles` complete read cycles. */
const conversation = (cycles: number) => {
	const out: Array<Record<string, unknown>> = [user("go")];
	for (let i = 0; i < cycles; i++) out.push(callsMsg([`c${i}`, "read"]), toolRes(`c${i}`));
	return out;
};

const sigma = sigmaFromResult({
	toolName: "state_commit",
	toolCallId: "k1",
	text: '{"ok":true,"version":3,"doc":{"step":3}}',
});

type Handler = (event: unknown, ctx: unknown) => unknown;

function install(options: Parameters<typeof paperSetting>[0] = {}, latest: typeof sigma = sigma) {
	const handlers = new Map<string, Handler>();
	const logs: string[] = [];
	const config = paperSetting(options);
	if ("condition" in config) throw new Error(config.reason);
	installPaperMode({ on: (event, handler) => handlers.set(event, handler) }, config, {
		sigma: () =>
			latest === null ? null : { toolName: "state_commit", toolCallId: latest.toolCallId, text: latest.text },
		now: () => 7,
		log: (m) => logs.push(m),
	});
	const call = (event: string, payload: unknown) => handlers.get(event)?.(payload, {});
	const context = (messages: unknown[]) => (call("context", { messages }) as { messages: unknown[] }).messages;
	const roles = (messages: unknown[]) => messages.map((m) => (m as { role: string }).role);
	return { handlers, logs, call, context, roles };
}

/** Delivers an assistant message with the named tool calls, then the tool_call event for `target`. */
function toolCallOutcome(h: ReturnType<typeof install>, names: string[], target: string) {
	h.call("message_end", { message: callsMsg(...names.map((n, i): [string, string] => [`t${i}`, n])) });
	return h.call("tool_call", { toolName: target, toolCallId: "x", input: {} });
}

beforeEach(() => resetStateCommitCache());

describe("stateModeSetting", () => {
	test("unset, empty and paper select paper; boundary selects boundary", () => {
		expect(stateModeSetting(undefined)).toBe("paper");
		expect(stateModeSetting("")).toBe("paper");
		expect(stateModeSetting("paper")).toBe("paper");
		expect(stateModeSetting("boundary")).toBe("boundary");
	});

	test("any other spelling is refused as a fault", () => {
		for (const bad of ["Paper", " paper", "papr", "1"]) {
			expect(stateModeSetting(bad), bad).toMatchObject({ condition: "state-mode", fault: true });
		}
	});
});

describe("paperSetting", () => {
	test("defaults to four trailing cycles and per-message commit enforcement", () => {
		expect(paperSetting({})).toEqual({ cycles: 4, requireCommit: "every" });
		expect(paperSetting({ cycles: "", requireCommit: "" })).toEqual({ cycles: 4, requireCommit: "every" });
	});

	test("accepts zero cycles, explicit cycles, every, off and positive integers", () => {
		expect(paperSetting({ cycles: "0" })).toMatchObject({ cycles: 0 });
		expect(paperSetting({ cycles: "3" })).toMatchObject({ cycles: 3 });
		expect(paperSetting({ requireCommit: "off" })).toMatchObject({ requireCommit: "off" });
		expect(paperSetting({ requireCommit: "every" })).toMatchObject({ requireCommit: "every" });
		expect(paperSetting({ requireCommit: "4" })).toMatchObject({ requireCommit: 4 });
	});

	test("refuses a malformed requireCommit", () => {
		for (const bad of ["0", "-1", "1.5", "two", " 2", "Every", "9".repeat(20)]) {
			expect(paperSetting({ requireCommit: bad }), bad).toMatchObject({ condition: "require-commit", fault: true });
		}
	});

	test("refuses a malformed cycle count and honors the kill switch", () => {
		expect(paperSetting({ cycles: "21" })).toMatchObject({ condition: "cycles" });
		expect(paperSetting({ killSwitch: "off" })).toMatchObject({ condition: "kill-switch", fault: false });
	});
});

describe("paperMessages", () => {
	test("returns Σ, the newest user turn, the last N complete cycles, and the reminder", () => {
		const out = paperMessages(sigma, 2, conversation(4), 1).messages;
		expect(out.map((m) => m.role)).toEqual([
			"user",
			"user",
			"assistant",
			"toolResult",
			"assistant",
			"toolResult",
			"user",
		]);
		expect(out.at(-1)).toMatchObject({ content: PAPER_COMMIT_REMINDER });
		expect((out[0]!.content as string).startsWith(stateWindowPreamble("3"))).toBe(true);
	});

	test("with N=0 returns Σ, the newest user turn and the reminder", () => {
		const out = paperMessages(sigma, 0, conversation(3), 1).messages;
		expect(out.length).toBe(3);
		expect(out[1]).toMatchObject({ content: "go" });
		expect(out[2]).toMatchObject({ content: PAPER_COMMIT_REMINDER });
	});

	test("returns `{}` at version 0 when no state was committed", () => {
		const out = paperMessages(null, 1, conversation(1), 1).messages;
		expect(out[0]!.content).toBe(`${stateWindowPreamble("0")}{}`);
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
		expect(out.messages.length).toBe(3);
		expect(out.messages[1]).toBe(held[0]);
		expect(out.messages[2]).toMatchObject({ content: PAPER_COMMIT_REMINDER });
		expect(out.narrowed).toMatch(/no matching tool result/);
	});

	test("returns Σ and the reminder when there is no user turn and no cycles", () => {
		expect(paperMessages(sigma, 1, [], 1).messages.length).toBe(2);
	});

	test("passes retained messages through by reference", () => {
		const held = conversation(2);
		const out = paperMessages(sigma, 1, held, 1).messages;
		for (const m of out.slice(1, -1)) expect(held.includes(m as Record<string, unknown>)).toBe(true);
	});

	test("a refusal streak keeps the last real cycle and the newest few refusals", () => {
		const held: Array<Record<string, unknown>> = [user("go"), callsMsg(["r0", "read"]), toolRes("r0", "real")];
		const refused = new Set<string>();
		for (let i = 1; i < 101; i++) {
			held.push(callsMsg([`r${i}`, "read"]), toolRes(`r${i}`, PAPER_COMMIT_REQUIRED_REASON));
			refused.add(`r${i}`);
		}
		const out = paperMessages(sigma, 1, held, 1, refused).messages;
		// One real cycle and the four newest refusals, and the real output survives.
		expect(out.filter((m) => m.role === "assistant").length).toBe(5);
		expect(out.map((m) => JSON.stringify(m.content)).join("\n")).toContain("real");
	});

	test("keeps the last real cycle when the newest cycle was refused", () => {
		const held = [...conversation(2), callsMsg(["b", "read"]), toolRes("b", PAPER_COMMIT_REQUIRED_REASON)];
		// Counting the refused cycle, it is the whole window.
		expect(paperMessages(sigma, 1, held, 1).messages.map((m) => m.role)).toEqual([
			"user",
			"user",
			"assistant",
			"toolResult",
			"user",
		]);

		const out = paperMessages(sigma, 1, held, 1, new Set(["b"])).messages;
		expect(out.map((m) => m.role)).toEqual([
			"user",
			"user",
			"assistant",
			"toolResult",
			"assistant",
			"toolResult",
			"user",
		]);
	});

	test("keeps N cycles when every cycle of the tail was refused", () => {
		const held: Array<Record<string, unknown>> = [user("go")];
		const refused = new Set<string>();
		for (let i = 0; i < 6; i++) {
			held.push(callsMsg([`r${i}`, "read"]), toolRes(`r${i}`, PAPER_COMMIT_REQUIRED_REASON));
			refused.add(`r${i}`);
		}
		const out = paperMessages(sigma, 2, held, 1, refused).messages;
		expect(out.filter((m) => m.role === "assistant").length).toBe(2);
	});

	test("a refused cycle before the newest user turn stays out of the window", () => {
		const held = [
			user("first"),
			callsMsg(["a", "read"]),
			toolRes("a", "older"),
			user("second"),
			callsMsg(["b", "read"]),
			toolRes("b", "newer"),
		];
		const out = paperMessages(sigma, 1, held, 1, new Set(["a", "b"])).messages;
		const shown = out.map((m) => JSON.stringify(m.content)).join("\n");
		expect(shown).toContain("newer");
		expect(shown).not.toContain("older");
	});
});

describe("installPaperMode: context", () => {
	test("projects on every call, with and without a commit in the current turn", () => {
		const h = install({ cycles: "1" });
		const withoutCommit = conversation(3);
		expect(h.roles(h.context(withoutCommit))).toEqual(["user", "user", "assistant", "toolResult", "user"]);

		const withCommit = [
			...conversation(2),
			callsMsg(["k", "state_commit"], ["r", "read"]),
			toolRes("k"),
			toolRes("r"),
		];
		const out = h.context(withCommit);
		expect(h.roles(out)).toEqual(["user", "user", "assistant", "toolResult", "toolResult", "user"]);
		expect(out.at(-2)).toBe(withCommit.at(-1));
	});

	test("keeps only Σ, the user turn and the reminder at N=0", () => {
		const h = install({ cycles: "0" });
		expect(h.roles(h.context(conversation(3)))).toEqual(["user", "user", "user"]);
	});

	test("shows `{}` at version 0 before any commit", () => {
		const h = install({}, null);
		const out = h.context(conversation(1)) as Array<{ content: string }>;
		expect(out[0]!.content).toBe(`${stateWindowPreamble("0")}{}`);
	});

	test("falls back to Σ and the user turn on an unpairable tail and logs the reason", () => {
		const h = install({ cycles: "2" });
		const out = h.context([user("go"), callsMsg(["a", "read"])]);
		expect(out.length).toBe(3);
		expect(h.logs.length).toBe(1);
	});

	test("installs no turn_end handler", () => {
		expect([...install().handlers.keys()]).not.toContain("turn_end");
	});
});

describe("installPaperMode: system prompt", () => {
	test("appends the contract to the current system prompt", () => {
		const h = install();
		const out = h.call("before_agent_start", { systemPrompt: "base prompt" }) as { systemPrompt: string };
		expect(out.systemPrompt).toBe(`base prompt\n\n${PAPER_CONTRACT}`);
		expect(PAPER_CONTRACT).toContain("state_commit");
	});
});

describe("installPaperMode: commit enforcement", () => {
	test("every: blocks a lone non-commit call with the reason", () => {
		const h = install({ requireCommit: "every" });
		expect(toolCallOutcome(h, ["read"], "read")).toEqual({ block: true, reason: PAPER_COMMIT_REQUIRED_REASON });
		expect(PAPER_COMMIT_REQUIRED_REASON).toBe(
			"this action was refused: every action needs a state_commit in the same message. " +
				"Call state_commit with the version shown in Σ, then repeat this action.",
		);
	});

	test("every: allows a call alongside a state_commit and the state_commit itself", () => {
		const h = install({ requireCommit: "every" });
		h.call("message_end", { message: callsMsg(["a", "state_commit"], ["b", "read"]) });
		expect(h.call("tool_call", { toolName: "read" })).toBeUndefined();
		expect(h.call("tool_call", { toolName: "state_commit" })).toBeUndefined();
	});

	test("every: accepts the MCP-prefixed state_commit name as a commit", () => {
		const h = install();
		expect(toolCallOutcome(h, ["mcp__sproot__state_commit", "read"], "read")).toBeUndefined();
	});

	test("every: judges each assistant message by its own calls", () => {
		const h = install();
		expect(toolCallOutcome(h, ["state_commit", "read"], "read")).toBeUndefined();
		expect(toolCallOutcome(h, ["read"], "read")).toMatchObject({ block: true });
	});

	test("every: ignores assistant messages that carry no tool calls", () => {
		const h = install();
		h.call("message_end", { message: callsMsg(["a", "state_commit"], ["b", "read"]) });
		h.call("message_end", { message: { role: "assistant", content: [{ type: "text", text: "hi" }] } });
		h.call("message_end", { message: user("hello") });
		expect(h.call("tool_call", { toolName: "read" })).toBeUndefined();
	});

	test("every: allows a lone state_get, including the MCP-prefixed name", () => {
		const h = install({ requireCommit: "every" });
		expect(toolCallOutcome(h, ["read"], "read")).toMatchObject({ block: true });
		expect(toolCallOutcome(h, ["state_get"], "state_get")).toBeUndefined();
		expect(toolCallOutcome(h, ["mcp__sproot__state_get"], "mcp__sproot__state_get")).toBeUndefined();
	});

	test("every: a non-state call alongside state_get without a state_commit is blocked", () => {
		const h = install({ requireCommit: "every" });
		h.call("message_end", { message: callsMsg(["a", "state_get"], ["b", "read"]) });
		expect(h.call("tool_call", { toolName: "state_get" })).toBeUndefined();
		expect(h.call("tool_call", { toolName: "read" })).toEqual({ block: true, reason: PAPER_COMMIT_REQUIRED_REASON });
	});

	test("K: a message of only state_get calls leaves the commit-less count unchanged", () => {
		const h = install({ requireCommit: "3" });
		expect(toolCallOutcome(h, ["read"], "read")).toBeUndefined();
		expect(toolCallOutcome(h, ["state_get", "state_get"], "state_get")).toBeUndefined();
		expect(toolCallOutcome(h, ["state_get"], "state_get")).toBeUndefined();
		expect(toolCallOutcome(h, ["read"], "read")).toBeUndefined();
		expect(toolCallOutcome(h, ["read"], "read")).toMatchObject({ block: true });
	});

	test("off: never blocks and registers no enforcement handlers", () => {
		const h = install({ requireCommit: "off" });
		expect(toolCallOutcome(h, ["read"], "read")).toBeUndefined();
		expect(h.handlers.has("tool_call")).toBe(false);
		expect(h.handlers.has("message_end")).toBe(false);
	});

	test("K: blocks only once K consecutive commit-less messages have occurred", () => {
		const h = install({ requireCommit: "3" });
		expect(toolCallOutcome(h, ["read"], "read")).toBeUndefined();
		expect(toolCallOutcome(h, ["read"], "read")).toBeUndefined();
		expect(toolCallOutcome(h, ["read"], "read")).toMatchObject({ block: true });
		expect(toolCallOutcome(h, ["read"], "read")).toMatchObject({ block: true });
	});

	test("K: a state_commit message resets the count", () => {
		const h = install({ requireCommit: "2" });
		expect(toolCallOutcome(h, ["read"], "read")).toBeUndefined();
		expect(toolCallOutcome(h, ["state_commit", "read"], "read")).toBeUndefined();
		expect(toolCallOutcome(h, ["read"], "read")).toBeUndefined();
		expect(toolCallOutcome(h, ["read"], "read")).toMatchObject({ block: true });
	});

	test("K: allows a call alongside a state_commit even past K", () => {
		const h = install({ requireCommit: "1" });
		expect(toolCallOutcome(h, ["read"], "read")).toMatchObject({ block: true });
		expect(toolCallOutcome(h, ["state_commit", "read"], "read")).toBeUndefined();
	});

	test("every: holds the action of a message whose state_commit names a version Σ has passed", () => {
		const h = install({});
		h.call("message_end", { message: commitMsg(2, ["r", "read"]) });
		expect(h.call("tool_call", { toolName: "read" })).toEqual({ block: true, reason: PAPER_COMMIT_HELD_REASON });
		h.call("message_end", { message: commitMsg(3, ["r", "read"]) });
		expect(h.call("tool_call", { toolName: "read" })).toBeUndefined();
		h.call("message_end", { message: commitMsg(4, ["r", "read"]) });
		expect(h.call("tool_call", { toolName: "read" })).toBeUndefined();
	});

	test("every: holds every action after a state_commit pi refused, until one is proven", () => {
		const h = install({});
		h.call("message_end", { message: callsMsg(["k", "state_commit"], ["r", "read"]) });
		expect(h.call("tool_call", { toolName: "read" })).toBeUndefined();
		h.call("tool_result", commitReport(true));
		h.call("message_end", { message: commitMsg(3, ["r2", "read"]) });
		expect(h.call("tool_call", { toolName: "read2" })).toEqual({ block: true, reason: PAPER_COMMIT_HELD_REASON });
		h.call("tool_result", commitReport(false));
		expect(h.call("tool_call", { toolName: "read2" })).toBeUndefined();
	});

	test("every: a state_commit report with no isError flag proves nothing", () => {
		const h = install({});
		h.call("message_end", { message: callsMsg(["k", "state_commit"]) });
		h.call("tool_result", commitReport());
		h.call("message_end", { message: callsMsg(["r", "read"]) });
		expect(h.call("tool_call", { toolName: "read" })).toMatchObject({ block: true });
	});

	test("every: a commit made alone proves one action, which the next message must commit again", () => {
		const h = install({});
		h.call("message_end", { message: callsMsg(["k", "state_commit"]) });
		h.call("tool_result", commitReport(false));
		expect(h.call("tool_call", { toolName: "read" })).toBeUndefined();
		h.call("message_end", { message: callsMsg(["r", "read"]) });
		expect(h.call("tool_call", { toolName: "read" })).toMatchObject({ block: true });
	});

	test("every: an action refused for want of a commit runs once a later commit is proven", () => {
		const h = install({});
		expect(toolCallOutcome(h, ["read"], "read")).toEqual({ block: true, reason: PAPER_COMMIT_REQUIRED_REASON });
		h.call("message_end", { message: callsMsg(["k", "state_commit"]) });
		h.call("tool_result", commitReport(false));
		h.call("message_end", { message: callsMsg(["r", "read"]) });
		expect(h.call("tool_call", { toolName: "read" })).toBeUndefined();
	});

	test("resets the count at the start of a new prompt", () => {
		const h = install({ requireCommit: "2" });
		toolCallOutcome(h, ["read"], "read");
		h.call("before_agent_start", { systemPrompt: "" });
		expect(toolCallOutcome(h, ["read"], "read")).toBeUndefined();
	});
});

/** Deterministic stand-in for a model that omits `state_commit` on 45% of its actions. */
function omittingCommits(seed: number): () => boolean {
	let state = seed;
	return () => {
		state = (state * 1103515245 + 12345) % 2 ** 31;
		return state / 2 ** 31 < 0.45;
	};
}

describe("installPaperMode: a model that omits state_commit", () => {
	test("finishes every action, keeps the last real output visible, and refuses only commit-less ones", () => {
		const h = install({});
		const omits = omittingCommits(2199);
		const held: Array<Record<string, unknown>> = [user("fix the bug")];
		const tasks = 12;
		let lastOutput = "";
		let completed = 0;
		let refused = 0;
		let omitted = 0;
		// The model works one action at a time. After a refusal it commits on its own, then repeats
		// the action in the message after that.
		let mode: "work" | "commit" | "retry" = "work";

		for (let step = 0; step < 200 && completed < tasks; step++) {
			const names: Array<[string, string]> =
				mode === "commit"
					? [[`k${step}`, "state_commit"]]
					: mode === "retry" || omits()
						? [[`a${step}`, "bash"]]
						: [
								[`k${step}`, "state_commit"],
								[`a${step}`, "bash"],
							];
			const message = callsMsg(...names);
			h.call("message_end", { message });
			held.push(message);
			if (mode === "work" && names.length === 1) omitted++;

			let blocked = false;
			for (const [id, name] of names) {
				const verdict = h.call("tool_call", { toolName: name, toolCallId: id, input: {} }) as
					| { block: true; reason: string }
					| undefined;
				if (verdict === undefined) {
					const text = name === "state_commit" ? `Σ v${step}` : `output ${step}`;
					held.push({ ...toolRes(id, text), toolName: name });
					h.call("tool_result", {
						toolName: name,
						toolCallId: id,
						isError: false,
						content: [{ type: "text", text }],
					});
					if (name !== "state_commit") lastOutput = text;
					continue;
				}
				expect(verdict.reason, `step ${step}`).toContain("state_commit");
				blocked = true;
				refused++;
				held.push({ ...toolRes(id, PAPER_COMMIT_REQUIRED_REASON), toolName: name, isError: true });
			}

			if (blocked) {
				if (mode === "work") mode = "commit";
			} else if (mode === "work" || mode === "retry") {
				completed++;
				mode = "work";
			} else {
				mode = "retry";
			}

			// What the model sees on its next call.
			const shown = h
				.context(held)
				.map((m) => JSON.stringify((m as { content: unknown }).content))
				.join("\n");
			if (lastOutput !== "") expect(shown, `step ${step}`).toContain(lastOutput);
		}

		expect(completed).toBe(tasks);
		expect(omitted).toBeGreaterThan(0);
		expect(refused).toBe(omitted);
	});
});
