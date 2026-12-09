// Delivery of Σ (paper.ts): on every model call, projects [Σ, the newest user turn, N
// trailing tool cycles] as the context.
//
// No environment reads: callers supply PaperOptions.

export type { PairedCycle, PairingRefusal, PairingShape } from "./pairing.js";
export { pairCycles } from "./pairing.js";
export type { PaperConfig, PaperDeps, PaperOptions, RequireCommit } from "./paper.js";
export {
	installPaperMode,
	PAPER_COMMIT_REQUIRED_REASON,
	PAPER_CONTRACT,
	paperMessages,
	paperSetting,
} from "./paper.js";
export type { BoundaryAPI, BoundaryPlan } from "./stateboundary.js";
export { boundaryMessages, segmentCycles, sigmaMessage, stateBoundaryNotInstalled } from "./stateboundary.js";
export type {
	CachedStateCommit,
	Sigma,
	StateWindowCondition,
	StateWindowConfig,
	StateWindowOff,
	StateWindowOptions,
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
	resetStateCommitCache,
	STATE_COMMIT_DOC_KEY,
	STATE_COMMIT_TOOL_NAMES,
	STATE_COMMIT_VERSION_KEY,
	seedStateCommitCache,
	seedStateCommitCacheFromEntries,
	sigmaFromResult,
	stateCommitCache,
	stateWindowPreamble,
	stateWindowSetting,
	toolResultText,
} from "./statewindow.js";
