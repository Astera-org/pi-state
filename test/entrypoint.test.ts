// End-to-end tests of the entrypoint: a fake `pi` host that runs the installed handlers in
// pi's order (`message_end`, then `tool_call` for each tool call left in the message), a real
// state file on disk, and the `context` projection carrying Σ.

import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { readFileState } from "../src/backend/index.js";
import { installPiState, type PiExtensionAPI } from "../src/entrypoint/index.js";
import { OBSERVATION_PREAMBLE, PATCH_REJECTED, STATE_WINDOW_PREAMBLE } from "../src/stateboundary/index.js";

type Handler = (event: unknown, ctx: unknown) => unknown;

function fakePi(): PiExtensionAPI & {
	handlers: Array<{ event: string; handler: Handler }>;
	emit(event: string, payload: unknown, ctx?: unknown): Promise<unknown>;
} {
	const handlers: Array<{ event: string; handler: Handler }> = [];
	return {
		handlers,
		on: (event, handler) => handlers.push({ event, handler }),
		emit: async (event, payload, ctx = {}) => {
			let result: unknown;
			for (const h of handlers) if (h.event === event) result = (await h.handler(payload, ctx)) ?? result;
			return result;
		},
	};
}

const userMsg = (text: string) => ({ role: "user", content: text, timestamp: 1 });
const callMsg = (id: string) => ({
	role: "assistant",
	content: [{ type: "toolCall", id, name: "read", arguments: {} }],
	timestamp: 1,
});
const toolResultMsg = (id: string) => ({
	role: "toolResult",
	toolCallId: id,
	toolName: "read",
	content: [{ type: "text", text: "x" }],
	isError: false,
	timestamp: 1,
});

/** An assistant reply: reasoning, a `state_patch` block holding `patch` (none when undefined), then one call per id. */
const reply = (patch: string | undefined, ids: string[]) => ({
	role: "assistant",
	content: [
		{ type: "text", text: patch === undefined ? "Reading." : `Reading.\n\n\`\`\`state_patch\n${patch}\n\`\`\`` },
		...ids.map((id) => ({ type: "toolCall", id, name: "read", arguments: { path: id } })),
	],
	stopReason: "toolUse",
	timestamp: 1,
});

/** Runs one reply as pi does; returns the ids of the tool calls that ran and the block reasons. */
async function step(pi: ReturnType<typeof fakePi>, message: ReturnType<typeof reply>, ctx: unknown = {}) {
	const replaced = (await pi.emit("message_end", { message }, ctx)) as { message?: typeof message } | undefined;
	const final = replaced?.message ?? message;
	const ran: string[] = [];
	const blocked: string[] = [];
	for (const block of final.content) {
		if (block.type !== "toolCall") continue;
		const id = (block as { id: string }).id;
		const outcome = (await pi.emit("tool_call", { toolName: "read", toolCallId: id, input: {} }, ctx)) as
			| { block?: boolean; reason?: string }
			| undefined;
		if (outcome?.block) blocked.push(outcome.reason ?? "");
		else ran.push(id);
	}
	return { final, ran, blocked };
}

/** The Σ text the next model call's context carries. */
async function sigmaInContext(pi: ReturnType<typeof fakePi>, ctx: unknown = {}): Promise<string> {
	const { messages } = (await pi.emit("context", { messages: [userMsg("go")] }, ctx)) as {
		messages: Array<{ content: string }>;
	};
	return messages[0]!.content.slice(STATE_WINDOW_PREAMBLE.length);
}

/** The system prompt `before_agent_start` returns for `base`. */
async function systemPrompt(pi: ReturnType<typeof fakePi>, base = "base"): Promise<string> {
	return ((await pi.emit("before_agent_start", { systemPrompt: base })) as { systemPrompt: string }).systemPrompt;
}

let dir: string;
let schemaPath: string;
let statePath: string;

beforeEach(async () => {
	dir = await mkdtemp(join(tmpdir(), "pi-state-entrypoint-"));
	schemaPath = join(dir, "schema.json");
	statePath = join(dir, "state.json");
	await writeFile(
		schemaPath,
		JSON.stringify({ maxStateBytes: 64, keys: { objective: { type: "string" }, step: { type: "number" } } }),
		"utf8",
	);
});

afterEach(async () => {
	vi.unstubAllEnvs();
	await rm(dir, { recursive: true, force: true });
});

async function installed(env: NodeJS.ProcessEnv = {}) {
	const pi = fakePi();
	await installPiState(pi, { schemaPath, statePath, env, log: () => {} });
	return pi;
}

test("refuses when no schema file is present, naming the path", async () => {
	await expect(installPiState(fakePi(), { schemaPath: join(dir, "missing-schema.json"), statePath })).rejects.toThrow(
		/no schema file at/,
	);
});

