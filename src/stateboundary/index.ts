// Delivery of Σ and the step (paper.ts): on every model call, projects (P, Σ_t, O_t) as the
// context; on every assistant message, applies its state patch before its one action runs.
//
// No environment reads: callers supply StateWindowOptions.

export type { BoundaryAPI, PaperDeps, PaperStore } from "./paper.js";
export {
	installPaperMode,
	OBSERVATION_HEADING,
	PAPER_CONTRACT,
	PATCH_REJECTED,
	paperMessages,
	STATE_HEADING,
} from "./paper.js";
export type { StateWindowOff, StateWindowOptions } from "./statewindow.js";
export { rawJsonMember, stateBoundaryNotInstalled, stateWindowOff } from "./statewindow.js";
