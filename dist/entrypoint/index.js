// The pi extension entrypoint: installs paper mode (`../stateboundary`) over Σ stored by the
// file backend (`../backend`). Each assistant message carries a state patch, validated and
// merged by `../agentstate` before the message's action runs.
import { marshal, parsePatch } from "../agentstate/index.js";
import { commitFileState, readFileState } from "../backend/index.js";
import { installPaperMode, stateBoundaryNotInstalled, stateWindowSetting, } from "../stateboundary/index.js";
import { applyAutoMaxStateBytes, contextWindowFromModelHolder, contextWindowTokensFromEnv } from "./autocap.js";
import { paperOptionsFromEnv } from "./env.js";
import { resolveSchema } from "./loadschema.js";
import { patchSchemaText } from "./patchschema.js";
import { stateLocator } from "./statepath.js";
/**
 * Installs the state loop: paper mode over the file backend. Logs and installs nothing when
 * the kill switch or the cycle count refuses.
 */
export async function installPiState(pi, opts = {}) {
    const env = opts.env ?? process.env;
    const log = opts.log ?? ((message) => console.error(message));
    const locate = stateLocator({ statePath: opts.statePath, homeDir: opts.homeDir, log });
    const schema = await resolveSchema({ schemaPath: opts.schemaPath, homeDir: opts.homeDir, log });
    // Captured before anything assigns schema.maxStateBytes; applyAutoMaxStateBytes needs
    // the value the schema file declared.
    const declaredMaxStateBytes = schema.maxStateBytes;
    // Install-time resolution: before a session starts, only the env var is available.
    applyAutoMaxStateBytes(schema, declaredMaxStateBytes, contextWindowTokensFromEnv(env), log);
    const setting = stateWindowSetting(paperOptionsFromEnv(env));
    if ("condition" in setting) {
        log(stateBoundaryNotInstalled(setting));
        return;
    }
    // The version of Σ each state file's latest prompt carried. A patch commits against it, so
    // a write made since that prompt was built refuses the patch (StaleStateVersionError).
    const promptVersions = new Map();
    const store = {
        read: async (ctx) => {
            const path = await locate(ctx);
            const state = await readFileState(path);
            promptVersions.set(path, state.version);
            return marshal(state.doc);
        },
        apply: async (ctx, patch) => {
            const path = await locate(ctx);
            const version = promptVersions.get(path) ?? (await readFileState(path)).version;
            await commitFileState(path, schema, parsePatch(patch), version);
        },
        schema: () => patchSchemaText(schema),
    };
    installPaperMode(pi, setting, store, { log });
    pi.on("session_start", (_event, ctx) => {
        // A model's contextWindow takes precedence over the env var (see autocap.ts).
        const contextWindowTokens = contextWindowFromModelHolder(ctx) ?? contextWindowTokensFromEnv(env);
        applyAutoMaxStateBytes(schema, declaredMaxStateBytes, contextWindowTokens, log);
    });
    pi.on("model_select", (event) => {
        const contextWindowTokens = contextWindowFromModelHolder(event) ?? contextWindowTokensFromEnv(env);
        applyAutoMaxStateBytes(schema, declaredMaxStateBytes, contextWindowTokens, log);
    });
}
export default installPiState;
//# sourceMappingURL=index.js.map