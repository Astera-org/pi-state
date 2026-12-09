// The Warehouse environment as the `report` tool: each call is one step. It appends
// `{"report": <arguments>}` to `$PI_BENCH_LOG` and returns the next event, or ends the run after
// the last one. `$PI_BENCH_WAREHOUSE` is `{"nShelves", "horizon", "seed"}`.

import { appendFileSync } from "node:fs";
import { EPISODE_COMPLETE, episode, REPORT_DESCRIPTION, type Report, render } from "./env.ts";

export default function warehouse(pi: { registerTool(tool: object): void }): void {
	const { PI_BENCH_LOG: log, PI_BENCH_WAREHOUSE: config } = process.env;
	if (log === undefined || config === undefined) throw new Error("PI_BENCH_LOG or PI_BENCH_WAREHOUSE is not set");
	const { nShelves, horizon, seed } = JSON.parse(config);
	const { events } = episode(nShelves, horizon, seed);
	let reported = 0;
	pi.registerTool({
		name: "report",
		label: "report",
		description: REPORT_DESCRIPTION,
		parameters: {
			type: "object",
			properties: { occupied_count: { type: "integer" }, shipped_total: { type: "integer" } },
			required: ["occupied_count", "shipped_total"],
		},
		async execute(_toolCallId: string, params: Report) {
			appendFileSync(log, `${JSON.stringify({ report: params })}\n`);
			reported++;
			const done = reported >= horizon;
			const text = done ? EPISODE_COMPLETE : render(reported + 1, events[reported]!);
			return { content: [{ type: "text", text }], details: undefined, terminate: done };
		},
	});
}
