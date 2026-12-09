# Results

## `astera/qwen4-35b-a3b` (xhigh)

Run 2026-12-09: `pi` at Astera-org/pi `417e7ea`, pi-state at `5fde3fe`, the Astera gateway
(`openai-completions`). Runs with failed model calls (HTTP 502, `Upstream model is unavailable`)
are excluded and rerun until every T and arm has 5 valid seeds. The three tasks ran concurrently,
so wall times include gateway contention.

```sh
node bench/run.ts warehouse --jobs 4
node bench/run.ts bugfix
node bench/run.ts transcript
node bench/run.ts report
```

### warehouse (12 shelves, seeds 42–46)

| Model | Context window | T | Arm | Valid runs | Accuracy | Success | Prompt tokens | Uncached prompt tokens | Output tokens | Calls | Summary calls | Compactions | Compacted | Mean prompt chars | Wall time | Excluded |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| astera/qwen4-35b-a3b (xhigh) | — | 10 | pi-state | 5/5 | 0.60 | — | 8,375 | 8,375 | 5,202 | 10 | 0 | 0.00 | 0/5 | 876 | 0m44s |  |
| astera/qwen4-35b-a3b (xhigh) | — | 10 | compaction | 5/5 | 1.00 | — | 8,412 | 8,412 | 545 | 10 | 0 | 0.00 | 0/5 | 1,639 | 0m06s |  |
| astera/qwen4-35b-a3b (xhigh) | — | 25 | pi-state | 5/5 | 0.32 | — | 20,971 | 20,971 | 13,763 | 25 | 0 | 0.00 | 0/5 | 914 | 1m38s |  |
| astera/qwen4-35b-a3b (xhigh) | — | 25 | compaction | 5/5 | 1.00 | — | 40,114 | 26,623 | 1,361 | 25 | 0 | 0.00 | 0/5 | 3,123 | 0m14s |  |
| astera/qwen4-35b-a3b (xhigh) | — | 50 | pi-state | 5/7 | 0.16 | — | 42,683 | 42,683 | 28,061 | 50 | 0 | 0.00 | 0/5 | 914 | 2m34s | failed model calls ×2 |
| astera/qwen4-35b-a3b (xhigh) | — | 50 | compaction | 5/5 | 1.00 | — | 148,846 | 54,408 | 3,181 | 50 | 0 | 0.00 | 0/5 | 5,766 | 0m30s |  |
| astera/qwen4-35b-a3b (xhigh) | — | 100 | pi-state | 5/6 | 0.09 | — | 85,828 | 85,828 | 55,178 | 99 | 0 | 0.00 | 0/5 | 935 | 4m44s | failed model calls ×1 |
| astera/qwen4-35b-a3b (xhigh) | — | 100 | compaction | 5/7 | 1.00 | — | 537,723 | 111,663 | 5,388 | 100 | 0 | 0.00 | 0/5 | 10,087 | 0m57s | failed model calls ×2 |
| astera/qwen4-35b-a3b (xhigh) | — | 200 | pi-state | 5/7 | 0.06 | — | 106,781 | 106,781 | 74,851 | 122 | 0 | 0.00 | 0/5 | 931 | 5m41s | failed model calls ×2 |
| astera/qwen4-35b-a3b (xhigh) | — | 200 | compaction | 5/6 | 0.89 | — | 1,763,435 | 201,937 | 9,976 | 178 | 0 | 0.00 | 0/5 | 17,682 | 1m60s | failed model calls ×1 |

### bugfix (context window 64,000 tokens)

pi-state fixed 5 of 20 modules and stopped at the 500-call limit; compaction fixed 20 of 20.

