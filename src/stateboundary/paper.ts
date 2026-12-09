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
	"Each message is a state_commit followed by one action (state_get is exempt). A state_commit " +
	"licenses only the one action after it, so put each action in its own message, after its state_commit.";

export const PAPER_COMMIT_REQUIRED_REASON =
	"this action was refused: every action needs a state_commit in the same message. " +
	"Send state_commit with the version shown in Σ first, then this action.";

/** A state_commit pi refused holds the action until one succeeds. */
export const PAPER_COMMIT_HELD_REASON =
	"this action did not run: the last state_commit was refused. " +
	"Send state_commit at the version state_get reports first, then this action.";

/**
 * The message's own state_commit names a version older than the newest commit proven here. The
 * store's version only moves forward, so that commit cannot land. A commit naming a version at or
 * above Σ is admitted: an independent write can have moved the store there, and only the store
 * knows.
 */
export const PAPER_COMMIT_STALE_REASON =
	"this action did not run: its state_commit names a version older than Σ. " +
	"Send state_commit at the version state_get reports first, then this action.";

/** A message's state_commit licenses one action; the actions after it are refused with this. */
export const PAPER_COMMIT_LICENSE_REASON =
	"this action was refused: a state_commit licenses one action. Send it in its own message, after a state_commit.";

/** Restated after the projected window, where a long tail of tool output buries the system prompt. */
export const PAPER_COMMIT_REMINDER =
	"Each message: state_commit first, then one action (state_get excepted); anything else is discarded.";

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
	/** `ToolResultMessage.toolName` — the tool the result answers for. */
	toolName?: unknown;
	/** Set on the reminder the projection appends. */
	timestamp?: unknown;
}

const EMPTY_SIGMA: Sigma = { toolCallId: "", text: "", version: 0, versionText: "0", doc: "{}" };

const NO_REFUSALS: ReadonlySet<string> = new Set();

/**
 * True when a complete cycle produced no output of the agent's own: every action in it was
 * refused, or it carried no action at all. `state_commit` and `state_get` results are not the
 * agent's work, and a cycle of them hides the output of the last action that was.
 */
function noOwnOutput(
	messages: readonly PiMessage[],
	cycle: { start: number; end: number },
	refused: ReadonlySet<string>,
): boolean {
	for (let i = cycle.start; i <= cycle.end; i++) {
		const message = messages[i]!;
		if (message.role !== "toolResult") continue;
		if (isStateCommitToolName(message.toolName) || isStateGetToolName(message.toolName)) continue;
		if (typeof message.toolCallId !== "string" || !refused.has(message.toolCallId)) return false;
	}
	return true;
}

/**
 * The held messages and the depth that produce the trailing window: the last `cycles` cycles that
 * produced real output, plus the cycles after them, of which at most REFUSED_CYCLES_KEPT produced
 * none. Neither evicts the last real output nor grows the window. Cycles before the newest user
 * turn are left alone. `messages` comes back unchanged when N is 0 or the tail cannot be paired,
 * which leaves `boundaryMessages` to report that.
 */
