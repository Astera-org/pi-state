import type { StateWindowOptions } from "../stateboundary/index.js";
/**
 * State-loop kill switch. Unset, empty, or affirmative (1/true/yes/on) allows the mode.
 * Negative (0/false/no/off) disables it. Unrecognized values refuse installation.
 */
export declare const ENV_STATE_LOOP = "PI_STATE_LOOP";
/** The active model's context window, in tokens, for auto sizing a schema with no
 * `maxStateBytes` (see `../agentstate/schema.ts`). Used when `pi` has not reported a
 * model; a model reported at `session_start`/`model_select` takes precedence (see
 * `autocap.ts`). Unset or not a positive number means no value. */
export declare const ENV_STATE_CONTEXT_WINDOW_TOKENS = "PI_STATE_CONTEXT_WINDOW_TOKENS";
export declare function paperOptionsFromEnv(env?: NodeJS.ProcessEnv): StateWindowOptions;
//# sourceMappingURL=env.d.ts.map