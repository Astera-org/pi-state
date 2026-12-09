# pi-state

State compression for [`pi`](https://github.com/earendil-works/pi). On every model call,
this extension replaces the context with the newest user turn, durable JSON state (Sigma,
`Σ`), and the result of the last tool call. Each assistant reply is one step: a state patch,
merged into Σ before the reply's one tool call runs.

## Status

Abandoned. On `astera/qwen4-35b-a3b` (xhigh), pi-state is less accurate than `pi` with
compaction on every `bench/` task and reproduces none of the claims in
[docs/paper.md](docs/paper.md). Full tables: [bench/results.md](bench/results.md).

| Task | pi-state | compaction |
| --- | --- | --- |
| warehouse accuracy, T = 10 / 25 / 50 / 100 / 200 | 0.60 / 0.32 / 0.16 / 0.09 / 0.06 | 1.00 / 1.00 / 1.00 / 1.00 / 0.89 |
| warehouse total tokens, T = 200 | 181,632 | 1,773,411 |
| warehouse mean prompt chars, T = 10–200 | 876–935 | 1,639–17,682 |
| warehouse output tokens, T = 200 | 74,851 | 9,976 |
| bugfix | 5 of 20 modules fixed, 500-call limit, 12m31s | 20 of 20, 66 calls, 1m13s |
| transcript | failed, 60 calls | succeeded, 75 calls |

Causes:

- 32–36% of warehouse replies and 95–97% of bugfix and transcript replies carry no
  `state_patch` block. A missing block is `{}`, so Σ misses those steps.
- There is no O_0: every prompt repeats event #1 next to Σ.

Open: carry the patch in a `step` tool with a required `state_patch` argument (the paper's
single-object output) or reject a reply without a patch; pass O_0 apart from P.

## Background

- Paper: [SKILL.state: Scalable Long-Horizon Agent Skills](https://arxiv.org/html/2608.26263)
- Reference implementation: [ASSERT-KTH/replication-structured-state-extraction](https://github.com/ASSERT-KTH/replication-structured-state-extraction)
- The method, its mapping to pi, and deviations from it: [docs/paper.md](docs/paper.md)

## Install

```bash
pi install git:github.com/Astera-org/pi-state
```

Use `pi install ./pi-state` for a local checkout, `pi install <source> -l` for a
project-local installation, or `pi -e git:github.com/Astera-org/pi-state` for one invocation.

## Run it standalone

The extension uses a schema and a state file under pi's agent directory.

Install `pi`:

```bash
curl -fsSL https://pi.dev/install.sh | sh
# or
npm install -g --ignore-scripts @earendil-works/pi-coding-agent
```

Run `pi` in a project. The extension uses the built-in schema unless a schema file
is found (see "Configure"). Each reply carries its state patch as a fenced block before its
tool call:

````
```state_patch
{"objective": "set up pi-state", "plan": ["read the README", "run the tests"]}
```
````

The next model call's context carries the merged Σ, and the state file holds it.

To confirm the prompt is bounded, watch per-request token usage in `--mode json` (the
`usage` field on `message_update`/`message_end`): input tokens do not grow with
conversation length.

To smoke-test a local checkout of `pi-state` without installing it first, point `-e`
straight at the built entrypoint: `pi -e /path/to/pi-state/dist/entrypoint/index.js`.

## Configure

`pi-state` validates every state patch against a schema declaring the shape of Σ.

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
160 bytes; it is sent as the key's `description` in the patch schema in the system prompt), and a byte cap on the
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
[pi-state] no schema file at custom/schema.json — declare your agent's Σ shape there (the JSON grammar agentstate.parseSchema accepts: {"keys":{...},"maxStateBytes":N}) before pi-state can install
```

The agent updates Σ with the state patch in each reply, and on every model call
`pi-state` builds the prompt as the system prompt, the newest user turn, and one message
holding Σ and the last tool call's result (see `src/entrypoint` and `src/stateboundary`
below). No environment variables are required; see **Environment variables** under
`src/entrypoint` to tune or disable it.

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

`src/entrypoint` commits each patch against the version of Σ its prompt carried, so a
patch decided against a Σ that another writer has since changed is refused.

## `src/entrypoint`

The pi extension. `installPiState` (the module's default export, loaded via
`package.json`'s `"pi": {"extensions": [...]}` field):

- generates the state patch's JSON Schema from the loaded schema file
  (`src/entrypoint/patchschema.ts`): one property per declared key, each unioned with
  `null` (a null value is how a patch deletes a key), and `additionalProperties: false`
  for the closed key set; the system prompt carries it with the byte cap;
- installs paper mode (`src/stateboundary`'s `installPaperMode`) over `src/backend`'s file
  backend, configured from the environment variables below.

**File layout.** Files under `<agent dir>/pi-state/`:

| File | Purpose | Override |
| --- | --- | --- |
| `<agent dir>/pi-state/<key>/schema.json` | the operator-authored state schema, in the exact JSON grammar `agentstate.parseSchema` accepts (`{"keys":{...},"maxStateBytes":N}`, `maxStateBytes` optional — see "Auto sizing" below). `<key>` is the first 24 hex digits of the SHA-256 of the symlink-resolved working directory, so each directory has its own file. Optional | `PiStateOptions.schemaPath` |
| `<agent dir>/pi-state/<key>/<session id>/state.json` | Σ itself, as `src/backend` reads and writes it, with the same `<key>` and the id of the current pi session, so concurrent or successive sessions never share Σ. A new state file is created here. Resolved at the first model call of each session | `PiStateOptions.statePath` |

Without a schema file, the built-in default applies (see "Configure"). Nothing is read or
written relative to the working directory.

**Environment variables.**

| Variable | Meaning | Default |
| --- | --- | --- |
| `PI_STATE_LOOP` | the state loop's on/off switch. Kill-switch semantics: unset or a recognized affirmative (`1`/`true`/`yes`/`on`) leaves it **on**; a recognized negative (`0`/`false`/`no`/`off`) turns it off; anything else is unrecognized and also refuses (fail closed) | **on** |
| `PI_CODING_AGENT_DIR` | pi's agent directory; the per-project schema and per-session state files above live in its `pi-state/` subdirectory | `~/.pi/agent` |
| `PI_STATE_CONTEXT_WINDOW_TOKENS` | a manual stopgap for auto sizing (below): the active model's context window, in tokens, on a `pi` this entrypoint cannot otherwise learn it from | unset |

**Paper mode.** On every model call, the `context` event returns the newest user message
and one user message holding Σ, read from the state file, under `## Current state (Σ)` (no
Σ yet shows `{}`), then the latest observation under `## Latest observation`: the text and
images of the last reply's tool result or, for a reply without a tool call, of the rejection
that retries it, without that reply; absent until a reply has one. Earlier actions, results
and reasoning, and messages other extensions add, are not sent. The system prompt gets a
contract and the patch schema appended (`before_agent_start`): earlier turns are not shown,
and each reply is one step, a `state_patch` block and exactly one tool call.
`session_before_compact` cancels `pi`'s compaction.

At `message_end`, each assistant reply is read as one step:

- the `state_patch` block, its opening and closing fences on lines of their own, is
  removed from the reply text, validated against the schema, merged into Σ, checked
  against the byte cap, and stored; a reply without one is `{}`;
- every tool call after the first is removed, so `pi` runs only the first;
- a rejected patch (bad JSON, an empty block, a schema or cap violation, two blocks, an
  unclosed block, or a Σ changed since the prompt) leaves Σ unchanged, and its error is the
  next observation: `tool_call` blocks the action with the reason
  `state_patch rejected; Σ is unchanged and this tool call did not run: <error>`, and the
  action's result starts with that reason also when `pi` answers the call itself (unknown
  tool, invalid arguments);
- a reply without a tool call is the final step: a valid patch is applied and the run
  ends; a rejected one is retried, `turn_end` appending `state_patch rejected; Σ is
  unchanged: <error>` as a message and continuing the run;
- a reply `pi` does not run (stop reason `error`, `aborted` or `length`) applies nothing.

Run it: `pi -e dist/entrypoint/index.js`.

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

**Installation failures.** Unreadable or invalid schema files and a missing explicit
`schemaPath` throw. Missing default schema files use the lookup fallback. A disabled or
invalid kill switch logs to stderr and installs nothing.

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

`bench/` measures `pi` with and without pi-state and judges the claims in
[docs/paper.md](docs/paper.md); see [bench/README.md](bench/README.md).
