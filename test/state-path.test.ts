// The state path lookup chain: explicit statePath, then
// <agent dir>/pi-state/<key>/<sessionId>/state.json (created when absent).

import { existsSync } from "node:fs";
import { mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, sep } from "node:path";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { installPiState } from "../src/entrypoint/index.js";
import { projectPath } from "../src/entrypoint/projectpaths.js";
import { resolveStatePath } from "../src/entrypoint/statepath.js";
import { STATE_HEADING } from "../src/stateboundary/index.js";

type Handler = (event: unknown, ctx: unknown) => unknown;

/** A fake `pi` whose `emit` runs the one handler installed for an event. */
async function installedPi(opts: { statePath?: string } = {}) {
	const handlers = new Map<string, Handler>();
	await installPiState(
		{ on: (event, handler) => handlers.set(event, handler) },
		{ homeDir, env: {}, log: () => {}, ...opts },
	);
	return (event: string, payload: unknown, ctx: unknown) => handlers.get(event)!(payload, ctx);
}

const SESSION = "session-a";
const ctxFor = (sessionId: string) => ({ sessionManager: { getSessionId: () => sessionId } });

const scopedHomeState = async (sessionId = SESSION) => projectPath("state.json", homeDir, sessionId);

async function writeHomeState(objective: string): Promise<void> {
	const path = await scopedHomeState();
	await mkdir(dirname(path), { recursive: true });
	await writeFile(path, `{"version":7,"doc":{"objective":"${objective}"}}`, "utf8");
}

let projectDir: string;
let homeDir: string;
let originalCwd: string;
let logs: string[];

beforeEach(async () => {
	originalCwd = process.cwd();
	projectDir = await mkdtemp(join(tmpdir(), "pi-state-project-"));
	homeDir = await mkdtemp(join(tmpdir(), "pi-state-home-"));
	process.chdir(projectDir);
	logs = [];
	vi.stubEnv("PI_CODING_AGENT_DIR", "");
});

afterEach(async () => {
	vi.unstubAllEnvs();
	process.chdir(originalCwd);
	await rm(projectDir, { recursive: true, force: true });
	await rm(homeDir, { recursive: true, force: true });
});

const resolve = (extra: { statePath?: string; sessionId?: string } = {}) =>
	resolveStatePath({ homeDir, sessionId: SESSION, log: (m) => logs.push(m), ...extra });

/** Σ as the context projection carries it, read under `ctx`. */
async function sigmaUnder(emit: Awaited<ReturnType<typeof installedPi>>, ctx: unknown) {
	const { messages } = (await emit("context", { messages: [] }, ctx)) as {
		messages: Array<{ content: Array<{ text: string }> }>;
	};
	return JSON.parse(messages[0]!.content[0]!.text.slice(`${STATE_HEADING}\n\`\`\`json\n`.length, -"\n```".length));
}

/** Applies a patch setting `objective`, as one assistant reply's `message_end`. */
async function patchUnder(emit: Awaited<ReturnType<typeof installedPi>>, ctx: unknown, objective: string) {
	const text = `\`\`\`state_patch\n{"objective":"${objective}"}\n\`\`\``;
	await emit(
		"message_end",
		{ message: { role: "assistant", content: [{ type: "text", text }], stopReason: "stop" } },
		ctx,
	);
}

async function installedState(extra: { statePath?: string; sessionId?: string } = {}) {
	const { sessionId = SESSION, ...opts } = extra;
	const emit = await installedPi(opts);
	const ctx = ctxFor(sessionId);
	return { get: () => sigmaUnder(emit, ctx), commit: (objective = "x") => patchUnder(emit, ctx, objective) };
}

