# Results

## `astera/qwen4-35b-a3b` (xhigh): not run

The model was not reachable where the harness was built: `~/.pi/agent` did not exist (no
`models.json`, no `auth.json`), no gateway endpoint or credential was set in the environment, and
`pi` has no built-in `astera` provider. Running needs the gateway's base URL, API type and a key,
configured as in [README.md](README.md#requirements), then:

```sh
node bench/run.ts warehouse --jobs 4
node bench/run.ts bugfix
node bench/run.ts transcript
node bench/run.ts report
```

### warehouse (12 shelves, seeds 42–46)

| T | Arm | Accuracy | Prompt tokens | Uncached prompt tokens | Output tokens | Calls | Summary calls | Compactions | Mean prompt chars | Wall time |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| 10, 25, 50, 100, 200 | pi-state | not run | not run | not run | not run | not run | not run | not run | not run | not run |
| 10, 25, 50, 100, 200 | compaction | not run | not run | not run | not run | not run | not run | not run | not run | not run |

### bugfix (context window 64,000 tokens)

| Arm | Accuracy | Success | Prompt tokens | Uncached prompt tokens | Output tokens | Calls | Summary calls | Compactions | Wall time |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| pi-state | not run | not run | not run | not run | not run | not run | not run | not run | not run |
| compaction | not run | not run | not run | not run | not run | not run | not run | not run | not run |

Compaction pressure: not run.

### transcript

| Arm | Success | Prompt tokens | Uncached prompt tokens | Output tokens | Calls | Summary calls | Compactions | Wall time |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| pi-state | not run | not run | not run | not run | not run | not run | not run | not run |
| compaction | not run | not run | not run | not run | not run | not run | not run | not run |

Reference numbers for this task from an earlier pi-state with three modes (37-step task, same
model and effort; that run's prompt and harness are not in this repository):

| Mode | Wall time | Calls | Prompt tokens |
| --- | --- | --- | --- |
| paper (the `pi-state` arm's method) | 9m08s | 188 | 2.57M |
| boundary (removed) | 1m35s | 27 | 0.80M |
| off (the `compaction` arm) | 1m53s | 37 | 1.13M |

### Claims

- Table 1, accuracy ≥ every baseline at every T (paper, T = 200: 0.94 vs ≤ 0.88): not tested: the
  model was not reachable
- Table 1, mean prompt 1,736–1,905 chars at every T: not tested: the model was not reachable
- Table 1, 122,384 total tokens vs ≥ 2,608,755 at T = 200: not tested: the model was not reachable
- Table 4, highest pass rate and fewest tokens on InterCode CTF, τ-Bench Retail and τ-Bench Airline:
  not tested: these benchmarks are not part of this harness, and the model was not reachable

### Patch format

The share of outputs with a valid patch and exactly one action, for the fenced `state_patch` block
against a single `step` tool (docs/paper.md, Deviations): not measured; it needs the model, and the
harness has no `step`-tool arm.

## Mock model (checks the harness; measures no model)

`--mock` on all tasks: `node bench/run.ts warehouse --mock --jobs 4`, `bugfix --mock`,
`transcript --mock`, then `report --mock`. The policy is scripted, thinking is off, and token
counts are the mock's estimate (request characters / 4). In every run, `Calls` equals the requests
the mock received (`mock.json`). With `--mock-status 401`, every run is excluded as
`failed model calls`.

### warehouse

| Model | Context window | T | Arm | Valid runs | Accuracy | Success | Prompt tokens | Uncached prompt tokens | Output tokens | Calls | Summary calls | Compactions | Compacted | Mean prompt chars | Wall time | Excluded |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| mock/scripted (off) | — | 10 | pi-state | 5/5 | 1.00 | — | 8,286 | 8,286 | 722 | 10 | 0 | 0.00 | 0/5 | 887 | 0m01s |  |
| mock/scripted (off) | — | 10 | compaction | 5/5 | 1.00 | — | 6,940 | 6,940 | 451 | 10 | 0 | 0.00 | 0/5 | 1,397 | 0m01s |  |
| mock/scripted (off) | — | 25 | pi-state | 5/5 | 1.00 | — | 20,840 | 20,840 | 1,823 | 25 | 0 | 0.00 | 0/5 | 903 | 0m01s |  |
| mock/scripted (off) | — | 25 | compaction | 5/5 | 1.00 | — | 33,989 | 33,989 | 1,141 | 25 | 0 | 0.00 | 0/5 | 2,632 | 0m01s |  |
| mock/scripted (off) | — | 50 | pi-state | 5/5 | 1.00 | — | 41,767 | 41,767 | 3,665 | 50 | 0 | 0.00 | 0/5 | 908 | 0m01s |  |
| mock/scripted (off) | — | 50 | compaction | 5/5 | 1.00 | — | 123,623 | 123,623 | 2,291 | 50 | 0 | 0.00 | 0/5 | 4,698 | 0m01s |  |
| mock/scripted (off) | — | 100 | pi-state | 5/5 | 1.00 | — | 83,685 | 83,685 | 7,392 | 100 | 0 | 0.00 | 0/5 | 914 | 0m01s |  |
| mock/scripted (off) | — | 100 | compaction | 5/5 | 1.00 | — | 470,331 | 470,331 | 4,591 | 100 | 0 | 0.00 | 0/5 | 8,847 | 0m01s |  |
| mock/scripted (off) | — | 200 | pi-state | 5/5 | 1.00 | — | 167,648 | 167,648 | 14,998 | 200 | 0 | 0.00 | 0/5 | 919 | 0m02s |  |
| mock/scripted (off) | — | 200 | compaction | 5/5 | 1.00 | — | 1,837,364 | 1,837,364 | 9,191 | 200 | 0 | 0.00 | 0/5 | 17,181 | 0m02s |  |

### bugfix

| Model | Context window | T | Arm | Valid runs | Accuracy | Success | Prompt tokens | Uncached prompt tokens | Output tokens | Calls | Summary calls | Compactions | Compacted | Mean prompt chars | Wall time | Excluded |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| mock/scripted (off) | 64,000 | — | pi-state | 1/1 | 1.00 | 1.00 | 169,600 | 169,600 | 3,597 | 42 | 0 | 0.00 | 0/1 | 9,886 | 0m05s |  |
| mock/scripted (off) | 64,000 | — | compaction | 1/1 | 1.00 | 1.00 | 1,215,036 | 1,215,036 | 2,257 | 44 | 2 | 2.00 | 1/1 | 105,196 | 0m05s |  |

Compaction pressure, mock/scripted (off), context window 64,000: met (1 of 1 valid `compaction` runs compacted)

### transcript

The mock runs one `git grep` and stops, so the check fails.

| Model | Context window | T | Arm | Valid runs | Accuracy | Success | Prompt tokens | Uncached prompt tokens | Output tokens | Calls | Summary calls | Compactions | Compacted | Mean prompt chars | Wall time | Excluded |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| mock/scripted (off) | — | — | pi-state | 1/1 | — | 0.00 | 12,090 | 12,090 | 57 | 2 | 0 | 0.00 | 0/1 | 18,059 | 0m01s |  |
| mock/scripted (off) | — | — | compaction | 1/1 | — | 0.00 | 10,717 | 10,717 | 57 | 2 | 0 | 0.00 | 0/1 | 18,041 | 0m01s |  |