function windowOf(
	messages: readonly PiMessage[],
	cycles: number,
	refused: ReadonlySet<string>,
): { held: readonly PiMessage[]; depth: number } {
	if (cycles === 0) return { held: messages, depth: cycles };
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
	const real = tail.filter((c) => !noOwnOutput(messages, c, refused));
	// Nothing real to protect: the cap still stands, so only the newest few cycles are kept.
	if (real.length === 0) return { held: messages, depth: Math.min(cycles, REFUSED_CYCLES_KEPT) };

	const keptReal = real.slice(Math.max(0, real.length - cycles));
	const keep = new Set(keptReal);
	const oldest = keptReal[0]!.start;
	const after = tail.filter((c) => c.start >= oldest && noOwnOutput(messages, c, refused));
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

interface Calls {
	/** Tool call ids in message order, as pi numbered them. */
	order: string[];
	/** The state_commit call ids, in message order. */
	commits: string[];
	/** The version the first state_commit names, or null when it names none this module can read. */
	firstVersion: number | null;
}

const NO_CALLS: Calls = { order: [], commits: [], firstVersion: null };

function callsOf(content: readonly unknown[]): Calls {
	const calls: Calls = { order: [], commits: [], firstVersion: null };
	for (const block of content) {
		if (block === null || typeof block !== "object") continue;
		const b = block as { type?: unknown; name?: unknown; id?: unknown; arguments?: unknown };
		if (b.type !== "toolCall" || typeof b.id !== "string" || b.id === "") continue;
		calls.order.push(b.id);
		if (!isStateCommitToolName(b.name)) continue;
		calls.commits.push(b.id);
		if (calls.commits.length > 1) continue;
		const args = b.arguments;
		const version =
			args !== null && typeof args === "object" && !Array.isArray(args)
				? (args as { version?: unknown }).version
				: undefined;
		calls.firstVersion = typeof version === "number" && Number.isFinite(version) ? version : null;
	}
	return calls;
}

export interface PaperDeps extends Pick<BoundaryDeps, "sigma" | "now" | "log"> {}

/**
 * Registers the paper-mode handlers: the contract on `before_agent_start`, the projection on
 * `context`, and, unless `requireCommit` is `off`, the commit requirement on `tool_call`, driven by
 * the tool calls of each finalized assistant message (`message_end`) and by what pi reports for
 * each `state_commit` (`tool_result`, `tool_execution_end`).
 *
 * The gate holds an action when Σ is not proven current: a commit that ended without landing, or
 * a message whose last commit never ended, holds every later action until a commit lands. It never
 * holds a commit that may land. The entrypoint registers `state_commit` as sequential while this
 * gate is installed, so pi runs a message carrying one a call at a time, in order: an action after
 * a commit is preflighted once that commit has ended, and is gated on how it ended. An action
 * placed before its message's first commit is admitted on the license unless an earlier hold
 * applies or that commit names a version older than Σ, which the store, whose version only moves
 * forward, refuses. A call another tool issued (codemode) takes its parent's admission.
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
	// Whether Σ is unproven: set by a commit that ended without landing or never reported, cleared by
	// a commit pi reports landed. Holds actions until then.
	let commitFailed = false;
	// The latest tool-call message's calls, whether its last state_commit ended landed, and the
	// state_commit calls whose tool_result reported a failure, nested ones included.
	let calls = NO_CALLS;
	let lastLanded = false;
	const reportedFailed = new Set<string>();
	// Whether an action of the latest message already took the license its own commit grants.
	let siblingAllowed = false;
	// A proven commit success no admitted action has spent yet.
	let commitUnspent = false;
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
	// A success counts only for a call of the latest message or one issued under it (pi numbers a
	// nested call `<caller id>/<n>`), so a late report from an earlier message's nested call does not
	// lift a hold a later commit raised.
	pi.on("tool_result", (event) => {
		const e = event as { toolName?: unknown; toolCallId?: unknown; isError?: unknown };
		if (!isStateCommitToolName(e.toolName)) return undefined;
		const failed = e.isError !== false;
		const id = e.toolCallId;
		const current = typeof id === "string" && calls.order.some((c) => id === c || id.startsWith(`${c}/`));
		if (!failed && !current) return undefined;
		commitFailed = failed;
		if (failed && typeof e.toolCallId === "string") reportedFailed.add(e.toolCallId);
		commitUnspent = !failed && !siblingAllowed;
		return undefined;
	});

	// pi ends every call with its final outcome, including one it rejects before execution or another
	// extension blocks, which gets no tool_result, and one a later tool_result handler turned into an
	// error: such a commit holds, nested or not. A failure its tool_result reported is not counted
	// again: a nested commit releases pi's queue before it ends, so a later commit's report may
	// already have superseded it.
	pi.on("tool_execution_end", (event) => {
		const e = event as { toolName?: unknown; toolCallId?: unknown; isError?: unknown };
		if (!isStateCommitToolName(e.toolName) || typeof e.toolCallId !== "string") return undefined;
		if (e.isError !== false && !reportedFailed.has(e.toolCallId)) commitFailed = true;
		if (e.toolCallId === calls.commits.at(-1)) lastLanded = e.isError === false;
		return undefined;
	});

	pi.on("message_end", (event) => {
		const message = (event as { message: PiMessage }).message;
		const names = toolCallNames(message);
		if (names === null || names.every(isStateGetToolName)) return undefined;
		// The previous message's last commit did not land: hold until one does.
		if (calls.commits.length > 0 && !lastLanded) commitFailed = true;
		calls = callsOf(message.content as unknown[]);
		lastLanded = false;
		reportedFailed.clear();
		latestHasCommit = names.some(isStateCommitToolName);
		siblingAllowed = false;
		if (latestHasCommit) commitUnspent = false;
		commitless = latestHasCommit ? 0 : commitless + 1;
		return undefined;
	});

	pi.on("tool_call", (event) => {
		const e = event as { toolName?: unknown; toolCallId?: unknown; parentToolCallId?: unknown };
		if (isStateCommitToolName(e.toolName) || isStateGetToolName(e.toolName)) return undefined;
		if (typeof e.parentToolCallId === "string" && e.parentToolCallId !== "") return undefined;
		const block = (reason: string): { block: true; reason: string } => {
			if (typeof e.toolCallId === "string" && e.toolCallId !== "") refused.add(e.toolCallId);
			return { block: true, reason };
		};
		// `1` is `every`: one action per proven commit.
		const strict = requireCommit === "every" || requireCommit === 1;
		// The holds run before the K tolerance: K relaxes how often a commit is due, never what a
		// commit that cannot land, or one that was refused, means for the action behind it. An action
		// placed before its message's first commit goes on that commit's version; a commit placed
		// before the action has ended by now, and the hold covers it.
		const at = typeof e.toolCallId === "string" ? calls.order.indexOf(e.toolCallId) : -1;
		const first = calls.commits[0];
		const named = first !== undefined && calls.order.indexOf(first) > at ? calls.firstVersion : null;
		const current = named === null ? null : knownVersion();
		if (named !== null && current !== null && named < current) return block(PAPER_COMMIT_STALE_REASON);
		if (commitFailed) return block(PAPER_COMMIT_HELD_REASON);
		// The message's own commit licenses one of its actions, whichever preflight reaches it first.
		// Sequential execution can land that commit before the license runs, so the report's license
		// goes with it.
		if (latestHasCommit && !siblingAllowed) {
			siblingAllowed = true;
			commitUnspent = false;
			return undefined;
		}
		// The message carried a commit whose one action is already admitted. This runs before the
		// tolerance: K decides how often a commit is due, never how many actions one commit covers.
		if (latestHasCommit) return block(PAPER_COMMIT_LICENSE_REASON);
		// K tolerates commit-less messages. The tolerance spends the license too, so a commit never
		// licenses two actions.
		if (!strict && commitless < requireCommit) {
			commitUnspent = false;
			return undefined;
		}
		// A commit that landed alone licenses the action that follows it.
		if (!commitUnspent) return block(PAPER_COMMIT_REQUIRED_REASON);
		commitUnspent = false;
		return undefined;
	});
}
