// Versioned JSON file storage for Σ.
// A fixed temp path, created with O_EXCL, serializes concurrent writers. Each writer
// re-reads the document under the lock and merges onto it. Atomic rename ensures readers
// see a complete file. The temp file also serves as the lock.

import { mkdir, open, readFile, rename, unlink } from "node:fs/promises";
import { dirname } from "node:path";
import { type DocObject, marshal, merge, type Schema, unmarshal } from "../agentstate/index.js";
import { rawJsonMember } from "../stateboundary/statewindow.js";

export interface StoredState {
	exists: boolean;
	version: number;
	doc: DocObject;
}

export interface CommitResult {
	version: number;
	doc: DocObject;
}

const VERSION_PATTERN = /^[0-9]+$/;

function parseStoredText(text: string): { version: number; doc: DocObject } | null {
	const versionText = rawJsonMember(text, "version");
	const docText = rawJsonMember(text, "doc");
	if (versionText === null || docText === null || !VERSION_PATTERN.test(versionText)) return null;
	try {
		return { version: Number(versionText), doc: unmarshal(docText) };
	} catch {
		return null;
	}
}

/** Reads the state file. A missing or corrupt file (truncated, hand-edited, or not in
 * this backend's format) yields the "before the first commit" shape:
 * `exists: false, version: 0, doc: {}`. */
export async function readFileState(path: string): Promise<StoredState> {
	let text: string;
	try {
		text = await readFile(path, "utf8");
	} catch {
		return { exists: false, version: 0, doc: {} };
	}
	const parsed = parseStoredText(text);
	if (parsed === null) return { exists: false, version: 0, doc: {} };
	return { exists: true, version: parsed.version, doc: parsed.doc };
}

function isEexist(err: unknown): boolean {
	return typeof err === "object" && err !== null && (err as NodeJS.ErrnoException).code === "EEXIST";
}

const LOCK_RETRY_MS = 15;
const LOCK_TIMEOUT_MS = 5000;

function sleep(ms: number): Promise<void> {
	return new Promise((resolve) => setTimeout(resolve, ms));
}

/** Merges `patch` onto the document at `path` under `schema` and advances the version.
 * Refusals raised by `merge` propagate unchanged and write nothing. Throws if the write
 * lock cannot be acquired within LOCK_TIMEOUT_MS. */
export async function commitFileState(path: string, schema: Schema, patch: DocObject): Promise<CommitResult> {
	const tmpPath = `${path}.tmp`;
	await mkdir(dirname(path), { recursive: true });
	const deadline = Date.now() + LOCK_TIMEOUT_MS;
	for (;;) {
		let handle: Awaited<ReturnType<typeof open>> | undefined;
		try {
			handle = await open(tmpPath, "wx");
		} catch (err) {
			if (isEexist(err)) {
				if (Date.now() > deadline) {
					throw new Error(
						`pi-state: could not acquire the exclusive write lock at ${tmpPath} within ${LOCK_TIMEOUT_MS}ms`,
					);
				}
				await sleep(LOCK_RETRY_MS);
				continue;
			}
			throw err;
		}
		try {
			const current = await readFileState(path);
			const merged = merge(current.doc, patch, schema);
			const nextVersion = current.version + 1;
			await handle.writeFile(`{"version":${nextVersion},"doc":${marshal(merged)}}`, "utf8");
			await handle.close();
			handle = undefined;
			await rename(tmpPath, path);
			return { version: nextVersion, doc: merged };
		} finally {
			if (handle !== undefined) {
				await handle.close().catch(() => {});
				await unlink(tmpPath).catch(() => {});
			}
		}
	}
}
