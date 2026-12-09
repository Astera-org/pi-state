// The Warehouse task's pi setup: the system prompt, pi-state's schema, and the mock policy.

import { STATE_HEADING } from "../../dist/index.js";
import { type ChatMessage, messageText, type Policy, patchText, usesState } from "../mock.ts";
import { TASK_SPEC } from "./env.ts";

/** The reference's system prompt without its output-format contract: pi declares the tool,
 * and pi-state appends its own contract. */
export const WAREHOUSE_SYSTEM_PROMPT = `## Task\n${TASK_SPEC}`;

/** pi-state's schema for Σ. */
export function warehouseSchema(nShelves: number): object {
	return {
		keys: {
			occupied_shelves: { type: "list", maxItems: nShelves, desc: "numbers of the shelves occupied now" },
			occupied_count: { type: "number", desc: "how many shelves are occupied now" },
			shipped_total: { type: "number", desc: "items shipped since the start" },
			last_event: { type: "number", desc: "number of the last event counted" },
		},
	};
}

const EVENT = /Event #(\d+): (?:(STORE|SHIP) shelf_(\d+)|WAIT)/g;
const SIGMA = new RegExp(`${STATE_HEADING.replace(/[()]/g, "\\$&")}\\n\`\`\`json\\n(.*)\\n\`\`\``);

/** Mock policy that reports the correct totals from what the request shows: Σ, when the
 * request carries it, then every event numbered after Σ's `last_event`. */
export const warehousePolicy: Policy = (messages: ChatMessage[]) => {
	const texts = messages.filter((m) => m.role !== "system" && m.role !== "developer").map(messageText);
	const sigma = texts
		.map((text) => SIGMA.exec(text)?.[1])
		.filter((s) => s !== undefined)
		.at(-1);
	const state = sigma === undefined ? {} : JSON.parse(sigma);
	const occupied = new Set<number>(state.occupied_shelves ?? []);
	let shipped: number = state.shipped_total ?? 0;
	let last: number = state.last_event ?? 0;
	const events = new Map<number, RegExpExecArray>();
	for (const text of texts) for (const match of text.matchAll(EVENT)) events.set(Number(match[1]), match);
	for (const [n, [, , kind, shelf]] of [...events].sort(([a], [b]) => a - b)) {
		if (n <= last) continue;
		if (kind === "STORE") occupied.add(Number(shelf));
		if (kind === "SHIP") {
			occupied.delete(Number(shelf));
			shipped++;
		}
		last = n;
	}
	const totals = { occupied_count: occupied.size, shipped_total: shipped };
	const patch = { occupied_shelves: [...occupied].sort((a, b) => a - b), ...totals, last_event: last };
	return { text: usesState(messages) ? patchText(patch) : "", toolCalls: [{ name: "report", arguments: totals }] };
};
