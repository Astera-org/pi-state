/**
 * Paper mode: the prompt is rebuilt on every model call as [Σ, newest user turn, last N
 * complete tool cycles, the commit reminder], and every action must arrive with a `state_commit`;
 * `state_get` is exempt. Nothing here calls `replaceTranscript`; pi's transcript is left as is
 * and only the per-call context is projected.
 *
 * Paper terms: P is the system prompt (PAPER_CONTRACT appended), Σ_t is the Σ message,
 * O_t is the trailing cycles.
 */

import { type BoundaryAPI, type BoundaryDeps, boundaryMessages, segmentCycles } from "./stateboundary.js";
import {
	DEFAULT_TOOL_CYCLES,
	isStateCommitToolName,
	isStateGetToolName,
	quoted,
	type Sigma,
	type StateWindowOff,
	sigmaFromResult,
	stateCommitCache,
	stateWindowSetting,
} from "./statewindow.js";

export type StateMode = "boundary" | "paper";

/** `every`: each commit-less message blocks. `off`: never. A number K: blocks once K consecutive messages had no commit. */
export type RequireCommit = "every" | "off" | number;

export interface PaperConfig {
	cycles: number;
	requireCommit: RequireCommit;
}

/** Raw spellings, as read from the environment. */
export interface PaperOptions {
	killSwitch?: string;
	cycles?: string;
	requireCommit?: string;
}

export const PAPER_CONTRACT =
	"You are an execution agent working from a persisted state. You do NOT see earlier turns: " +
	"each model call shows only your durable state Σ (the first message), the user's request, and the latest tool results. " +
	"Everything else has been discarded.\n\n" +
	"Persist everything you will need later (plans, findings, progress, file paths, decisions) with state_commit; nothing else survives. " +
	"state_commit merges a patch onto Σ; a null value deletes a key. Pass the version shown in Σ.\n\n" +
	"Call state_commit in the same message as each action (every other tool call except state_get).";

export const PAPER_COMMIT_REQUIRED_REASON =
	"this action was refused: every action needs a state_commit in the same message. " +
	"Call state_commit with the version shown in Σ, then repeat this action.";

/** A state_commit pi refused, or one naming a version Σ has passed, holds the action with this. */
export const PAPER_COMMIT_HELD_REASON =
	"this action did not run: no state_commit success is confirmed. " +
	"Commit at the version state_get reports, then repeat this action.";

/** Restated after the projected window, where a long tail of tool output buries the system prompt. */
export const PAPER_COMMIT_REMINDER =
	"Call state_commit in the same message as every action (state_get excepted); anything else is discarded.";

/** Refused cycles the projection keeps after the newest cycle that produced real output. */
const REFUSED_CYCLES_KEPT = DEFAULT_TOOL_CYCLES;

const POSITIVE_INTEGER = /^[1-9][0-9]*$/;

/** `paper` for unset, empty or `paper`, `boundary` for `boundary`, otherwise the refusal. */
export function stateModeSetting(raw: string | undefined): StateMode | StateWindowOff {
	if (raw === undefined || raw === "" || raw === "paper") return "paper";
	if (raw === "boundary") return "boundary";
	return {
		condition: "state-mode",
		fault: true,
		reason: `mode=${quoted(raw)} is not one of boundary/paper`,
	};
}

function parseRequireCommit(raw: string | undefined): RequireCommit | null {
	if (raw === undefined || raw === "") return "every";
	if (raw === "every" || raw === "off") return raw;
	if (!POSITIVE_INTEGER.test(raw)) return null;
	const k = Number(raw);
	return Number.isSafeInteger(k) ? k : null;
}

/** Paper configuration, or the condition that refused it. The kill switch and cycle parsing are the boundary mode's. */
export function paperSetting(options: PaperOptions): PaperConfig | StateWindowOff {
	const window = stateWindowSetting({ enabled: true, killSwitch: options.killSwitch, cycles: options.cycles });
	if ("condition" in window) return window;
	const requireCommit = parseRequireCommit(options.requireCommit);
	if (requireCommit === null) {
		return {
			condition: "require-commit",
			fault: true,
			reason: `requireCommit=${quoted(options.requireCommit)} is not one of every/off or a positive integer`,
		};
	}
	return { cycles: window.cycles, requireCommit };
}

/** Message shape read here; messages pass through by reference. */
interface PiMessage {
	role?: unknown;
	content?: unknown;
	/** `ToolResultMessage.toolCallId` — the call this result answers. */
	toolCallId?: unknown;
	/** Set on the reminder the projection appends. */
	timestamp?: unknown;
}

const EMPTY_SIGMA: Sigma = { toolCallId: "", text: "", version: 0, versionText: "0", doc: "{}" };

