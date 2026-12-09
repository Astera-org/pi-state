// Tests for the file backend: Σ storage as a JSON file for a standalone extension.
// See src/backend/filebackend.ts.

import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import type { Schema } from "../src/agentstate/index.js";
import { commitFileState, readFileState } from "../src/backend/index.js";
import { patch } from "./helpers.js";

const testSchema: Schema = {
	maxStateBytes: 4096,
	keys: {
		objective: { type: "string" },
		step: { type: "number" },
		done: { type: "bool" },
	},
};

let dir: string;
let statePath: string;

beforeEach(async () => {
	dir = await mkdtemp(join(tmpdir(), "pi-state-filebackend-"));
	statePath = join(dir, "state.json");
});

afterEach(async () => {
	await rm(dir, { recursive: true, force: true });
});

describe("readFileState", () => {
	test("a missing file reads as 'before the first commit': exists false, version 0, empty doc", async () => {
		const state = await readFileState(join(dir, "nope.json"));
		expect(state).toEqual({ exists: false, version: 0, doc: {} });
	});

	test("a corrupt file reads the same way rather than throwing", async () => {
		await writeFile(statePath, "not json at all{{{", "utf8");
		const state = await readFileState(statePath);
		expect(state).toEqual({ exists: false, version: 0, doc: {} });

		await writeFile(statePath, '{"version":"oops","doc":{}}', "utf8");
		expect(await readFileState(statePath)).toEqual({ exists: false, version: 0, doc: {} });

		await writeFile(statePath, '{"version":1,"doc":"not an object"}', "utf8");
		expect(await readFileState(statePath)).toEqual({ exists: false, version: 0, doc: {} });
	});

	test("reads back a committed document exactly", async () => {
		await commitFileState(statePath, testSchema, patch(`{"objective":"ship it","step":1}`));
		const state = await readFileState(statePath);
		expect(state.exists).toBe(true);
		expect(state.version).toBe(1);
		expect(state.doc.objective).toBe("ship it");
	});
});

describe("commitFileState", () => {
	test("each commit merges onto the stored document and advances the version", async () => {
		const first = await commitFileState(statePath, testSchema, patch(`{"objective":"a"}`));
		expect(first.version).toBe(1);
		const second = await commitFileState(statePath, testSchema, patch(`{"step":2}`));
		expect(second.version).toBe(2);
		expect(second.doc.objective).toBe("a");
		expect(String(second.doc.step)).toBe("2");
	});

	test("a merge refusal (e.g. an unknown key) propagates and writes nothing", async () => {
		await expect(commitFileState(statePath, testSchema, patch(`{"nope":"x"}`))).rejects.toThrow(/not declared/);
		expect(await readFileState(statePath)).toEqual({ exists: false, version: 0, doc: {} });
	});

	test("concurrent writers are serialized: every patch is merged and the file stays parseable", async () => {
		const keys = ["objective", "step", "done"];
		const values = ['"a"', "2", "true"];
		await Promise.all(keys.map((key, i) => commitFileState(statePath, testSchema, patch(`{"${key}":${values[i]}}`))));
		const onDisk = await readFileState(statePath);
		expect(onDisk.version).toBe(3);
		expect(Object.keys(onDisk.doc).sort()).toEqual([...keys].sort());
		const raw = await readFile(statePath, "utf8");
		expect(() => JSON.parse(raw)).not.toThrow();
	});

	test("no leftover temp file after concurrent commits: the lock path is always cleaned up", async () => {
		await Promise.allSettled([
			commitFileState(statePath, testSchema, patch(`{"objective":"a"}`)),
			commitFileState(statePath, testSchema, patch(`{"nope":"b"}`)),
			commitFileState(statePath, testSchema, patch(`{"objective":"c"}`)),
		]);
		await expect(readFile(`${statePath}.tmp`, "utf8")).rejects.toThrow();
	});
});