| Model | Context window | T | Arm | Valid runs | Accuracy | Success | Prompt tokens | Uncached prompt tokens | Output tokens | Calls | Summary calls | Compactions | Compacted | Mean prompt chars | Wall time | Excluded |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| astera/qwen4-35b-a3b (xhigh) | 64,000 | — | pi-state | 1/1 | 0.25 | 0.00 | 1,376,255 | 547,199 | 105,368 | 500 | 0 | 0.00 | 0/1 | 4,441 | 12m31s |  |
| astera/qwen4-35b-a3b (xhigh) | 64,000 | — | compaction | 1/1 | 1.00 | 1.00 | 611,829 | 85,237 | 7,071 | 66 | 0 | 0.00 | 0/1 | 19,733 | 1m13s |  |

Compaction pressure: not met (0 of 1 valid `compaction` runs compacted).

### transcript

pi-state ended with Σ `{}`, the tree unchanged and 26 references left; compaction left 0.

| Model | Context window | T | Arm | Valid runs | Accuracy | Success | Prompt tokens | Uncached prompt tokens | Output tokens | Calls | Summary calls | Compactions | Compacted | Mean prompt chars | Wall time | Excluded |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| astera/qwen4-35b-a3b (xhigh) | — | — | pi-state | 1/1 | — | 0.00 | 404,444 | 136,796 | 26,112 | 60 | 0 | 0.00 | 0/1 | 22,011 | 3m22s |  |
| astera/qwen4-35b-a3b (xhigh) | — | — | compaction | 1/1 | — | 1.00 | 4,846,083 | 150,275 | 48,550 | 75 | 0 | 0.00 | 0/1 | 243,554 | 7m15s |  |

Reference numbers for this task from an earlier pi-state with three modes (37-step task, same
model and effort; that run's prompt and harness are not in this repository):

| Mode | Wall time | Calls | Prompt tokens |
| --- | --- | --- | --- |
| paper (the `pi-state` arm's method) | 9m08s | 188 | 2.57M |
| boundary (removed) | 1m35s | 27 | 0.80M |
| off (the `compaction` arm) | 1m53s | 37 | 1.13M |

### Claims

- Table 1, accuracy ≥ every baseline at every T (paper, T = 200: 0.94 vs ≤ 0.88): not reproduced
  (pi-state vs compaction: T=10 0.60 vs 1.00; T=25 0.32 vs 1.00; T=50 0.16 vs 1.00; T=100 0.09 vs
  1.00; T=200 0.06 vs 0.89)
- Table 1, mean prompt 1,736–1,905 chars at every T: not reproduced (pi-state: T=10 876; T=25 914;
  T=50 914; T=100 935; T=200 931). The prompt is flat in T; the range differs with 12 shelves
  against the paper's 500
- Table 1, 122,384 total tokens vs ≥ 2,608,755 at T = 200: not reproduced (pi-state 181,632 vs
  compaction 1,773,411)
- Table 4, highest pass rate and fewest tokens on InterCode CTF, τ-Bench Retail and τ-Bench Airline:
  not tested: these benchmarks are not part of this harness

### Patch format

Share of pi-state replies in valid runs carrying a fenced `state_patch` block, and with exactly
one tool call, logged by a `message_end` handler before pi-state reads the reply (not part of the
harness). A reply without the block is `{}` (docs/paper.md, Deviations). The `step`-tool format
is not measured; the harness has no `step`-tool arm.

| Task | Replies | `state_patch` block | One tool call | Both | More than one tool call | No tool call |
| --- | --- | --- | --- | --- | --- | --- |
| warehouse T=10 | 50 | 64% | 96% | 64% | 2 | 0 |
| warehouse T=25 | 123 | 66% | 98% | 65% | 2 | 1 |
| warehouse T=50 | 250 | 68% | 100% | 68% | 1 | 0 |
| warehouse T=100 | 497 | 65% | 99% | 65% | 4 | 1 |
| warehouse T=200 | 611 | 67% | 99% | 67% | 3 | 3 |
| bugfix | 501 | 5% | 89% | 5% | 53 | 2 |
| transcript | 60 | 3% | 78% | 2% | 11 | 2 |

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
