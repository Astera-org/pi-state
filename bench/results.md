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

| T | Arm | Accuracy | Prompt tokens | Uncached prompt tokens | Output tokens | Calls | Compactions | Mean prompt chars | Wall time |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| 10, 25, 50, 100, 200 | pi-state | not run | not run | not run | not run | not run | not run | not run | not run |
| 10, 25, 50, 100, 200 | compaction | not run | not run | not run | not run | not run | not run | not run | not run |

### bugfix (context window 64,000 tokens)

| Arm | Accuracy | Success | Prompt tokens | Uncached prompt tokens | Output tokens | Calls | Compactions | Wall time |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| pi-state | not run | not run | not run | not run | not run | not run | not run | not run |
| compaction | not run | not run | not run | not run | not run | not run | not run | not run |

### transcript

| Arm | Success | Prompt tokens | Uncached prompt tokens | Output tokens | Calls | Compactions | Wall time |
| --- | --- | --- | --- | --- | --- | --- | --- |
| pi-state | not run | not run | not run | not run | not run | not run | not run |
| compaction | not run | not run | not run | not run | not run | not run | not run |

Reference numbers for this task from an earlier pi-state with three modes (37-step task, same
model and effort; that run's prompt and harness are not in this repository):

| Mode | Wall time | Calls | Prompt tokens |
| --- | --- | --- | --- |
| paper (the `pi-state` arm's method) | 9m08s | 188 | 2.57M |
| boundary (removed) | 1m35s | 27 | 0.80M |
| off (the `compaction` arm) | 1m53s | 37 | 1.13M |

### Claims

- Table 1, accuracy ≥ every baseline at every T: not tested: the model was not reachable
- Table 1, mean prompt 1,736–1,905 chars at every T: not tested: the model was not reachable
- Table 1, fewer total tokens at T = 200 (122,384 vs ≥ 2,608,755): not tested: the model was not reachable
- Table 4, highest pass rate and fewest tokens on InterCode CTF, τ-Bench Retail and τ-Bench Airline:
  not tested: these benchmarks are not part of this harness, and the model was not reachable

### Patch format

The share of outputs with a valid patch and exactly one action, for the fenced `state_patch` block
against a single `step` tool (docs/paper.md, Deviations): not measured; it needs the model, and the
harness has no `step`-tool arm.

## Mock model (checks the harness; measures no model)

`--mock` on all tasks: `node bench/run.ts warehouse --mock --jobs 4`, `bugfix --mock`,
`transcript --mock`, then `report --mock`. The policy is scripted, thinking is off, and token
counts are the mock's estimate (request characters / 4).

### warehouse

| Model | T | Arm | Runs | Accuracy | Success | Prompt tokens | Uncached prompt tokens | Output tokens | Calls | Compactions | Mean prompt chars | Wall time | Stops |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| mock/scripted (off) | 10 | pi-state | 5 | 1.00 | — | 8,283 | 8,283 | 722 | 10 | 0.00 | 885 | 0m01s | settled ×5 |
| mock/scripted (off) | 10 | compaction | 5 | 1.00 | — | 6,936 | 6,936 | 451 | 10 | 0.00 | 1,395 | 0m01s | settled ×5 |
| mock/scripted (off) | 25 | pi-state | 5 | 1.00 | — | 20,829 | 20,829 | 1,823 | 25 | 0.00 | 901 | 0m01s | settled ×5 |
| mock/scripted (off) | 25 | compaction | 5 | 1.00 | — | 33,976 | 33,976 | 1,141 | 25 | 0.00 | 2,630 | 0m01s | settled ×5 |
| mock/scripted (off) | 50 | pi-state | 5 | 1.00 | — | 41,744 | 41,744 | 3,665 | 50 | 0.00 | 906 | 0m01s | settled ×5 |
| mock/scripted (off) | 50 | compaction | 5 | 1.00 | — | 123,597 | 123,597 | 2,291 | 50 | 0.00 | 4,696 | 0m01s | settled ×5 |
| mock/scripted (off) | 100 | pi-state | 5 | 1.00 | — | 83,638 | 83,638 | 7,392 | 100 | 0.00 | 912 | 0m01s | settled ×5 |
| mock/scripted (off) | 100 | compaction | 5 | 1.00 | — | 470,282 | 470,282 | 4,591 | 100 | 0.00 | 8,845 | 0m01s | settled ×5 |
| mock/scripted (off) | 200 | pi-state | 5 | 1.00 | — | 167,548 | 167,548 | 14,998 | 200 | 0.00 | 917 | 0m02s | settled ×5 |
| mock/scripted (off) | 200 | compaction | 5 | 1.00 | — | 1,837,262 | 1,837,262 | 9,191 | 200 | 0.00 | 17,179 | 0m02s | settled ×5 |

### bugfix

| Model | T | Arm | Runs | Accuracy | Success | Prompt tokens | Uncached prompt tokens | Output tokens | Calls | Compactions | Mean prompt chars | Wall time | Stops |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| mock/scripted (off) | — | pi-state | 1 | 1.00 | 1.00 | 48,129 | 48,129 | 2,402 | 22 | 0.00 | 2,774 | 0m01s | settled ×1 |
| mock/scripted (off) | — | compaction | 1 | 1.00 | 1.00 | 50,622 | 50,622 | 1,282 | 22 | 0.00 | 4,035 | 0m01s | settled ×1 |

### transcript

The mock runs one `git grep` and stops, so the check fails.

| Model | T | Arm | Runs | Accuracy | Success | Prompt tokens | Uncached prompt tokens | Output tokens | Calls | Compactions | Mean prompt chars | Wall time | Stops |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| mock/scripted (off) | — | pi-state | 1 | — | 0.00 | 12,088 | 12,088 | 57 | 2 | 0.00 | 18,055 | 0m01s | settled ×1 |
| mock/scripted (off) | — | compaction | 1 | — | 0.00 | 10,715 | 10,715 | 57 | 2 | 0.00 | 18,037 | 0m01s | settled ×1 |
