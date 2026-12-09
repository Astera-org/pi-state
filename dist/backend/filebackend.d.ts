import { type DocObject, type Schema } from "../agentstate/index.js";
export interface StoredState {
    exists: boolean;
    version: number;
    doc: DocObject;
}
export interface CommitResult {
    version: number;
    doc: DocObject;
}
/** Reads the state file. A missing or corrupt file (truncated, hand-edited, or not in
 * this backend's format) yields the "before the first commit" shape:
 * `exists: false, version: 0, doc: {}`. */
export declare function readFileState(path: string): Promise<StoredState>;
/** Merges `patch` onto the document at `path` under `schema` and advances the version.
 * Refusals raised by `merge` propagate unchanged and write nothing. Throws if the write
 * lock cannot be acquired within LOCK_TIMEOUT_MS. */
export declare function commitFileState(path: string, schema: Schema, patch: DocObject): Promise<CommitResult>;
//# sourceMappingURL=filebackend.d.ts.map