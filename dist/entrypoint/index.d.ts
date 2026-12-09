import { type BoundaryAPI } from "../stateboundary/index.js";
/** The slice of pi's extension API this entrypoint depends on. Declared structurally; this
 * package has no `pi` dependency. */
export type PiExtensionAPI = BoundaryAPI;
export interface PiStateOptions {
    /** An explicit schema file; a missing one is an error. When unset, the schema is looked
     * up as described at `loadschema.ts`'s `resolveSchema`. */
    schemaPath?: string;
    /** Home directory of the `<home>/.pi/agent` fallback (used when `PI_CODING_AGENT_DIR`
     * is unset), where `pi-state/<key>/schema.json` and `pi-state/<key>/<sessionId>/state.json` are looked up after the working
     * directory. Defaults to `os.homedir()`. Exposed for tests. */
    homeDir?: string;
    /** An explicit state file. When unset, the path is resolved as described at
     * `statepath.ts`'s `resolveStatePath`. */
    statePath?: string;
    /** Defaults to `process.env`. Exposed for tests. */
    env?: NodeJS.ProcessEnv;
    log?: (message: string) => void;
}
/**
 * Installs the state loop: paper mode over the file backend. Logs and installs nothing when
 * the kill switch or the cycle count refuses.
 */
export declare function installPiState(pi: PiExtensionAPI, opts?: PiStateOptions): Promise<void>;
export default installPiState;
//# sourceMappingURL=index.d.ts.map