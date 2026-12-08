// Delivery of Σ. Boundary mode: at the end of a turn that accepted a commit, replaces pi's
// transcript with [Σ, the newest user turn, N trailing tool cycles]. Paper mode (paper.ts):
// projects that shape onto every model call.
//
// No environment reads: callers supply StateWindowOptions.

export type { PairedCycle, PairingRefusal, PairingShape } from "./pairing.js";
export { pairCycles } from "./pairing.js";
export type { PaperConfig, PaperDeps, PaperOptions, RequireCommit, StateMode } from "./paper.js";
export {
	installPaperMode,
	PAPER_COMMIT_HELD_REASON,
	PAPER_COMMIT_LICENSE_REASON,
	PAPER_COMMIT_REMINDER,
	PAPER_COMMIT_REQUIRED_REASON,
	PAPER_COMMIT_STALE_REASON,
	PAPER_CONTRACT,
	paperMessages,
	paperSetting,
	stateModeSetting,
} from "./paper.js";
export type {
	BoundaryAPI,
	BoundaryDeps,
	BoundaryPlan,
	StateWindowConfig,
	StateWindowOff,
	StateWindowOptions,
} from "./stateboundary.js";
export {
	boundaryMessages,
	heldMessages,
	installStateBoundary,
	STATE_BOUNDARY_SOURCE,
	segmentCycles,
	sigmaMessage,
	stateBoundaryNotInstalled,
	writeBoundary,
} from "./stateboundary.js";
export type {
	CachedStateCommit,
	Sigma,
	StateWindowCondition,
	StateWindowEntryData,
	StateWindowFailure,
	StateWindowTally,
} from "./statewindow.js";
export {
	DEFAULT_TOOL_CYCLES,
	installStateCommitCache,
	isStateCommitToolName,
	MAX_TOOL_CYCLES,
	newStateCommitCache,
	observeStateCommitResult,
	parseToolCycles,
	rawJsonMember,
	recordStateWindowIntoTranscript,
	resetStateCommitCache,
	resolveStateWindow,
	STATE_COMMIT_DOC_KEY,
	STATE_COMMIT_TOOL_NAMES,
	STATE_COMMIT_VERSION_KEY,
	STATE_WINDOW_ENTRY_TYPE,
	seedStateCommitCache,
	seedStateCommitCacheFromEntries,
	sigmaFromResult,
	stateCommitCache,
	stateWindowPreamble,
	stateWindowSetting,
	toolResultText,
} from "./statewindow.js";
