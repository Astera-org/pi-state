// Delivery of Σ and the step (paper.ts): on every model call, projects [Σ, the newest user
// turn, N trailing tool cycles] as the context; on every assistant message, applies its state
// patch before its one action runs.
//
// No environment reads: callers supply StateWindowOptions.

export type { PairedCycle, PairingRefusal, PairingShape } from "./pairing.js";
export { pairCycles } from "./pairing.js";
export type { PaperDeps, PaperStore } from "./paper.js";
export { installPaperMode, OBSERVATION_PREAMBLE, PAPER_CONTRACT, PATCH_REJECTED, paperMessages } from "./paper.js";
export type { BoundaryAPI, BoundaryPlan } from "./stateboundary.js";
export { boundaryMessages, segmentCycles, sigmaMessage, stateBoundaryNotInstalled } from "./stateboundary.js";
export type {
	StateWindowCondition,
	StateWindowConfig,
	StateWindowOff,
	StateWindowOptions,
} from "./statewindow.js";
export {
	DEFAULT_TOOL_CYCLES,
	MAX_TOOL_CYCLES,
	parseToolCycles,
	rawJsonMember,
	STATE_WINDOW_PREAMBLE,
	stateWindowSetting,
} from "./statewindow.js";
