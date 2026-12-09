# pi-state

State compression for [`pi`](https://github.com/earendil-works/pi). After a turn accepts
a `state_commit`, this extension replaces the transcript with durable JSON state
(Sigma, `Σ`), the newest user turn, and trailing tool cycles.

## Background

- Paper: [SKILL.state: Scalable Long-Horizon Agent Skills](https://arxiv.org/html/2608.26263)
- Reference implementation: [ASSERT-KTH/replication-structured-state-extraction](https://github.com/ASSERT-KTH/replication-structured-state-extraction)

Mapping to the paper:

- Σ is the paper's execution state.
- `state_commit` is the paper's state patch (dict merge; `null` deletes a key).
- Transcript replacement is the bounded prompt of the opt-in `boundary` mode.
- In `paper` mode (below, the default), P is the system prompt with the state contract appended, Σ_t is
  the Σ message, and O_t is the trailing tool cycles after the newest user message.

## Install

```bash
pi install git:github.com/Astera-org/pi-state
```

Use `pi install ./pi-state` for a local checkout, `pi install <source> -l` for a
project-local installation, or `pi -e git:github.com/Astera-org/pi-state` for one invocation.

## Run it standalone

The extension uses a schema, a state file under pi's agent directory, and two local tools:
`state_get` and `state_commit`.

`pi-state` requires the `pi.replaceTranscript` extension API. Install `pi`:

```bash
curl -fsSL https://pi.dev/install.sh | sh
# or
npm install -g --ignore-scripts @earendil-works/pi-coding-agent
```

The version number does not indicate whether a build has `replaceTranscript`:
`@earendil-works/pi-coding-agent@0.87.1` on npm does not include it. Check a `pi` install
with:

```bash
grep -rl replaceTranscript "$(dirname "$(readlink -f "$(which pi)")")"
```

If nothing matches, use a build with `replaceTranscript`; `pi-state` refuses to install
without it (see "Installation failures" below).

Run `pi` in a project. The extension uses the built-in schema unless a schema file
is found (see "Configure"). Call `state_get` to check registration: its result includes
declared keys, types, and the byte cap before the first commit:

```json
{"ok":true,"version":0,"doc":{},"exists":false,"note":"no state yet — commit with version 0 to create it","declaredKeys":["objective","step"],"declaredTypes":{"objective":"string","step":"number"},"maxStateBytes":4096}
```

Then have it call `state_commit` with `version: 0` and a patch, e.g.
`{"objective": "set up pi-state", "step": 1}` — a successful result returns the merged
document at `version: 1`.

To confirm the prompt is bounded, watch per-request token usage in `--mode json` (the
`usage` field on `message_update`/`message_end`): before any `state_commit`, input tokens
grow with the conversation; after one is accepted, later turns' usage no longer grows
with conversation length.

To smoke-test a local checkout of `pi-state` without installing it first, point `-e`
straight at the built entrypoint: `pi -e /path/to/pi-state/dist/entrypoint/index.js`.

## Configure

`pi-state` registers two tools, `state_get` and `state_commit`, over a schema declaring
the shape of Σ.

With no schema file, the built-in default declares `objective` (string), `plan` (list,
max 8), `findings` (list, max 16), `tested_hypotheses` (list, max 12), `active_files` (list, max 12), `working_dir` (string), `cmd_summary` (string)
and `open_questions` (list, max 8). It declares no `maxStateBytes`, so the cap is sized
automatically (see "Auto sizing" under `src/entrypoint` below).

To replace the default, pass `schemaPath` to `installPiState`, or create the file at
`<agent dir>/pi-state/<key>/schema.json`, where `<agent dir>` is `$PI_CODING_AGENT_DIR` if
set, else `~/.pi/agent`, and `<key>` is the first 24 hex digits of the SHA-256 of the
symlink-resolved working directory. Either way the file names every key the agent's state
may hold:

```json
{
  "keys": {
    "objective": { "type": "string", "desc": "what the agent is trying to accomplish" },
    "step": { "type": "number", "desc": "how many turns since the objective last changed" }
  },
  "maxStateBytes": 4096
}
```

The grammar is the one `agentstate.parseSchema` accepts (see `src/agentstate` below): a
closed key set, each key exactly one of five kinds, an optional per-key `desc` (at most
160 bytes; it is sent as the key's `description` in `state_commit`'s parameter schema on every request), and a byte cap on the
merged document. `maxStateBytes` is optional; when omitted the cap is sized automatically
(see "Auto sizing" under `src/entrypoint` below).

The schema is looked up in this order, and the source used is logged to stderr:

1. `PiStateOptions.schemaPath`, when set;
2. `<agent dir>/pi-state/<key>/schema.json`;
3. the built-in default.

Only a missing file moves on to the next source. A schema with no keys is valid but
refuses every non-empty patch. A schema file that exists but does not parse fails
installation with the parse error. An explicit `schemaPath` that does not exist also
fails installation:

```
[pi-state] no schema file at custom/schema.json — declare your agent's Σ shape there (the JSON grammar agentstate.parseSchema accepts: {"keys":{...},"maxStateBytes":N}) before pi-state can register state_commit
```

The agent calls `state_get`/`state_commit` to read and update Σ, and on every model
call `pi-state` builds the prompt as `[Σ, the newest user turn, the last few trailing
tool cycles]` (see `src/entrypoint` and `src/stateboundary` below). With
`PI_STATE_MODE=boundary`, it instead replaces `pi`'s transcript with that list after any
turn that commits at least one patch. No environment variables are required;
see **Environment variables** under `src/entrypoint` to tune or disable it.

## `src/agentstate`

The pure merge + validation core: given a stored Sigma document and a patch, it returns
the document that should replace it, or a refusal naming what was wrong.

This module performs no file, network, or process I/O. It exchanges plain strings and JS
values with its caller.

- `src/agentstate/json.ts` preserves exact number digits in `JsonNumber` values.
  JavaScript numbers round `9999999999999999` to `10000000000000000`.
- The byte cap (`maxStateBytes`) is measured on the **merged** document's canonical JSON,
  and a number counts toward it in its exponent-free decimal form (`1e10000` is 16 bytes
  of JSON and 10001 digits expanded); see `src/agentstate/number.ts`. `maxStateBytes` has
  no upper bound. A schema that declares none is sized automatically (see "Auto sizing"
  under `src/entrypoint` below), falling back to `DEFAULT_MAX_STATE_BYTES` (4096) when no
  context window is known.
- A schema's key set is closed and each key has exactly one of five kinds (`string`,
  `number`, `bool`, `object`, `list`); a `list` must declare `maxItems`, and an array
  may never appear inside an object value at any depth.
- `merge()` treats `null` as a deletion at any depth, merges objects deep, and replaces
  arrays wholesale (never appends) — see `src/agentstate/merge.ts`.

## `src/backend`

Σ storage as a JSON file at a caller-supplied path. `commitFileState` reads the current
document, merges a patch through `src/agentstate`'s `merge`, and writes the result back
with a version counter; `readFileState` returns the "before the first commit" shape
(`exists: false, version: 0, doc: {}`) for a missing or corrupt file.

Writes acquire a fixed temp path (`<path>.tmp`) with exclusive creation (`O_EXCL`),
then atomically rename it onto the state file. Readers see complete files. The temp
file serializes concurrent commits: each writer re-reads the version under the lock
and refuses a stale version.

A compare-and-set names the version it read; a mismatch is refused with:

```
commit named version 3 and the stored version is 4: this agent state commit was decided
against a version that has since changed — read the current state and retry
```

The first commit against a missing file must name version 0.

## `src/entrypoint`

The pi extension. `installPiState` (the module's default export, loaded via
`package.json`'s `"pi": {"extensions": [...]}` field):

- registers `state_get` and `state_commit` as **local** pi tools (`pi.registerTool`,
  under their bare names) backed by `src/backend`'s file backend;
- generates `state_commit`'s input JSON Schema from the loaded schema file
  (`src/entrypoint/patchschema.ts`): one property per declared key, each unioned with
  `null` (a null value is how a patch deletes a key), and `additionalProperties: false`
  for the closed key set;
- installs the mode selected by `PI_STATE_MODE` (`src/stateboundary`'s `installPaperMode`,
  or `installStateBoundary` for `boundary`), configured from the environment variables below.

**File layout.** Files under `<agent dir>/pi-state/`:

| File | Purpose | Override |
| --- | --- | --- |
| `<agent dir>/pi-state/<key>/schema.json` | the operator-authored state schema, in the exact JSON grammar `agentstate.parseSchema` accepts (`{"keys":{...},"maxStateBytes":N}`, `maxStateBytes` optional — see "Auto sizing" below). `<key>` is the first 24 hex digits of the SHA-256 of the symlink-resolved working directory, so each directory has its own file. Optional | `PiStateOptions.schemaPath` |
| `<agent dir>/pi-state/<key>/<session id>/state.json` | Σ itself, as `src/backend` reads and writes it, with the same `<key>` and the id of the current pi session, so concurrent or successive sessions never share Σ. A new state file is created here. Resolved at the first `state_get` / `state_commit` of each session | `PiStateOptions.statePath` |

Without a schema file, the built-in default applies (see "Configure"). Nothing is read or
written relative to the working directory.

**Environment variables.**

| Variable | Meaning | Default |
| --- | --- | --- |
| `PI_STATE_LOOP` | the state loop's on/off switch. Kill-switch semantics: unset or a recognized affirmative (`1`/`true`/`yes`/`on`) leaves it **on**; a recognized negative (`0`/`false`/`no`/`off`) turns it off; anything else is unrecognized and also refuses (fail closed) | **on** |
| `PI_STATE_WINDOW_CYCLES` | N, the number of trailing tool cycles kept alongside Σ (0–20) | `4` |
| `PI_CODING_AGENT_DIR` | pi's agent directory; the per-project schema and per-session state files above live in its `pi-state/` subdirectory | `~/.pi/agent` |
| `PI_STATE_MODE` | `paper` or `boundary` (see "Modes" below). Any other value refuses installation (logged; tools stay registered) | `paper` |
| `PI_STATE_REQUIRE_COMMIT` | `paper` mode only: `every`, `off`, or a positive integer K (see "Modes"). Any other value refuses installation | `every` |
| `PI_STATE_CONTEXT_WINDOW_TOKENS` | a manual stopgap for auto sizing (below): the active model's context window, in tokens, on a `pi` this entrypoint cannot otherwise learn it from | unset |

**Modes.** `PI_STATE_MODE` selects how Σ reaches the prompt.

- `boundary` (opt-in): after a turn that accepted a `state_commit`, replaces the
  transcript with `[Σ, newest user message, last N cycles]` via `replaceTranscript`.
- `paper` (default): on every model call, the `context` event returns `[Σ message, newest user
  message, last N complete tool cycles, the commit reminder]`, whether or not a commit happened
  this turn. No Σ yet shows `{}` at version 0. `N=0` keeps Σ and the user message only. A
  trailing window that cannot be paired falls back to Σ and the user message. A cycle whose
  action was refused does not count toward N, and at most four such cycles are kept — before the
  first real output too, so a tail of nothing but refusals stays at four — so a refusal neither
  evicts the last real output nor grows the window. A cycle whose action ran is real even
  beside a refused sibling; `state_commit` and `state_get` results are not actions, so a cycle of
  them is not real either, whether or not anything was refused.
  The system prompt gets a contract appended (`before_agent_start`): earlier turns are not shown,
  persist everything needed with
  `state_commit`, and send each action in its own message, after a `state_commit`.
  `replaceTranscript` is not used, so `pi` does not need it in this mode.

  `PI_STATE_REQUIRE_COMMIT` sets how the contract is enforced. pi's reports are the only proof of a
  commit: `isError` false on `tool_result` and `tool_execution_end` proves it. pi fires
  `tool_execution_end`, and no `tool_result`, for a call it rejects before execution or another
  extension blocks; a commit that never ends counts as refused. An action is admitted on one of
  these, or on the message carrying its own `state_commit`:

  - a `state_commit` that ended without landing holds every later action until one lands, and so
    does a message whose last commit never ended;
  - a `state_commit` naming a version older than Σ holds its own action: the store's version only
    moves forward, so that commit cannot land. The version is compared against Σ as it stood when
    the message ended. A commit naming a version at or above Σ is admitted — an independent write
    can have moved the store there, and only the store knows — and is held by the rule above if it
    is refused. A commit that landed before its action is preflighted is never stale;
  - a commit licenses one action: whichever action of its message is preflighted first, or — made
    alone — the action that follows, so an action blocked for want of a commit runs when it is
    repeated after a commit lands. This limit runs before K's tolerance, so K never lets one commit
    cover two actions; K only spends the license it tolerates an action with, and `1` is `every`.

  pi preflights a message's calls in order, and `state_commit` is registered with
  `executionMode: "sequential"` while this gate is installed, so pi runs a message carrying one a
  call at a time. A commit that ends without landing — pi rejected it, another extension blocked
  it, or pi refused it, nested or not — holds every action after it. An action placed after a
  commit that landed is not held by an earlier refusal, and that commit's version is not checked
  against Σ; the one-action limit still applies. **An action placed before its commit is not gated
  on that commit's outcome**, which is unknown when the action is preflighted: it is admitted on the
  license unless an earlier hold applies. An MCP-served `state_commit` is not registered here, so pi runs it in parallel
  unless another call in its message is sequential; an action after such a commit that reached
  execution is admitted on the license unless an earlier hold applies.

  A call another tool issued (codemode and others) takes its parent's admission and spends no
  license. `state_get` is never blocked, and a message containing only `state_get` calls does not
  count toward K.

  The reasons name the hold: `this action was refused: every action needs a state_commit in the
  same message. Send state_commit with the version shown in Σ first, then this action.`;
  `this action was refused: a state_commit licenses one action. Send it in its own message, after a
  state_commit.`, for an action behind the one its message's commit licensed; `this action did not
  run: the last state_commit was refused. Send state_commit at the version state_get reports first,
  then this action.`; or `this action did not run: its state_commit names a version older than Σ.
  Send state_commit at the version state_get reports first, then this action.` Which calls are
  blocked:

  - `every`: every call that holds;
  - `off`: never blocked;
  - K: the holds above still apply; K only decides how many consecutive commit-less messages are
    tolerated (the count includes the current message and resets on a message with a commit or a
    new prompt).

  Run it: `pi -e dist/entrypoint/index.js`. For boundary mode:
  `PI_STATE_MODE=boundary pi -e dist/entrypoint/index.js`.

**Auto sizing.** A schema that declares no `maxStateBytes` is sized as a percentage of
the model's context window: `autoMaxStateBytesPercent` (1-100, default 50) percent of the
context window, at 4 bytes per token: the cap is `contextWindowTokens × 4 × percent%` bytes.
`src/entrypoint` resolves the context window from
the first of these sources that answers:

1. **The active model reported by `pi`**: `ExtensionContext.model` on `session_start` and
   `ModelSelectEvent.model` on `model_select` (`contextWindow`). The cap is re-resolved
   whenever either fires, including on a mid-session model switch.
2. **`PI_STATE_CONTEXT_WINDOW_TOKENS`**, used at install time (before any session has a
   model) or when `pi` reports no model. A model reported by `pi` supersedes it.

An explicit `maxStateBytes` in the schema file always takes precedence over auto sizing.
If neither source resolves, the cap is `DEFAULT_MAX_STATE_BYTES` (4096).

**Installation failures.** In `boundary` mode, `installPiState` checks `replaceTranscript`
before schema lookup and throws if it is absent; `paper` mode does not check. Unreadable
or invalid schema files and a missing explicit `schemaPath` also throw. Missing default schema files use the lookup fallback.
A disabled or invalid kill switch, malformed cycle count, or invalid `PI_STATE_MODE` or
`PI_STATE_REQUIRE_COMMIT` logs to stderr and skips the mode's handlers.

**Known limitation: number precision.** `pi` coerces tool arguments before `execute`.
The patch arrives as parsed JS values; numbers are stored as `String(n)` and may have
already lost precision. Local tools have no hook for raw argument text.

## Development

```sh
npm install
npm run check   # biome + tsc
npm test        # vitest
npm run build   # emit dist/
```

`dist/` is committed: `main`/`types`/`exports`/`pi.extensions` point into it, and
`pi install git:...` runs no build step (dev dependencies are omitted and the package has
no runtime dependencies to trigger `prepare`). Run `npm run build` and commit the result
with any change under `src/`; CI fails if `dist/` and `src/` disagree.