describe("one step: the state patch and the action in one reply", () => {
	test("a patch and an action update Σ and run the action", async () => {
		const pi = await installed();
		const { final, ran, blocked } = await step(pi, reply('{"objective":"ship it","step":1}', ["a"]));
		expect(ran).toEqual(["a"]);
		expect(blocked).toEqual([]);
		expect((await readFileState(statePath)).doc).toEqual({ objective: "ship it", step: expect.anything() });
		expect(await sigmaInContext(pi)).toBe('{"objective":"ship it","step":1}');
		expect(JSON.stringify(final.content)).not.toContain("state_patch");
	});

	test("{} runs the action and leaves Σ unchanged", async () => {
		const pi = await installed();
		await step(pi, reply('{"objective":"ship it"}', ["a"]));
		const { ran } = await step(pi, reply("{}", ["b"]));
		expect(ran).toEqual(["b"]);
		expect(await sigmaInContext(pi)).toBe('{"objective":"ship it"}');
	});

	test("an invalid patch leaves Σ unchanged and the action unrun, and its error is the action's result", async () => {
		const pi = await installed();
		await step(pi, reply('{"objective":"ship it"}', ["a"]));
		for (const patch of ['{"nope":1}', '{"step":"one"}', `{"objective":"${"x".repeat(64)}"}`, "{"]) {
			const { ran, blocked } = await step(pi, reply(patch, ["b"]));
			expect(ran, patch).toEqual([]);
			expect(blocked, patch).toEqual([
				expect.stringMatching(new RegExp(`^${PATCH_REJECTED} and this tool call did not run: .`)),
			]);
			expect(await sigmaInContext(pi), patch).toBe('{"objective":"ship it"}');
		}
	});

	test("only the first of two actions runs", async () => {
		const pi = await installed();
		const { final, ran } = await step(pi, reply("{}", ["a", "b"]));
		expect(ran).toEqual(["a"]);
		expect(final.content.filter((b) => b.type === "toolCall")).toHaveLength(1);
	});

	test("a reply without a patch block runs its action", async () => {
		const pi = await installed();
		expect((await step(pi, reply(undefined, ["a"]))).ran).toEqual(["a"]);
	});

	test("patch numbers keep their exact digits", async () => {
		const pi = await installed();
		await step(pi, reply('{"step":9999999999999999}', ["a"]));
		expect(await sigmaInContext(pi)).toBe('{"step":9999999999999999}');
	});
});

test("a rejection reaches the next prompt of a resumed session whose transcript holds an unanswered call", async () => {
	const pi = await installed();
	const { final, blocked } = await step(pi, reply('{"nope":1}', ["b"]));
	// The resumed transcript: an aborted first run left call z unanswered.
	const held = [
		userMsg("first"),
		{
			role: "assistant",
			content: [{ type: "toolCall", id: "z", name: "read", arguments: {} }],
			stopReason: "aborted",
		},
		userMsg("continue"),
		final,
		{ ...toolResultMsg("b"), content: [{ type: "text", text: blocked[0]! }], isError: true },
	];
	const { messages } = (await pi.emit("context", { messages: held })) as { messages: Array<{ content: unknown }> };
	expect(messages.at(-1)!.content).toEqual([
		{ type: "text", text: OBSERVATION_PREAMBLE },
		{ type: "text", text: blocked[0] },
	]);
	expect(blocked[0]).toMatch(new RegExp(`^${PATCH_REJECTED}`));
});

describe("Σ persists in the file backend", () => {
	test("Σ survives a session restart", async () => {
		const homeDir = join(dir, "home");
		vi.stubEnv("PI_CODING_AGENT_DIR", "");
		const ctx = { sessionManager: { getSessionId: () => "S1" } };
		const install = async () => {
			const pi = fakePi();
			await installPiState(pi, { schemaPath, homeDir, env: {}, log: () => {} });
			return pi;
		};

		const first = await install();
		await step(first, reply('{"objective":"ship it"}', ["a"]), ctx);

		const resumed = await install();
		expect(await sigmaInContext(resumed, ctx)).toBe('{"objective":"ship it"}');
		expect(await sigmaInContext(resumed, { sessionManager: { getSessionId: () => "S2" } })).toBe("{}");
	});

	test("a patch decided against a Σ another writer has since changed is rejected, and the next prompt carries the new Σ", async () => {
		const first = await installed();
		const second = await installed();
		expect(await sigmaInContext(first)).toBe("{}");
		expect(await sigmaInContext(second)).toBe("{}");

		expect((await step(first, reply('{"objective":"from first"}', ["a"]))).ran).toEqual(["a"]);
		const stale = await step(second, reply('{"objective":"from second"}', ["b"]));
		expect(stale.ran).toEqual([]);
		expect(stale.blocked).toEqual([expect.stringContaining("the stored version is 1")]);
		expect((await readFileState(statePath)).doc).toEqual({ objective: "from first" });

		expect(await sigmaInContext(second)).toBe('{"objective":"from first"}');
		expect((await step(second, reply('{"step":2}', ["c"]))).ran).toEqual(["c"]);
		expect((await readFileState(statePath)).doc).toEqual({ objective: "from first", step: expect.anything() });
	});

	test("Σ is {} before the first step", async () => {
		expect(await sigmaInContext(await installed())).toBe("{}");
	});
});

