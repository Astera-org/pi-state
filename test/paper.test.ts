// Paper mode: settings parsing, per-call projection, and commit enforcement, driven
// through the handlers `installPaperMode` registers on a fake `pi`.

import { beforeEach, describe, expect, test } from "vitest";
import {
	installPaperMode,
	PAPER_COMMIT_HELD_REASON,
	PAPER_COMMIT_LICENSE_REASON,
	PAPER_COMMIT_REMINDER,
	PAPER_COMMIT_REQUIRED_REASON,
	PAPER_COMMIT_STALE_REASON,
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
		{ type: "toolCall", id: "k", name: "state_commit", arguments: { patch: {}, version } },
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

/** The state_commit result pi reports for version `v`, as the Σ cache would hold it. */
const commitResult = (version: number) => ({
	toolName: "state_commit",
	toolCallId: `k${version}`,
	text: `{"ok":true,"version":${version},"doc":{"step":${version}}}`,
});

const sigma = sigmaFromResult(commitResult(3));

type Handler = (event: unknown, ctx: unknown) => unknown;

/** Σ the projection reads, mutable so a test can advance it as commits land. */
interface SigmaCell {
	current: ReturnType<typeof commitResult> | null;
}

function install(options: Parameters<typeof paperSetting>[0] = {}, current: SigmaCell["current"] = commitResult(3)) {
	const handlers = new Map<string, Handler>();
	const logs: string[] = [];
	const sigmaCell: SigmaCell = { current };
	const config = paperSetting(options);
	if ("condition" in config) throw new Error(config.reason);
	installPaperMode({ on: (event, handler) => handlers.set(event, handler) }, config, {
		sigma: () => sigmaCell.current,
		now: () => 7,
		log: (m) => logs.push(m),
	});
	const call = (event: string, payload: unknown) => handlers.get(event)?.(payload, {});
	const context = (messages: unknown[]) => (call("context", { messages }) as { messages: unknown[] }).messages;
	const roles = (messages: unknown[]) => messages.map((m) => (m as { role: string }).role);
	return { handlers, logs, call, context, roles, sigma: sigmaCell };
}

/** Delivers an assistant message with the named tool calls, then the tool_call event for `target`. */
function toolCallOutcome(h: ReturnType<typeof install>, names: string[], target: string) {
	const calls = names.map((n, i): [string, string] => [`t${i}`, n]);
	h.call("message_end", { message: callsMsg(...calls) });
	const id = calls.find(([, n]) => n === target)![0];
	return h.call("tool_call", { toolName: target, toolCallId: id, input: {} });
}

/** pi finalizing a commit-first message and preflighting its state_commit, which it does before any later call. */
function commitSent(h: ReturnType<typeof install>, version: number, ...rest: Array<[id: string, name: string]>) {
	h.call("message_end", { message: commitMsg(version, ...rest) });
	h.call("tool_call", { toolName: "state_commit", toolCallId: "k", input: { patch: {}, version } });
}

/** pi's report that the state_commit call `id` landed, and Σ moving to the version it proved. */
function commitLanded(h: ReturnType<typeof install>, id: string, version: number) {
	h.call("tool_result", { toolName: "state_commit", toolCallId: id, isError: false, content: [] });
	h.call("tool_execution_end", { toolName: "state_commit", toolCallId: id, isError: false });
	h.sigma.current = commitResult(version);
}

/** pi's report that the state_commit call `id` was refused: Σ does not move. */
function commitRefused(h: ReturnType<typeof install>, id: string) {
	h.call("tool_result", { toolName: "state_commit", toolCallId: id, isError: true, content: [] });
	h.call("tool_execution_end", { toolName: "state_commit", toolCallId: id, isError: true });
}

/** pi ending the state_commit call `id` without running it: rejected arguments, or another extension's block. */
function commitRejected(h: ReturnType<typeof install>, id: string) {
	h.call("tool_execution_end", { toolName: "state_commit", toolCallId: id, isError: true });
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

	test("a cycle whose every action was refused does not count as real", () => {
		const held = [
			...conversation(2),
			callsMsg(["k", "state_commit"], ["b", "read"]),
			{ ...toolRes("k", "commit named version 2 and the stored version is 3"), toolName: "state_commit" },
			toolRes("b", PAPER_COMMIT_STALE_REASON),
		];
		const out = paperMessages(sigma, 1, held, 1, new Set(["b"])).messages;
		expect(out.map((m) => m.role)).toEqual([
			"user",
			"user",
			"assistant",
			"toolResult",
			"assistant",
			"toolResult",
			"toolResult",
			"user",
		]);
	});

	test("a standalone state_commit displaces nothing at N=1, with no refusal recorded", () => {
		const held: Array<Record<string, unknown>> = [
			user("go"),
			callsMsg(["a", "bash"]),
			toolRes("a", "output"),
			callsMsg(["k", "state_commit"]),
			{ ...toolRes("k", "committed"), toolName: "state_commit" },
		];
		const out = paperMessages(sigma, 1, held, 1).messages;
		expect(out.map((m) => JSON.stringify(m.content)).join("\n")).toContain("output");
	});

	test("a standalone state_get displaces nothing at N=1, with no refusal recorded", () => {
		const held: Array<Record<string, unknown>> = [
			user("go"),
			callsMsg(["a", "bash"]),
			toolRes("a", "output"),
			callsMsg(["g", "state_get"]),
			{ ...toolRes("g", "state"), toolName: "state_get" },
		];
		const out = paperMessages(sigma, 1, held, 1).messages;
		expect(out.map((m) => JSON.stringify(m.content)).join("\n")).toContain("output");
	});

	test("a cycle of only state_commit and state_get does not displace the last output", () => {
		const held: Array<Record<string, unknown>> = [
			user("go"),
			callsMsg(["a", "bash"]),
			toolRes("a", "output"),
			callsMsg(["k", "state_commit"]),
			{ ...toolRes("k", "committed"), toolName: "state_commit" },
			callsMsg(["b", "bash"]),
			toolRes("b", PAPER_COMMIT_REQUIRED_REASON),
		];
		const out = paperMessages(sigma, 1, held, 1, new Set(["b"])).messages;
		expect(out.map((m) => JSON.stringify(m.content)).join("\n")).toContain("output");
	});

	test("the cap holds before the first real output at any N", () => {
		const held: Array<Record<string, unknown>> = [user("go")];
		const refused = new Set<string>();
		for (let i = 0; i < 21; i++) {
			held.push(callsMsg([`r${i}`, "read"]), toolRes(`r${i}`, PAPER_COMMIT_REQUIRED_REASON));
			refused.add(`r${i}`);
		}
		// The largest N, and 21 refusals before any action ran.
		const out = paperMessages(sigma, 20, held, 1, refused).messages;
		expect(out.filter((m) => m.role === "assistant").length).toBe(4);
	});

	test("a cycle whose action ran stays real at N=1 and at N=4", () => {
		const held: Array<Record<string, unknown>> = [user("go")];
		for (const id of ["c0", "c1", "c2", "c3"]) held.push(callsMsg([id, "read"]), toolRes(id, `${id} output`));
		held.push(
			callsMsg(["a", "bash"], ["b", "read"]),
			toolRes("a", "a output"),
			toolRes("b", PAPER_COMMIT_REQUIRED_REASON),
		);
		const shown = (messages: ReadonlyArray<{ content?: unknown }>) =>
			messages.map((m) => JSON.stringify(m.content)).join("\n");

		const at4 = paperMessages(sigma, 4, held, 1, new Set(["b"])).messages;
		expect(shown(at4)).toContain("c3 output");
		expect(shown(at4)).toContain("a output");
		expect(shown(at4)).not.toContain("c0 output");

		const at1 = paperMessages(sigma, 1, held, 1, new Set(["b"])).messages;
		expect(at1.map((m) => m.role)).toEqual(["user", "user", "assistant", "toolResult", "toolResult", "user"]);
		expect(shown(at1)).toContain("a output");
		expect(shown(at1)).not.toContain("c3 output");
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
				"Send state_commit with the version shown in Σ first, then this action.",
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
		commitSent(h, 3, ["r", "read"]);
		expect(h.call("tool_call", { toolName: "read", toolCallId: "r" })).toBeUndefined();
		commitLanded(h, "k", 4);
		expect(toolCallOutcome(h, ["read"], "read")).toBeUndefined();
		expect(toolCallOutcome(h, ["read"], "read")).toMatchObject({ block: true });
	});

	test("K: a refused commit holds actions before the count is consulted", () => {
		const h = install({ requireCommit: "5" });
		commitSent(h, 3, ["r", "read"]);
		commitRefused(h, "k");
		expect(toolCallOutcome(h, ["read"], "read")).toMatchObject({ block: true, reason: PAPER_COMMIT_HELD_REASON });
	});

	test("K=1: a stale commit holds its own action", () => {
		const h = install({ requireCommit: "1" });
		commitSent(h, 2, ["r", "read"]);
		expect(h.call("tool_call", { toolName: "read", toolCallId: "r" })).toMatchObject({
			block: true,
			reason: PAPER_COMMIT_STALE_REASON,
		});
	});

	test("K: allows a call alongside a state_commit even past K", () => {
		const h = install({ requireCommit: "1" });
		expect(toolCallOutcome(h, ["read"], "read")).toMatchObject({ block: true });
		expect(toolCallOutcome(h, ["state_commit", "read"], "read")).toBeUndefined();
	});

	test("every: holds the action of a message whose state_commit names a version Σ has passed", () => {
		const h = install({});
		commitSent(h, 2, ["r", "read"]);
		expect(h.call("tool_call", { toolName: "read", toolCallId: "r" })).toEqual({
			block: true,
			reason: PAPER_COMMIT_STALE_REASON,
		});
		commitRefused(h, "k");
		commitSent(h, 3, ["r", "read"]);
		expect(h.call("tool_call", { toolName: "read", toolCallId: "r" })).toMatchObject({
			block: true,
			reason: PAPER_COMMIT_HELD_REASON,
		});
		commitLanded(h, "k", 4);
		commitSent(h, 4, ["r", "read"]);
		expect(h.call("tool_call", { toolName: "read", toolCallId: "r" })).toBeUndefined();
	});

	test("every: a commit that lands before the action is preflighted does not make it stale", () => {
		const h = install({});
		commitSent(h, 3, ["r", "read"]);
		expect(h.call("tool_call", { toolName: "state_commit", toolCallId: "k", input: { version: 3 } })).toBeUndefined();
		// Sequential execution: the commit runs and Σ moves before the action is preflighted.
		commitLanded(h, "k", 4);
		expect(h.call("tool_call", { toolName: "read", toolCallId: "r", input: {} })).toBeUndefined();
	});

	test("every: holds every action after a state_commit pi refused, until one lands", () => {
		const h = install({});
		commitSent(h, 3, ["r", "read"]);
		expect(h.call("tool_call", { toolName: "read", toolCallId: "r" })).toBeUndefined();
		commitRefused(h, "k");
		commitSent(h, 3, ["r2", "read"]);
		expect(h.call("tool_call", { toolName: "read2", toolCallId: "r2" })).toEqual({
			block: true,
			reason: PAPER_COMMIT_HELD_REASON,
		});
		// The retry's own commit lands, and the action held behind it runs on the next message.
		h.call("message_end", { message: callsMsg(["k2", "state_commit"]) });
		commitLanded(h, "k2", 4);
		h.call("message_end", { message: callsMsg(["r2", "read"]) });
		expect(h.call("tool_call", { toolName: "read2", toolCallId: "r2" })).toBeUndefined();
	});

	test("every: after a refused commit, a commit that runs before its action and lands admits it (sequential order)", () => {
		const h = install({});
		commitSent(h, 3, ["r", "read"]);
		expect(h.call("tool_call", { toolName: "read", toolCallId: "r" })).toBeUndefined();
		commitRefused(h, "k");
		commitSent(h, 3, ["r2", "read"]);
		commitLanded(h, "k", 4);
		expect(h.call("tool_call", { toolName: "read", toolCallId: "r2" })).toBeUndefined();
	});

	test("every: a commit placed before its action and ended without running holds it", () => {
		for (const preflighted of [false, true]) {
			const h = install({});
			// Rejected arguments end the commit before the tool_call hook; another extension's block ends it
			// after this handler admitted it. Either way pi ends it before preflighting the action.
			if (preflighted) commitSent(h, 3, ["r", "read"]);
			else h.call("message_end", { message: commitMsg(3, ["r", "read"]) });
			commitRejected(h, "k");
			expect(h.call("tool_call", { toolName: "read", toolCallId: "r" }), String(preflighted)).toEqual({
				block: true,
				reason: PAPER_COMMIT_HELD_REASON,
			});
		}
	});

	test("every: the stale check goes on the nearest commit before the action (parallel MCP commits)", () => {
		const commit = "mcp__sproot__state_commit";
		const message = (first: number, second: number) => ({
			role: "assistant",
			content: [
				{ type: "toolCall", id: "k1", name: commit, arguments: { patch: {}, version: first } },
				{ type: "toolCall", id: "k2", name: commit, arguments: { patch: {}, version: second } },
				{ type: "toolCall", id: "r", name: "read", arguments: {} },
			],
			timestamp: 1,
		});
		const h = install({});
		h.call("message_end", { message: message(2, 3) });
		expect(h.call("tool_call", { toolName: "read", toolCallId: "r" })).toBeUndefined();
		const g = install({});
		g.call("message_end", { message: message(3, 2) });
		expect(g.call("tool_call", { toolName: "read", toolCallId: "r" })).toEqual({
			block: true,
			reason: PAPER_COMMIT_STALE_REASON,
		});
	});

	test("every: a rejected commit holds the action behind a later commit still running (parallel MCP commits)", () => {
		const commit = "mcp__sproot__state_commit";
		const h = install({});
		h.call("message_end", {
			message: {
				role: "assistant",
				content: [
					{ type: "toolCall", id: "k1", name: commit, arguments: {} },
					{ type: "toolCall", id: "k2", name: commit, arguments: { patch: {}, version: 3 } },
					{ type: "toolCall", id: "r", name: "read", arguments: {} },
				],
				timestamp: 1,
			},
		});
		h.call("tool_execution_end", { toolName: commit, toolCallId: "k1", isError: true });
		h.call("tool_call", { toolName: commit, toolCallId: "k2", input: { patch: {}, version: 3 } });
		expect(h.call("tool_call", { toolName: "read", toolCallId: "r" })).toEqual({
			block: true,
			reason: PAPER_COMMIT_HELD_REASON,
		});
	});

	test("every: a refused commit's late end does not undo a later commit that landed (parallel MCP commits)", () => {
		const commit = "mcp__sproot__state_commit";
		const h = install({});
		h.call("message_end", {
			message: {
				role: "assistant",
				content: [
					{ type: "toolCall", id: "k1", name: commit, arguments: { patch: {}, version: 3 } },
					{ type: "toolCall", id: "k2", name: commit, arguments: { patch: {}, version: 3 } },
				],
				timestamp: 1,
			},
		});
		h.call("tool_result", { toolName: commit, toolCallId: "k1", isError: true, content: [] });
		commitLanded(h, "k2", 4);
		h.call("tool_execution_end", { toolName: commit, toolCallId: "k1", isError: true });
		h.call("message_end", { message: callsMsg(["r", "read"]) });
		expect(h.call("tool_call", { toolName: "read", toolCallId: "r" })).toBeUndefined();
	});

	test("every: a commit whose success a later handler turned into an error holds its action (sequential order)", () => {
		const h = install({});
		commitSent(h, 3, ["r", "read"]);
		h.call("tool_result", { toolName: "state_commit", toolCallId: "k", isError: false, content: [] });
		h.call("tool_execution_end", { toolName: "state_commit", toolCallId: "k", isError: true });
		expect(h.call("tool_call", { toolName: "read", toolCallId: "r" })).toEqual({
			block: true,
			reason: PAPER_COMMIT_HELD_REASON,
		});
	});

	test("K: a nested commit pi rejected before execution holds the next action", () => {
		const h = install({ requireCommit: "2" });
		commitSent(h, 3, ["r", "read"]);
		commitLanded(h, "k", 4);
		expect(h.call("tool_call", { toolName: "read", toolCallId: "r" })).toBeUndefined();
		h.call("tool_execution_end", { toolName: "state_commit", toolCallId: "n", parentToolCallId: "r", isError: true });
		expect(toolCallOutcome(h, ["read"], "read")).toEqual({ block: true, reason: PAPER_COMMIT_HELD_REASON });
	});

	test("K: a nested commit pi refused holds past the next message", () => {
		const h = install({ requireCommit: "2" });
		commitSent(h, 3, ["r", "read"]);
		commitLanded(h, "k", 4);
		expect(h.call("tool_call", { toolName: "read", toolCallId: "r" })).toBeUndefined();
		h.call("tool_result", {
			toolName: "state_commit",
			toolCallId: "n",
			parentToolCallId: "r",
			isError: true,
			content: [],
		});
		expect(toolCallOutcome(h, ["read"], "read")).toEqual({ block: true, reason: PAPER_COMMIT_HELD_REASON });
	});

	test("every: a commit naming a version below Σ that lands before its action admits it (sequential order)", () => {
		const h = install({});
		commitSent(h, 0, ["r", "read"]);
		commitLanded(h, "k", 1);
		expect(h.call("tool_call", { toolName: "read", toolCallId: "r" })).toBeUndefined();
	});

	test("every: a rejected commit followed by one that lands licenses the next action", () => {
		const h = install({});
		h.call("message_end", {
			message: {
				role: "assistant",
				content: [
					{ type: "toolCall", id: "k1", name: "state_commit", arguments: {} },
					{ type: "toolCall", id: "k2", name: "state_commit", arguments: { patch: {}, version: 3 } },
				],
				timestamp: 1,
			},
		});
		commitRejected(h, "k1");
		h.call("tool_call", { toolName: "state_commit", toolCallId: "k2", input: { patch: {}, version: 3 } });
		commitLanded(h, "k2", 4);
		h.call("message_end", { message: callsMsg(["r", "read"]) });
		expect(h.call("tool_call", { toolName: "read", toolCallId: "r" })).toBeUndefined();
	});

	test("every: a commit that runs before its action and is refused holds it (sequential order)", () => {
		const h = install({});
		commitSent(h, 3, ["r", "read"]);
		commitRefused(h, "k");
		expect(h.call("tool_call", { toolName: "read", toolCallId: "r" })).toEqual({
			block: true,
			reason: PAPER_COMMIT_HELD_REASON,
		});
	});

	test("every: a commit licenses the action beside it and not the one after (parallel MCP commit)", () => {
		const commit = "mcp__sproot__state_commit";
		const h = install({});
		h.call("message_end", {
			message: {
				role: "assistant",
				content: [
					{ type: "toolCall", id: "k", name: commit, arguments: { patch: {}, version: 3 } },
					{ type: "toolCall", id: "a", name: "read", arguments: {} },
				],
				timestamp: 1,
			},
		});
		expect(
			h.call("tool_call", { toolName: commit, toolCallId: "k", input: { patch: {}, version: 3 } }),
		).toBeUndefined();
		expect(h.call("tool_call", { toolName: "read", toolCallId: "a", input: {} })).toBeUndefined();
		commitLanded(h, "k", 4);
		h.call("message_end", { message: callsMsg(["b", "read"]) });
		expect(h.call("tool_call", { toolName: "read", toolCallId: "b", input: {} })).toEqual({
			block: true,
			reason: PAPER_COMMIT_REQUIRED_REASON,
		});
	});

	test("every: a commit whose result never arrives holds actions beside one that landed", () => {
		const h = install({});
		// Sequential order: the first commit lands, the second is rejected before execution and
		// fires no tool_result at all.
		h.call("message_end", {
			message: {
				role: "assistant",
				content: [
					{ type: "toolCall", id: "k1", name: "state_commit", arguments: { version: 3 } },
					{ type: "toolCall", id: "k2", name: "state_commit", arguments: {} },
				],
				timestamp: 1,
			},
		});
		commitLanded(h, "k1", 4);
		h.call("message_end", { message: callsMsg(["b", "read"]) });
		expect(h.call("tool_call", { toolName: "read", toolCallId: "b", input: {} })).toEqual({
			block: true,
			reason: PAPER_COMMIT_HELD_REASON,
		});
	});

	test("every: a commit at the version an independent write reached is not held", () => {
		const h = install({});
		// The store moved ahead of the cached Σ: state_get reported 2, and the commit names 2.
		h.sigma.current = commitResult(1);
		commitSent(h, 2, ["r", "read"]);
		expect(h.call("tool_call", { toolName: "read", toolCallId: "r", input: {} })).toBeUndefined();
	});

	test("every: a commit licenses one action of its message, and the rest are told so", () => {
		const h = install({});
		commitSent(h, 3, ["a", "read"], ["b", "bash"], ["c", "edit"]);
		expect(h.call("tool_call", { toolName: "read", toolCallId: "a", input: {} })).toBeUndefined();
		expect(h.call("tool_call", { toolName: "bash", toolCallId: "b", input: {} })).toEqual({
			block: true,
			reason: PAPER_COMMIT_LICENSE_REASON,
		});
		expect(h.call("tool_call", { toolName: "edit", toolCallId: "c", input: {} })).toEqual({
			block: true,
			reason: PAPER_COMMIT_LICENSE_REASON,
		});
	});

	test("K=1: behaves as every, one action per commit", () => {
		const h = install({ requireCommit: "1" });
		commitSent(h, 3, ["a", "read"], ["b", "bash"]);
		expect(h.call("tool_call", { toolName: "read", toolCallId: "a", input: {} })).toBeUndefined();
		expect(h.call("tool_call", { toolName: "bash", toolCallId: "b", input: {} })).toMatchObject({
			block: true,
			reason: PAPER_COMMIT_LICENSE_REASON,
		});
		commitLanded(h, "k", 4);
		h.call("message_end", { message: callsMsg(["c", "read"]) });
		expect(h.call("tool_call", { toolName: "read", toolCallId: "c", input: {} })).toMatchObject({
			block: true,
			reason: PAPER_COMMIT_REQUIRED_REASON,
		});
	});

	test("K=2: a commit licenses one action of its message, as every does", () => {
		const h = install({ requireCommit: "2" });
		commitSent(h, 3, ["a", "read"], ["b", "bash"], ["c", "edit"]);
		expect(h.call("tool_call", { toolName: "read", toolCallId: "a", input: {} })).toBeUndefined();
		for (const [toolCallId, toolName] of [
			["b", "bash"],
			["c", "edit"],
		]) {
			expect(h.call("tool_call", { toolName, toolCallId, input: {} })).toEqual({
				block: true,
				reason: PAPER_COMMIT_LICENSE_REASON,
			});
		}
	});

	test("K=2: the tolerance spends the license a standalone commit granted", () => {
		const h = install({ requireCommit: "2" });
		h.call("message_end", { message: callsMsg(["k", "state_commit"]) });
		commitLanded(h, "k", 4);
		h.call("message_end", { message: callsMsg(["a", "read"]) });
		expect(h.call("tool_call", { toolName: "read", toolCallId: "a", input: {} })).toBeUndefined();
		h.call("message_end", { message: callsMsg(["b", "read"]) });
		expect(h.call("tool_call", { toolName: "read", toolCallId: "b", input: {} })).toMatchObject({
			block: true,
			reason: PAPER_COMMIT_REQUIRED_REASON,
		});
	});

	test("every: a commit that never reports holds actions like a refused one", () => {
		const h = install({});
		// pi rejects a call before execution — missing arguments, say — and fires no tool_result.
		h.call("message_end", { message: commitMsg(3, ["r", "read"]) });
		commitSent(h, 3, ["r2", "read"]);
		expect(h.call("tool_call", { toolName: "read2", toolCallId: "r2" })).toMatchObject({
			block: true,
			reason: PAPER_COMMIT_HELD_REASON,
		});
		commitLanded(h, "k", 4);
		expect(h.call("tool_call", { toolName: "read2", toolCallId: "r2" })).toBeUndefined();
	});

	test("every: a state_commit report with no isError flag proves nothing", () => {
		const h = install({});
		h.call("message_end", { message: callsMsg(["k", "state_commit"]) });
		h.call("tool_result", commitReport());
		h.call("message_end", { message: callsMsg(["r", "read"]) });
		expect(h.call("tool_call", { toolName: "read", toolCallId: "r" })).toMatchObject({ block: true });
	});

	test("every: a proven commit licenses one action, which the next message must commit again", () => {
		const h = install({});
		h.call("message_end", { message: callsMsg(["k", "state_commit"]) });
		commitLanded(h, "k", 4);
		h.call("message_end", { message: callsMsg(["r", "read"]) });
		expect(h.call("tool_call", { toolName: "read", toolCallId: "r" })).toBeUndefined();
		h.call("message_end", { message: callsMsg(["r", "read"]) });
		expect(h.call("tool_call", { toolName: "read", toolCallId: "r" })).toMatchObject({ block: true });
	});

	test("every: an action refused for want of a commit runs once a later commit lands", () => {
		const h = install({});
		expect(toolCallOutcome(h, ["read"], "read")).toEqual({ block: true, reason: PAPER_COMMIT_REQUIRED_REASON });
		h.call("message_end", { message: callsMsg(["k", "state_commit"]) });
		commitLanded(h, "k", 4);
		h.call("message_end", { message: callsMsg(["r", "read"]) });
		expect(h.call("tool_call", { toolName: "read", toolCallId: "r" })).toBeUndefined();
	});

	test("every: a call another tool issued takes its parent's admission and spends no license", () => {
		const h = install({});
		h.call("message_end", { message: callsMsg(["k", "state_commit"]) });
		commitLanded(h, "k", 4);
		const nested = { toolName: "read", toolCallId: "n", parentToolCallId: "p" };
		expect(h.call("tool_call", nested)).toBeUndefined();
		expect(h.call("tool_call", nested)).toBeUndefined();
		h.call("message_end", { message: callsMsg(["r", "read"]) });
		expect(h.call("tool_call", { toolName: "read", toolCallId: "r" })).toBeUndefined();
	});

	test("every: a nested call in a message with no commit is admitted with its parent", () => {
		const h = install({});
		expect(h.call("tool_call", { toolName: "bash", toolCallId: "n", parentToolCallId: "p" })).toBeUndefined();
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
		h.sigma.current = commitResult(3);
		const omits = omittingCommits(1);
		const held: Array<Record<string, unknown>> = [user("fix the bug")];
		const tasks = 12;
		let version = 3;
		let lastOutput = "";
		let completed = 0;
		let refused = 0;
		let refusedWithCommit = 0;
		let omitted = 0;
		let batched = 0;
		let resent = 0;
		// The model works one action at a time. After a refusal it commits and repeats the action,
		// alternating between one message carrying both and a commit alone followed by the action.
		// Every fourth work step it batches three actions into one message; only the first runs, and
		// it resends the rest one per message, each with its own commit.
		let mode: "work" | "together" | "commitAlone" | "retryAlone" = "work";
		let split = false;

		const land = (id: string, name: string, text: string) => {
			held.push({ ...toolRes(id, text), toolName: name });
			h.call("tool_result", { toolName: name, toolCallId: id, isError: false, content: [{ type: "text", text }] });
			h.call("tool_execution_end", { toolName: name, toolCallId: id, isError: false });
			if (name === "state_commit") {
				version += 1;
				h.sigma.current = commitResult(version);
			} else {
				lastOutput = text;
			}
		};

		for (let step = 0; completed < tasks && step < 200; step++) {
			const batch = mode === "work" && resent === 0 && step > 0 && step % 4 === 1;
			const carries = mode !== "work" || resent > 0 || batch || !omits();
			let names: Array<[string, string]> =
				mode === "commitAlone"
					? [[`k${step}`, "state_commit"]]
					: mode === "retryAlone" || (mode === "work" && !carries)
						? [[`a${step}`, "bash"]]
						: [
								[`k${step}`, "state_commit"],
								[`a${step}`, "bash"],
							];
			if (batch) {
				names = [
					[`k${step}`, "state_commit"],
					[`a${step}.0`, "bash"],
					[`a${step}.1`, "bash"],
					[`a${step}.2`, "bash"],
				];
			}
			if (mode === "work" && !carries) omitted++;
			const message = callsMsg(...names);
			h.call("message_end", { message });
			held.push(message);

			// Alternating delivery orders: pi preflights the whole batch before executing any of it,
			// and in sequential mode each call runs before the next is preflighted.
			const sequential = step % 2 === 1;
			let blocked = false;
			const late: Array<[string, string, string]> = [];
			for (const [id, name] of names) {
				const verdict = h.call("tool_call", {
					toolName: name,
					toolCallId: id,
					input: name === "state_commit" ? { version } : {},
				}) as { block: true; reason: string } | undefined;
				if (verdict !== undefined) {
					expect(verdict.reason, `step ${step}`).toContain("state_commit");
					blocked = true;
					refused++;
					if (names.some(([, n]) => n === "state_commit")) refusedWithCommit++;
					if (batch) {
						batched++;
						expect(verdict.reason, `step ${step}`).toContain("licenses one action");
					}
					held.push({ ...toolRes(id, verdict.reason), toolName: name, isError: true });
					continue;
				}
				const text = name === "state_commit" ? `Σ is now version ${version + 1}` : `output ${step}`;
				if (sequential) land(id, name, text);
				else late.push([id, name, text]);
			}
			if (!sequential) for (const [id, name, text] of late) land(id, name, text);

			if (blocked) {
				if (mode === "work") {
					if (batch) resent = 2;
					else {
						split = !split;
						mode = split ? "commitAlone" : "together";
					}
				} else if (mode === "together") {
					mode = "work";
				}
			} else if (mode === "commitAlone") {
				mode = "retryAlone";
			} else if (mode !== "work") {
				completed++;
				mode = "work";
			} else {
				completed++;
				if (resent > 0) resent--;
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
		expect(batched).toBeGreaterThan(0);
		// Every refusal is either a commit-less action or one of the extras in a batched message.
		expect(refused).toBe(omitted + batched);
		expect(refusedWithCommit).toBe(batched);
	});
});
