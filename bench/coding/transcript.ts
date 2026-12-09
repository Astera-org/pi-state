// The short coding task: remove `pi.replaceTranscript` from Astera-org/pi, starting at the
// commit before its removal. The check: no `replaceTranscript` left in tracked or untracked
// files, the root and examples type-checks pass, and the two coding-agent test files the
// removal changed pass. The removal commit (417e7ea3) passes the check; its parent fails it.

import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { writeFile } from "node:fs/promises";
import { promisify } from "node:util";
import { OBSERVATION_HEADING } from "../../dist/index.js";
import { messageText, type Policy } from "../mock.ts";

export const TRANSCRIPT_REPO = "https://github.com/Astera-org/pi.git";

/** The parent of the removal commit. */
const TRANSCRIPT_COMMIT = "0633e45ca9b19a9cafedd5c47a56b2baa1998ba8";

const TESTS = ["test/extensions-runner.test.ts", "test/context-rewriting-accounting.test.ts"];

export const TRANSCRIPT_PROMPT =
	"Remove the `pi.replaceTranscript` extension API from this repository: its implementation, types, exports, " +
	"documentation, examples and tests. No reference to `replaceTranscript` may remain. `npx tsc --noEmit` at the " +
	`repository root and \`npx vitest --run ${TESTS.join(" ")}\` in packages/coding-agent must pass.`;

const run = promisify(execFile);

/** Exit code 0, as a boolean; output beyond 64 MiB fails. */
async function passes(command: string, args: string[], cwd: string): Promise<boolean> {
	return run(command, args, { cwd, maxBuffer: 64 << 20, timeout: 600_000 }).then(
		() => true,
		() => false,
	);
}

/** A clone of `repo` at TRANSCRIPT_COMMIT, installed and built, at `dir`; reused when present. */
export async function prepareTranscript(dir: string, repo: string): Promise<void> {
	const ready = `${dir}.ready`;
	if (existsSync(ready)) return;
	await run("git", ["clone", "--quiet", repo, dir]);
	await run("git", ["checkout", "--quiet", TRANSCRIPT_COMMIT], { cwd: dir });
	await run("npm", ["ci", "--ignore-scripts", "--no-audit", "--no-fund"], { cwd: dir, maxBuffer: 64 << 20 });
	await run("npm", ["run", "build"], { cwd: dir, maxBuffer: 64 << 20 });
	await writeFile(ready, "");
}

/** A copy of the prepared clone at `dir`. */
export async function setupTranscript(template: string, dir: string): Promise<void> {
	await run("cp", ["-a", template, dir]);
}

export interface TranscriptCheck {
	/** Lines of tracked or untracked, not ignored, text files that mention `replaceTranscript`. */
	references: number;
	typecheck: boolean;
	examples: boolean;
	tests: boolean;
}

/** Lines mentioning `replaceTranscript`, counted per file by `git grep -c`. Only exit code 1 means
 * none; any other failure throws. */
export async function countReferences(dir: string): Promise<number> {
	const grep = run("git", ["grep", "--untracked", "-I", "-c", "replaceTranscript"], { cwd: dir, maxBuffer: 64 << 20 });
	const stdout = await grep.then(
		(result) => result.stdout,
		(err: { code?: unknown }) => {
			if (err.code === 1) return "";
			throw err;
		},
	);
	return stdout
		.split("\n")
		.filter(Boolean)
		.reduce((sum, line) => sum + Number(line.slice(line.lastIndexOf(":") + 1)), 0);
}

export async function checkTranscript(dir: string): Promise<TranscriptCheck> {
	return {
		references: await countReferences(dir),
		typecheck: await passes("npx", ["tsc", "--noEmit"], dir),
		examples: await passes("npx", ["tsc", "--noEmit", "-p", "packages/coding-agent/examples/tsconfig.json"], dir),
		tests: await passes("npx", ["vitest", "--run", ...TESTS], `${dir}/packages/coding-agent`),
	};
}

export function transcriptPassed(check: TranscriptCheck): boolean {
	return check.references === 0 && check.typecheck && check.examples && check.tests;
}

/** Mock policy: one `git grep`, then a reply without a tool call. It does not do the task. */
export const transcriptPolicy: Policy = (messages) =>
	messages.some((m) => m.role === "tool" || messageText(m).includes(OBSERVATION_HEADING))
		? { text: "Stopping." }
		: { toolCalls: [{ name: "bash", arguments: { command: "git grep -c replaceTranscript" } }] };