const NO_REFUSALS: ReadonlySet<string> = new Set();

/** True when every tool result of a complete cycle answers a call named in `refused`. */
function refusedCycle(
	messages: readonly PiMessage[],
	cycle: { start: number; end: number },
	refused: ReadonlySet<string>,
): boolean {
	for (let i = cycle.start; i <= cycle.end; i++) {
		const message = messages[i]!;
		if (message.role !== "toolResult") continue;
		if (typeof message.toolCallId !== "string" || !refused.has(message.toolCallId)) return false;
	}
	return true;
}

/**
 * The held messages and the depth that produce the trailing window: the last `cycles` cycles that
 * produced real output, plus the cycles after them, of which at most REFUSED_CYCLES_KEPT are
 * refused. A refusal neither evicts the last real output nor grows the window. Cycles before the
 * newest user turn are left alone. `messages` comes back unchanged when nothing was refused, when
 * N is 0, or when the tail cannot be paired, which leaves `boundaryMessages` to report that.
 */
function windowOf(
	messages: readonly PiMessage[],
	cycles: number,
	refused: ReadonlySet<string>,
): { held: readonly PiMessage[]; depth: number } {
	if (cycles === 0 || refused.size === 0) return { held: messages, depth: cycles };
	const segmented = segmentCycles(messages);
	if ("reason" in segmented) return { held: messages, depth: cycles };
	let tailStart = messages.length;
	for (let i = messages.length - 1; i >= 0; i--) {
		if (messages[i]!.role === "user") {
			tailStart = i + 1;
			break;
		}
	}
	const tail = segmented.cycles.filter((c) => c.start >= tailStart);
	const real = tail.filter((c) => !refusedCycle(messages, c, refused));
	// Nothing real to protect: the last N cycles stand.
	if (real.length === 0) return { held: messages, depth: cycles };

	const keptReal = real.slice(Math.max(0, real.length - cycles));
	const keep = new Set(keptReal);
	const oldest = keptReal[0]!.start;
	const after = tail.filter((c) => c.start >= oldest && refusedCycle(messages, c, refused));
	for (const cycle of after.slice(Math.max(0, after.length - REFUSED_CYCLES_KEPT))) keep.add(cycle);

	const cut = new Set<number>();
	for (const cycle of tail) {
		if (keep.has(cycle)) continue;
		for (let i = cycle.start; i <= cycle.end; i++) cut.add(i);
	}
	return { held: messages.filter((_, i) => !cut.has(i)), depth: keep.size };
}

/**
 * [Σ, newest user turn, last N complete cycles, the commit reminder]. Σ is `{}` at version 0
 * before any commit. `refused` names the tool calls pi refused; see `windowOf`. When the
 * trailing window is dropped (N=0, or it cannot be paired), the newest user turn still follows Σ.
 */
export function paperMessages(
	sigma: Sigma | null,
	cycles: number,
	messages: readonly PiMessage[],
	timestamp: number,
	refused: ReadonlySet<string> = NO_REFUSALS,
): { messages: PiMessage[]; narrowed?: string } {
	const window = windowOf(messages, cycles, refused);
	const plan = boundaryMessages(sigma ?? EMPTY_SIGMA, window.depth, window.held, timestamp);
	const narrowed = plan.narrowed === undefined ? {} : { narrowed: plan.narrowed };
	const reminder: PiMessage = { role: "user", content: PAPER_COMMIT_REMINDER, timestamp };
	if (plan.messages.length > 1) return { messages: [...plan.messages, reminder], ...narrowed };
	const newestUser = messages.filter((m) => m.role === "user").at(-1);
	const kept = newestUser === undefined ? plan.messages : [...plan.messages, newestUser];
	return { messages: [...kept, reminder], ...narrowed };
}

function toolCallNames(message: PiMessage): string[] | null {
	if (message.role !== "assistant" || !Array.isArray(message.content)) return null;
	const names = message.content
		.filter(
			(b): b is { type: "toolCall"; name?: unknown } => b !== null && typeof b === "object" && b.type === "toolCall",
		)
		.map((b) => b.name as string);
	return names.length === 0 ? null : names;
}

/**
 * The version a message's state_commit names in its arguments, or null when it names none this
 * module can read. An unreadable version holds nothing back: the gate then goes on presence.
 */
function committedVersion(message: PiMessage): number | null {
	if (!Array.isArray(message.content)) return null;
	for (const block of message.content) {
		if (block === null || typeof block !== "object") continue;
		const b = block as { type?: unknown; name?: unknown; arguments?: unknown };
		if (b.type !== "toolCall" || !isStateCommitToolName(b.name)) continue;
		const args = b.arguments;
		if (args === null || typeof args !== "object" || Array.isArray(args)) return null;
		const version = (args as { version?: unknown }).version;
		return typeof version === "number" && Number.isFinite(version) ? version : null;
	}
	return null;
}

