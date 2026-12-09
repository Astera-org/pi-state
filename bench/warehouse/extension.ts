// The Warehouse environment as the `report` tool: the first `report` call of each assistant
// message is one step. It appends `{"report": <arguments>}` to `$PI_BENCH_LOG` and returns the
// next event, or ends the run after the last one. Any other `report` call of that message advances
// nothing, is logged as `{"uncounted": <arguments>}`, and returns NOT_COUNTED as an error, so no
// event is reported before the model has seen it. `$PI_BENCH_WAREHOUSE` is
// `{"nShelves", "horizon", "seed"}`.

import { appendFileSync } from "node:fs";
import { EPISODE_COMPLETE, episode, REPORT_DESCRIPTION, type Report, render } from "./env.ts";

export const NOT_COUNTED =
	"Not counted: only the first report call of a reply is counted. Report the totals again after the next event.";

interface WarehouseAPI {
	registerTool(tool: object): void;
	on(event: "message_end", handler: (event: { message: { role?: string; content?: unknown } }) => undefined): void;
}

export default function warehouse(pi: WarehouseAPI): void {
	const { PI_BENCH_LOG: log, PI_BENCH_WAREHOUSE: config } = process.env;
	if (log === undefined || config === undefined) throw new Error("PI_BENCH_LOG or PI_BENCH_WAREHOUSE is not set");
	const { nShelves, horizon, seed } = JSON.parse(config);
	const { events } = episode(nShelves, horizon, seed);
	let reported = 0;
	/** The id of the latest assistant message's first `report` call, until it runs. */
	let counted: string | undefined;
	pi.on("message_end", ({ message }) => {
		if (message.role !== "assistant" || !Array.isArray(message.content)) return undefined;
		counted = message.content.find((block) => block?.type === "toolCall" && block.name === "report")?.id;
		return undefined;
	});
	pi.registerTool({
		name: "report",
		label: "report",
		description: REPORT_DESCRIPTION,
		parameters: {
			type: "object",
			properties: { occupied_count: { type: "integer" }, shipped_total: { type: "integer" } },
			required: ["occupied_count", "shipped_total"],
		},
		async execute(toolCallId: string, params: Report) {
			if (toolCallId !== counted) {
				appendFileSync(log, `${JSON.stringify({ uncounted: params })}\n`);
				const text = reported >= horizon ? EPISODE_COMPLETE : NOT_COUNTED;
				return {
					content: [{ type: "text", text }],
					details: undefined,
					isError: true,
					terminate: reported >= horizon,
				};
			}
			counted = undefined;
			appendFileSync(log, `${JSON.stringify({ report: params })}\n`);
			reported++;
			const done = reported >= horizon;
			const text = done ? EPISODE_COMPLETE : render(reported + 1, events[reported]!);
			return { content: [{ type: "text", text }], details: undefined, terminate: done };
		},
	});
}
