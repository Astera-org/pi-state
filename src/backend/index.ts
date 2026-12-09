// The file backend: Σ storage as a JSON file at a caller-supplied path. See filebackend.ts.

export type { CommitResult, StoredState } from "./filebackend.js";
export { commitFileState, readFileState } from "./filebackend.js";
