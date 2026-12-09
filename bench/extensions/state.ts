// pi-state as built in dist/, with the schema at `$PI_BENCH_STATE_SCHEMA` when set, else its
// lookup chain (the per-run agent directory holds no schema file, so the built-in default).

import { installPiState, type PiExtensionAPI } from "../../dist/entrypoint/index.js";

export default function state(pi: PiExtensionAPI): Promise<void> {
	return installPiState(pi, { schemaPath: process.env.PI_BENCH_STATE_SCHEMA || undefined });
}
