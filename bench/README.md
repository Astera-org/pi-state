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
  the only tool is `report {occupied_count, shipped_total}` (`warehouse/extension.ts`). Each executed
  `report` call is one step: its result is the next event, and the T-th call ends the run.
- pi-state's schema: `occupied_shelves` (list, at most the shelf count), `occupied_count`,
  `shipped_total`, `last_event` (numbers).
- Accuracy: the share of the T events whose report matches both totals.
- Defaults: T = 10, 25, 50, 100, 200; seeds 42–46; 12 shelves (the reference's default).

Differences from the reference:

| Reference | Here | Reason |
| --- | --- | --- |
| the action is JSON in the reply text; each event's text names that format | the action is a native `report` call; each event's text names the tool | `pi` actions are tool calls |
| a reply without an action is a no-op step; the episode continues | a reply without a tool call ends the run; the events left count as wrong | `pi` ends a run on a reply without a tool call |
| event #1 is O_0 | event #1 is the user message: part of P in the pi-state arm, so every call shows it | pi-state's P holds the newest user message |
| the prompt is the reference's system prompt and the observation | `pi`'s prompt assembly with the custom system prompt | both arms run `pi` |

### `bugfix` (long coding task)

A Node.js project of 20 modules (`coding/bugfix.ts`), each with one planted bug and a test file;
the agent fixes `src/` until `node --test` passes. The context window is capped at 64,000 tokens in
the run's `models.json` (`--context-window`), so the `compaction` arm compacts. The check restores
the original tests and runs each module's; accuracy is the share of modules whose tests pass,
success is all 20.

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
`bench/out`), `--arms pi-state,compaction`, `--repeats`, `--jobs` (runs in parallel), `--mock`.

Each run appends one record to `<out>/runs.jsonl` and keeps a directory under `<out>/runs/` with
`pi`'s event stream (without `message_update` records), its session, the probe log, stderr and
`check.json`. `report` prints one table per task, averaged per model, T and arm, and one verdict
per claim.

Per-run limits: Warehouse (5 + 3T) minutes and 3T + 10 model calls; `bugfix` 180 minutes and 500
calls; `transcript` 120 minutes and 500 calls. `Stops` records `settled`, `timeout`, `max_calls`
or `exit <code>`.

## Metrics

| Metric | Definition |
| --- | --- |
| Calls | assistant messages, one model call each; compaction calls are not counted here |
| Compactions | `compaction_end` events with a result |
| Prompt tokens | provider-reported `input + cacheRead + cacheWrite`, over agent and compaction calls |
| Uncached prompt tokens | `input + cacheWrite` |
| Output tokens | provider-reported `output`, reasoning included |
| Mean prompt chars | per call, the characters of the messages sent (system prompt, text, thinking, tool-call names and arguments, tool results), without tool declarations (`extensions/probe.ts`) |
| Wall time | from starting `pi` to its exit |

## Claims

`report` judges docs/paper.md's Table 1 claims from Warehouse runs of the `--model` with both arms
at every T; with any missing, a claim is "not tested". The paper measured Gemini-3-Flash against
several baselines; here the baseline is `pi`'s compaction.

| Claim | Reproduced when |
| --- | --- |
| accuracy ≥ every baseline at every T | `pi-state` mean accuracy ≥ `compaction` mean accuracy at each T |
| mean prompt 1,736–1,905 chars at every T | `pi-state`'s per-T mean prompt chars have a max/min ratio ≤ 1905/1736 |
| fewer total tokens at T = 200 | `pi-state` mean prompt + output tokens < `compaction`'s at T = 200 |

Table 4 (InterCode CTF, τ-Bench) is not part of this harness.

## Mock

`--mock` runs against `mock.ts`, an OpenAI-compatible streaming endpoint started per run that
answers from a scripted policy: Warehouse reports computed from what the request shows (Σ and the
events after Σ's `last_event`), one `edit` per remaining bug then `node --test`, and one `git grep`
for `transcript`. Its token counts are estimates (request characters / 4). It checks the harness,
not a model; `report --mock` prints no claims. `test/bench-smoke.test.ts` runs it when `pi` is on
`PATH`.
