# bench

Measures `pi` with pi-state against `pi` without it, using `pi`'s own compaction, and judges the
claims in [docs/paper.md](../docs/paper.md) from the measurements. Results: [results.md](results.md).

## Requirements

- `pi` on `PATH` (or `--pi <path>`), Node.js ≥ 22.19 (the harness is TypeScript run by Node's type
  stripping), and `npm run build` done (the pi-state arm loads `dist/`).
- The model, `astera/qwen4-35b-a3b` by default, configured in the source agent directory
  (`--agent-dir`, default `~/.pi/agent`): a provider `astera` in `models.json` with the gateway's
  `baseUrl`, `api` and key (`apiKey`, or a credential in `auth.json`), and the model `qwen4-35b-a3b`
  with `reasoning: true` and `xhigh` mapped in `thinkingLevelMap` (unmapped, `pi` clamps `xhigh`).
  Each run copies `models.json` into its own agent directory and links `auth.json`; nothing else
  (settings, sessions, pi-state files) is shared. `pi --list-models qwen4` shows whether it resolves.
- `transcript` only: read access to Astera-org/pi (`--pi-repo`) and the npm registry.

## Arms

| Arm | `pi` |
| --- | --- |
| `pi-state` | `-e bench/extensions/state.ts`: `installPiState` from `dist/`, with the task's schema when it has one, else the built-in default |
| `compaction` | no pi-state; `pi`'s compaction at its defaults (`reserveTokens` 16384, `keepRecentTokens` 20000) |

Both arms: `--no-extensions --no-approve`, `bench/extensions/probe.ts`, and a fresh agent directory.

## Tasks

### `warehouse`

