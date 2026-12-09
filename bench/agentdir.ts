// A per-run pi agent directory: `models.json` from the source agent directory with the
// model's context window optionally capped, and the source's `auth.json` linked. Settings,
// sessions and pi-state's files start empty, so runs share nothing.

import { existsSync } from "node:fs";
import { mkdir, readFile, symlink, writeFile } from "node:fs/promises";
import { join } from "node:path";

export interface AgentDirOptions {
	/** The agent directory holding the credentials and `models.json` (normally `~/.pi/agent`). */
	source: string;
	/** `provider/id` of the model whose context window `contextWindow` caps. */
	model: string;
	contextWindow?: number;
	/** Used instead of the source's `models.json`. */
	models?: object;
}

/** `models` with `model`'s context window set to `contextWindow`: in its entry under
 * `providers.<provider>.models` when `models.json` defines it, else as a `modelOverrides` entry. */
export function capContextWindow(models: Record<string, any>, model: string, contextWindow: number): object {
	const slash = model.indexOf("/");
	if (slash < 1) throw new Error(`model ${JSON.stringify(model)} is not provider/id`);
	const [provider, id] = [model.slice(0, slash), model.slice(slash + 1)];
	const out = structuredClone(models);
	out.providers ??= {};
	out.providers[provider] ??= {};
	const entry = out.providers[provider];
	const defined = (entry.models as Array<Record<string, unknown>> | undefined)?.find((m) => m.id === id);
	if (defined !== undefined) defined.contextWindow = contextWindow;
	else {
		entry.modelOverrides ??= {};
		entry.modelOverrides[id] = { ...entry.modelOverrides[id], contextWindow };
	}
	return out;
}

export async function makeAgentDir(dir: string, opts: AgentDirOptions): Promise<void> {
	await mkdir(dir, { recursive: true });
	const sourceModels = join(opts.source, "models.json");
	let models: Record<string, any> =
		opts.models ?? (existsSync(sourceModels) ? JSON.parse(await readFile(sourceModels, "utf8")) : {});
	if (opts.contextWindow !== undefined) models = capContextWindow(models, opts.model, opts.contextWindow);
	await writeFile(join(dir, "models.json"), `${JSON.stringify(models, null, "\t")}\n`);
	const auth = join(opts.source, "auth.json");
	if (opts.models === undefined && existsSync(auth)) await symlink(auth, join(dir, "auth.json"));
}