describe("state path lookup chain", () => {
	test("no state files anywhere: resolves under the home directory", async () => {
		expect(await resolve()).toBe(await scopedHomeState());
		expect(logs).toEqual([expect.stringContaining(homeDir)]);
	});

	test("no state files anywhere: the first patch creates the file under the home directory only", async () => {
		const { get, commit } = await installedState();
		expect(await get()).toEqual({});
		await commit("x");
		expect(existsSync(await scopedHomeState())).toBe(true);
		expect(existsSync(join(projectDir, ".pi-state"))).toBe(false);
		expect(await get()).toEqual({ objective: "x" });
	});

	test("the home file is used when only it exists", async () => {
		await writeHomeState("from home");
		expect(await resolve()).toBe(await scopedHomeState());
		expect(await (await installedState()).get()).toEqual({ objective: "from home" });
	});

	test("an explicit statePath is used unconditionally", async () => {
		await writeHomeState("from home");
		const statePath = join(projectDir, "explicit.json");
		expect(await resolve({ statePath })).toBe(statePath);
		expect(logs).toEqual([]);
		const { get, commit } = await installedState({ statePath });
		expect(await get()).toEqual({});
		await commit("x");
		expect(existsSync(statePath)).toBe(true);
	});

	test("different working directories get different home files, and the same one a stable file", async () => {
		const first = await resolve();
		expect(await resolve()).toBe(first);
		const otherDir = await mkdtemp(join(tmpdir(), "pi-state-project-"));
		try {
			process.chdir(otherDir);
			const second = await resolve();
			expect(second).not.toBe(first);
			expect(dirname(dirname(dirname(second)))).toBe(dirname(dirname(dirname(first))));
			process.chdir(projectDir);
			expect(await resolve()).toBe(first);
		} finally {
			process.chdir(projectDir);
			await rm(otherDir, { recursive: true, force: true });
		}
	});

	test("two sessions in one working directory get different home files under the same project directory", async () => {
		const a = await resolve({ sessionId: "session-a" });
		const b = await resolve({ sessionId: "session-b" });
		expect(a).not.toBe(b);
		expect(dirname(dirname(a))).toBe(dirname(dirname(b)));
		expect(await resolve({ sessionId: "session-a" })).toBe(a);
	});

	test("state written in one session is not visible to another session in the same directory", async () => {
		const a = await installedState({ sessionId: "session-a" });
		const b = await installedState({ sessionId: "session-b" });
		await a.commit("from a");
		expect(await b.get()).toEqual({});
		await b.commit("from b");
		expect(await a.get()).toEqual({ objective: "from a" });
		expect(await b.get()).toEqual({ objective: "from b" });
	});

	test("one installation follows the session id across calls", async () => {
		const emit = await installedPi();
		await patchUnder(emit, ctxFor("session-a"), "a");
		expect(await sigmaUnder(emit, ctxFor("session-b"))).toEqual({});
		expect(await sigmaUnder(emit, ctxFor("session-a"))).toEqual({ objective: "a" });
	});

	test("a context without a session id fails the projection unless statePath is set", async () => {
		const emit = await installedPi();
		await expect(sigmaUnder(emit, {})).rejects.toThrow(/no session id/);
	});

	test("an unusable session id is rejected", async () => {
		for (const sessionId of ["../escape", "..", ".", "", "a/b", "a\\b", "a\0b"]) {
			await expect(resolve({ sessionId })).rejects.toThrow(/not usable/);
		}
	});

	test("an explicit statePath does not touch ctx", async () => {
		const emit = await installedPi({ statePath: join(projectDir, "explicit.json") });
		const ctx = {
			sessionManager: {
				getSessionId: () => {
					throw new Error("unavailable");
				},
			},
		};
		expect(await sigmaUnder(emit, ctx)).toEqual({});
	});

	test("PI_CODING_AGENT_DIR replaces ~/.pi/agent as the base directory", async () => {
		vi.stubEnv("PI_CODING_AGENT_DIR", join(homeDir, "agent"));
		const path = await resolve();
		expect(path.startsWith(join(homeDir, "agent", "pi-state") + sep)).toBe(true);
		expect(path).not.toContain(join(".pi", "agent"));
	});

	test("the default base directory is <home>/.pi/agent", async () => {
		expect((await resolve()).startsWith(join(homeDir, ".pi", "agent", "pi-state") + sep)).toBe(true);
	});

	test("a symlinked working directory resolves to the same home file as its target", async () => {
		const link = join(homeDir, "link");
		await symlink(projectDir, link);
		const direct = await resolve();
		process.chdir(link);
		expect(await resolve()).toBe(direct);
	});
});