The reference implementation's environment, `data/warehouse_env.py` at
[`6e88769`](https://github.com/ASSERT-KTH/replication-structured-state-extraction/blob/6e88769bec45f04cdfc24370f51dd12e028c2d7c/data/warehouse_env.py),
ported in `warehouse/env.ts`: per seed, the same events and ground truth as the reference
(`test/bench-warehouse.test.ts` compares 5 seeds × 200 events with the reference's output;
`warehouse/reference.py` regenerates that fixture).

- The system prompt is `## Task` and the reference's `TASK_SPEC`; the first user message is event #1;
  the only tool is `report {occupied_count, shipped_total}` (`warehouse/extension.ts`). The first
  `report` call of each assistant message is one step: its result is the next event, and the T-th
  ends the run. Any other `report` call of that message advances nothing and returns an error, in
  both arms, so no event is reported before the model has seen it (`uncountedReports` in
  `check.json`).
- pi-state's schema: `occupied_shelves` (list, at most the shelf count), `occupied_count`,
  `shipped_total`, `last_event` (numbers).
- Accuracy: the share of the T events whose report matches both totals.
- Defaults: T = 10, 25, 50, 100, 200; seeds 42–46; 12 shelves (the reference's default).

Differences from Table 1's setup and the reference's environment. They concern the benchmark, not
pi-state's implementation of the method, whose deviations docs/paper.md lists; the one that
pi-state causes, event #1 repeating in every prompt, is listed there.

| Table 1, reference | Here | Reason |
| --- | --- | --- |
| event #1 is O_0, shown once | event #1 is the run's first user message, which pi-state's P holds, so every pi-state prompt repeats it | pi-state has no O_0 (docs/paper.md, Deviations) |
| the action is JSON in the reply text; each event's text names that format | the action is a native `report` tool call; each event's text names the tool | a_t is a native tool call (docs/paper.md, pi mapping) |
| a reply without an action is a no-op step and the episode continues | a reply without a tool call ends the run; the events left count as wrong | a message without a tool call is the final step (docs/paper.md, pi mapping) |
| Gemini-3-Flash against other memory strategies | Qwen 4 35B-A3B at `xhigh` effort, against `pi`'s compaction | the measurement compares `pi` with and without pi-state |
| 500 shelves (the reference's README) | 12 shelves | the reference environment's default |

### `bugfix` (long coding task)

A Node.js project of 20 modules (`coding/bugfix.ts`), each with one planted bug and one test per
assertion (45 tests; 25 fail as planted, and `node --test` prints about 24,000 characters). The
prompt asks for one module at a time and `node --test` after each fix, until it passes. The context
window is capped at 64,000 tokens in the run's `models.json` (`--context-window`). In any fix order,
the 20 runs a successful agent that follows the prompt makes print more than 4 × 47,616 characters
(`test/bench-harness.test.ts`), over the 47,616-token compaction threshold (64,000 − 16,384
reserved) at `pi`'s 4 characters per token; the mock makes the `compaction` arm compact twice. A
`compaction` run that does not compact still counts; the report states the compaction pressure as
not met for its group. The check restores the original tests and runs each module's; accuracy is
the share of modules whose tests pass, success is all 20.

### `transcript` (short coding task)

Remove `pi.replaceTranscript` from Astera-org/pi, starting at `0633e45c`, the parent of the commit
that removed it (`417e7ea3`). The clone is installed and built once under `<out>/cache`; each run
works on a copy, keeps its change as `changes.diff`, and deletes the copy. Success: no
`replaceTranscript` in tracked or untracked files, `tsc --noEmit` at the root and for
`packages/coding-agent/examples`, and `vitest` on `test/extensions-runner.test.ts` and
`test/context-rewriting-accounting.test.ts` in `packages/coding-agent`. `0633e45c` fails the check
(26 references); `417e7ea3` passes it.

## Run

```sh
npm run build
node bench/run.ts warehouse [--horizons 10,25,50,100,200] [--seeds 42,43,44,45,46] [--shelves 12]
node bench/run.ts bugfix [--context-window 64000]
node bench/run.ts transcript [--pi-repo https://github.com/Astera-org/pi.git]
node bench/run.ts report
```

Common options: `--model` (`provider/id`), `--thinking`, `--pi`, `--agent-dir`, `--out` (default
`bench/out`), `--arms pi-state,compaction`, `--repeats`, `--jobs` (runs in parallel), `--mock`,
`--mock-status` (the HTTP status of every mock response, default 200). `--horizons` and `--seeds`
take distinct values.

Each run appends one record to `<out>/runs.jsonl` and keeps a directory under `<out>/runs/` with
`pi`'s event stream (without `message_update` records), its session, the probe log, stderr and
`check.json` (and the mock's request counts, `mock.json`). `report` prints one table per task, the
mean over valid runs per model, effort, context window, T and arm, and one verdict per claim for
the `--model`, `--thinking`, `--shelves`, `--context-window` and `--seeds` given.

Per-run limits: Warehouse (5 + 3T) minutes and 3T + 10 model calls; `bugfix` 180 minutes and 500
calls; `transcript` 120 minutes and 500 calls. `stop` records `settled`, `timeout`, `max_calls` or
`exit <code>`.

## Metrics

| Metric | Definition |
| --- | --- |
| Calls | model requests: assistant messages, and compaction summary requests |
| Summary calls | compaction summary requests: per compaction, one, or two for a split turn with earlier history, from its preparation (`extensions/probe.ts`; `pi`'s provider hooks do not fire for them), plus `summarization_retry_attempt_start` events |
| Compactions | `compaction_end` events with a result |
| Prompt tokens | provider-reported `input + cacheRead + cacheWrite`, over agent and compaction calls |
| Uncached prompt tokens | `input + cacheWrite` |
| Output tokens | provider-reported `output`, reasoning included |
| Mean prompt chars | per agent call, the characters of the messages sent (system prompt, text, thinking, tool-call names and arguments, tool results), without tool declarations (`extensions/probe.ts`) |
| Wall time | from starting `pi` to its exit |

## Validity

A run counts only when every model request succeeded (no assistant message with stop reason
`error`, no failed summary request), every completed call and compaction reported prompt tokens,
and `pi` settled or reached the call limit. Tables average valid runs, count those that compacted
under `Compacted`, and list the others under `Excluded`. Under the `bugfix` table, one line per
model, effort and context window states the compaction pressure: met when every valid
`compaction` run compacted, otherwise not met.

## Claims

`report` judges docs/paper.md's Table 1 claims from valid Warehouse runs of one model, effort, shelf
count and context window, only when both arms have a valid run for each of at least 5 distinct seeds at
every T; otherwise every Table 1 claim is "not tested". Runs of the mock are never judged. Each
claim is compared with its figures as docs/paper.md states them:

| Claim | Reproduced when |
| --- | --- |
| accuracy ≥ every baseline at every T | `pi-state` mean accuracy ≥ `compaction` mean accuracy at each T |
| mean prompt 1,736–1,905 chars at every T | `pi-state` mean prompt chars within 1,736–1,905 at each T |
| 122,384 total tokens vs ≥ 2,608,755 at T = 200 | at T = 200, mean prompt + output tokens ≤ 122,384 for `pi-state` and ≥ 2,608,755 for `compaction` |

Table 4 (InterCode CTF, τ-Bench) is not part of this harness.

## Mock

`--mock` runs against `mock.ts`, an OpenAI-compatible streaming endpoint started per run that
answers from a scripted policy: Warehouse reports computed from what the request shows (Σ and the
events after Σ's `last_event`); `node --test`, then one `edit` per failing run until a run passes;
and one `git grep` for `transcript`. Requests without tools (compaction summaries) get a fixed text. Its token counts are estimates (request characters / 4). It checks the harness,
not a model; `report --mock` prints no claims. `test/bench-smoke.test.ts` runs it when `pi` is on
`PATH`.