export interface PaperDeps extends Pick<BoundaryDeps, "sigma" | "now" | "log"> {}

/**
 * Registers the paper-mode handlers: the contract on `before_agent_start`, the projection on
 * `context`, and, unless `requireCommit` is `off`, the commit requirement on `tool_call`, driven by
 * the tool calls of each finalized assistant message (`message_end`) and by what pi reports for
 * each `state_commit` (`tool_result`).
 *
 * An action is gated on confirmed commit success rather than on the presence of a `state_commit`
 * call. pi preflights every call of a message before executing any of them, so the outcome of the
 * commit in the same message is unknowable at `tool_call` time; the gate holds back what it can:
 * the actions after a commit pi refused, and the sibling of a commit naming a version Σ has
 * passed.
 */
export function installPaperMode(pi: BoundaryAPI, config: PaperConfig, deps: PaperDeps = {}): void {
	const log = deps.log ?? ((message: string) => console.error(message));
	const sigmaOf = deps.sigma ?? (() => stateCommitCache().latest());
	const now = deps.now ?? Date.now;
	const { requireCommit } = config;
	const knownVersion = (): number | null => {
		const sigma = sigmaFromResult(sigmaOf());
		return sigma === null ? null : sigma.version;
	};

	// Consecutive tool-call messages without a state_commit, and whether the latest one had one.
	let commitless = 0;
	let latestHasCommit = true;
	// Whether the latest message carried nothing but state_commit calls.
	let commitOnly = false;
	// The version the latest message commits at, when it names one.
	let commitVersion: number | null = null;
	// Whether pi proved the newest state_commit. A refusal holds actions until a commit succeeds.
	let commitFailed = false;
	// A proven commit-alone success no action has spent yet.
	let commitProved = false;
	// Calls this handler refused, by id. Their cycles carry no output of the agent's own, so the
	// projection reads them as not counting toward N (see paperMessages).
	const refused = new Set<string>();

	pi.on("before_agent_start", (event) => {
		commitless = 0;
		latestHasCommit = true;
		refused.clear();
		return { systemPrompt: `${(event as { systemPrompt: string }).systemPrompt}\n\n${PAPER_CONTRACT}` };
	});

	pi.on("context", (event) => {
		const held = (event as { messages: PiMessage[] }).messages;
		const projected = paperMessages(sigmaFromResult(sigmaOf()), config.cycles, held, now(), refused);
		if (projected.narrowed !== undefined) log(`[pi-state] trailing cycles dropped: ${projected.narrowed}`);
		return { messages: projected.messages };
	});

	if (requireCommit === "off") return;

	// Success is pi's isError=false and nothing else: an unreported flag is a refusal, as elsewhere.
	pi.on("tool_result", (event) => {
		const e = event as { toolName?: unknown; isError?: unknown };
		if (!isStateCommitToolName(e.toolName)) return undefined;
		commitFailed = e.isError !== false;
		commitProved = !commitFailed && commitOnly;
		return undefined;
	});

	pi.on("message_end", (event) => {
		const message = (event as { message: PiMessage }).message;
		const names = toolCallNames(message);
		if (names === null || names.every(isStateGetToolName)) return undefined;
		latestHasCommit = names.some(isStateCommitToolName);
		commitOnly = names.every(isStateCommitToolName);
		commitVersion = latestHasCommit ? committedVersion(message) : null;
		commitless = latestHasCommit ? 0 : commitless + 1;
		return undefined;
	});

	pi.on("tool_call", (event) => {
		const e = event as { toolName?: unknown; toolCallId?: unknown };
		if (isStateCommitToolName(e.toolName) || isStateGetToolName(e.toolName)) return undefined;
		if (requireCommit !== "every" && commitless < requireCommit) return undefined;
		// A commit naming a version Σ has passed cannot land, and a commit pi refused leaves the state
		// unproven: until a commit succeeds, actions wait. A commit made alone proves one action, so
		// an action refused for want of a commit runs when it is repeated.
		const known = knownVersion();
		const stale = commitVersion !== null && known !== null && commitVersion < known;
		if (!commitFailed && !stale && (commitProved || latestHasCommit)) {
			commitProved = false;
			return undefined;
		}
		if (typeof e.toolCallId === "string" && e.toolCallId !== "") refused.add(e.toolCallId);
		return {
			block: true,
			reason: commitFailed || latestHasCommit ? PAPER_COMMIT_HELD_REASON : PAPER_COMMIT_REQUIRED_REASON,
		};
	});
}
