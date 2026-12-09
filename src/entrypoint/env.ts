// Maps this package's environment variables onto `StateWindowOptions`
// (src/stateboundary/statewindow.ts), the object that module's fail-closed parsing runs on.

import type { StateWindowOptions } from "../stateboundary/index.js";

/**
 * State-loop kill switch. Unset, empty, or affirmative (1/true/yes/on) allows the mode.
 * Negative (0/false/no/off) disables it. Unrecognized values refuse installation.
 */
export const ENV_STATE_LOOP = "PI_STATE_LOOP";

/** The active model's context window, in tokens, for auto sizing a schema with no
 * `maxStateBytes` (see `../agentstate/schema.ts`). Used when `pi` has not reported a
 * model; a model reported at `session_start`/`model_select` takes precedence (see
 * `autocap.ts`). Unset or not a positive number means no value. */
export const ENV_STATE_CONTEXT_WINDOW_TOKENS = "PI_STATE_CONTEXT_WINDOW_TOKENS";

export function paperOptionsFromEnv(env: NodeJS.ProcessEnv = process.env): StateWindowOptions {
	return { killSwitch: env[ENV_STATE_LOOP] };
}