describe("installation", () => {
	test("PI_STATE_LOOP=off installs nothing and logs why", async () => {
		const pi = fakePi();
		const logs: string[] = [];
		await installPiState(pi, { schemaPath, statePath, env: { PI_STATE_LOOP: "off" }, log: (m) => logs.push(m) });
		expect(pi.handlers).toEqual([]);
		expect(logs.some((l) => l.includes("kill switch is off"))).toBe(true);
	});

	test("the system prompt carries the contract, the patch schema and the byte cap", async () => {
		const prompt = await systemPrompt(await installed());
		expect(prompt).toMatch(/^base\n\n.*```state_patch/s);
		expect(prompt).toContain('"objective":{"type":["string","null"]}');
		expect(prompt).toContain("at most 64 bytes");
	});

	test("defaults to one trailing cycle, and PI_STATE_WINDOW_CYCLES sets more", async () => {
		const held = [userMsg("go"), callMsg("a"), toolResultMsg("a"), callMsg("b"), toolResultMsg("b")];
		const projectWith = async (env: NodeJS.ProcessEnv) =>
			((await (await installed(env)).emit("context", { messages: held })) as { messages: unknown[] }).messages;
		expect((await projectWith({})).length).toBe(4);
		expect((await projectWith({ PI_STATE_WINDOW_CYCLES: "2" })).length).toBe(6);
	});

	test("PI_STATE_WINDOW_CYCLES=0 installs nothing: the window must keep the latest observation", async () => {
		const pi = fakePi();
		const logs: string[] = [];
		await installPiState(pi, {
			schemaPath,
			statePath,
			env: { PI_STATE_WINDOW_CYCLES: "0" },
			log: (m) => logs.push(m),
		});
		expect(pi.handlers).toEqual([]);
		expect(logs.some((l) => l.includes("[condition=cycles fault=yes]"))).toBe(true);
	});

	test("cancels pi's compaction", async () => {
		expect(await (await installed()).emit("session_before_compact", { reason: "manual" })).toEqual({ cancel: true });
	});
});

describe("auto sizing (the default for a schema with no maxStateBytes): resolving it from a context window", () => {
	async function writeAutoSchema(overrides: Record<string, unknown> = {}): Promise<void> {
		await writeFile(schemaPath, JSON.stringify({ keys: { objective: { type: "string" } }, ...overrides }), "utf8");
	}

	async function capInPrompt(pi: ReturnType<typeof fakePi>): Promise<number> {
		return Number(/at most (\d+) bytes/.exec(await systemPrompt(pi))![1]);
	}

	test("with no context window resolvable at all, falls back to DEFAULT_MAX_STATE_BYTES", async () => {
		await writeAutoSchema();
		expect(await capInPrompt(await installed())).toBe(4096);
	});

	test("PI_STATE_CONTEXT_WINDOW_TOKENS resolves it at install time, before any session starts", async () => {
		await writeAutoSchema();
		const pi = await installed({ PI_STATE_CONTEXT_WINDOW_TOKENS: "100000" });
		expect(await capInPrompt(pi)).toBe(200000); // 50% of 100000 tokens * 4 bytes/token
	});

	test("session_start's live model.contextWindow supersedes the env-var guess", async () => {
		await writeAutoSchema();
		const pi = await installed({ PI_STATE_CONTEXT_WINDOW_TOKENS: "100000" });
		expect(await capInPrompt(pi)).toBe(200000);
		await pi.emit("session_start", {}, { model: { contextWindow: 150000 } });
		expect(await capInPrompt(pi)).toBe(300000);
	});

	test("model_select re-resolves it against the newly selected model", async () => {
		await writeAutoSchema({ autoMaxStateBytesPercent: 25 });
		const pi = await installed();
		expect(await capInPrompt(pi)).toBe(4096);
		await pi.emit("model_select", { type: "model_select", model: { contextWindow: 100000 }, source: "set" });
		expect(await capInPrompt(pi)).toBe(100000); // 25% of 100000 tokens * 4 bytes/token
	});

	test("an explicit maxStateBytes in the schema file always wins over auto sizing", async () => {
		await writeAutoSchema({ maxStateBytes: 4096 });
		const pi = await installed({ PI_STATE_CONTEXT_WINDOW_TOKENS: "100000" });
		expect(await capInPrompt(pi)).toBe(4096);
		await pi.emit("session_start", {}, { model: { contextWindow: 200000 } });
		expect(await capInPrompt(pi)).toBe(4096);
	});
});
