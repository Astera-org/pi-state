# SKILL.state

The method pi-state implements.

- Paper: [arXiv:2608.26263v3](https://arxiv.org/html/2608.26263v3), cited by section (§), equation (Eq.),
  algorithm (Alg.), appendix (App.) and table.
- Reference implementation: [`sse_agent/_core.py`](https://github.com/ASSERT-KTH/replication-structured-state-extraction/blob/6e88769bec45f04cdfc24370f51dd12e028c2d7c/sse_agent/_core.py)
  at `6e88769`, cited as `core:<line>`.

## Method

1. Each step's prompt is `A_t = (P, Σ_t, O_t)` (§3, Eq. 2; core:205).
   - P: the immutable procedural specification: contract, task, tools (§3; core:192).
   - Σ_t: the full structured state as JSON (App. A.4; core:202). Σ_0 is an input (Alg. 1); the
     reference starts from `{}` (core:194).
   - O_t: the latest observation only (§3; core:203).
2. The prompt never contains previous observations, actions or reasoning (§3; core:205).
3. One generation yields `(R_t, ΔΣ_t, a_t)`: reasoning, a state patch, one action (§3.2, Eq. 3; core:63-94).
4. `Σ_{t+1} = Σ_t ⊕ ΔΣ_t`, a dictionary merge with `null` deletion (§3.2, Eq. 4). Eq. 4 leaves open
   how a value replaces a missing or non-object one. In the reference, per key of ΔΣ_t, `null` deletes
   the key, an object merges recursively only when the stored value is also an object, and any other
   value replaces the stored one as is, so `{"x":{"y":null}}` onto `{}` gives `{"x":{"y":null}}`
   (core:44-52).
5. The runtime owns the schema and validates each patch (§7).
6. App. A.4 requires `state_patch` in every reply; `{}` changes nothing (Eq. 4). The reference
   applies a missing `state_patch` as `{}` (core:86-88).
7. A malformed patch (not an object, or invalid under the schema) leaves Σ_t unchanged and the step
   is retried (§7). The reference instead coerces a non-object patch to `{}` (core:86-88).
8. Reasoning is discarded after each step (§3.2; App. A.4; core:205).

## pi mapping

| Method | pi |
| --- | --- |
| P (Eq. 2) | `pi`'s system prompt with the state contract and the patch schema appended (`before_agent_start`), the tool catalog, and the newest user message; constant within a turn |
| Σ_t (Eq. 2) | Σ as JSON under `## Current state (Σ)`, in one user message after the newest user message; `context` returns only these two, and `pi` restores the system prompt and the tool catalog |
| O_t (Eq. 2) | under `## Latest observation` in the same user message, the text and images of the outcome of the last assistant message after the newest user message, without that assistant message: its tool call's result, or, for a message without a tool call, the error that retries it, which can precede the run's first action; absent when there is no outcome. No other message is sent |
| R_t (Eq. 3) | the assistant message's text and thinking; never in a later prompt |
| ΔΣ_t, a_t (Eq. 3) | ΔΣ_t: the one fenced `state_patch` block in the assistant message's text, its fences on lines of their own, read and removed at `message_end`; a message without one carries `{}`. a_t: the message's first native tool call; later tool calls are removed at `message_end`, before `pi` runs tools (`src/stateboundary/step.ts`) |
| final step | a message without a tool call: its ΔΣ_t is applied and the run ends, as the reference applies the patch of its `finish` step (core:215, 234) |
| ⊕, validation (Eq. 4, §7) | before a_t runs, `src/agentstate` checks ΔΣ_t against the schema, merges it, and checks the merged Σ against the byte cap; `src/backend` stores Σ, and refuses ΔΣ_t when Σ has changed since the prompt that produced it was built (compare-and-set on the version that prompt read) |
| rollback, retry (§7) | a malformed ΔΣ_t, a blank patch block (unlike `{}`), an over-cap merged Σ, or a stale Σ leaves Σ unchanged, and the error is O_{t+1}: `tool_call` blocks a_t, and a_t's result starts with the error also when `pi` answers the call itself (unknown tool, invalid arguments); for a message without a tool call, `turn_end` appends the error as a message and continues the run |
| no history (§3) | `session_before_compact` cancels `pi`'s compaction |

## Deviations

| Deviation | Reason |
| --- | --- |
| ΔΣ_t is a fenced `state_patch` block in the message text and a_t a native tool call, not one JSON object with `state_patch` and `action` (App. A.4) | Default without measurement. The alternative is a single `step` tool with required `state_patch` and `action` (`{tool, args}`) arguments, the App. A.4 format. The share of outputs with a valid patch and exactly one action was not measured for either form: Qwen 4 35B-A3B (`astera/qwen4-35b-a3b`) was unreachable from the build environment |
| a message without a `state_patch` block applies `{}`; App. A.4 requires one in every reply | the reference does the same (core:86-88) |
| a `null` member of an object value deletes that member and is not stored: `{"x":{"y":null}}` onto `{}` gives `{"x":{}}`, where the reference gives `{"x":{"y":null}}` (core:44-52). A list is stored as given, `null` items and members included (`[null,{"y":null}]`), as in the reference | Eq. 4 leaves it open; in an object, `null` means deletion at every depth (JSON Merge Patch, RFC 7396); a list replaces the stored value wholesale and is not merged |

## Claims

Measured in [bench/results.md](../bench/results.md).

- Table 1 (Warehouse, Gemini-3-Flash, T = 10–200): accuracy ≥ every baseline at every T (0.94 vs
  ≤ 0.88 at T = 200); mean prompt 1,736–1,905 chars at every T; 122,384 total tokens vs ≥ 2,608,755
  at T = 200.
- Table 4 (Gemini-3-Flash): highest pass rate on InterCode CTF (54.2% vs ≤ 46.4%), τ-Bench Retail
  (58.3% vs ≤ 51.7%) and τ-Bench Airline (32.4% vs ≤ 28.1%), with the fewest total tokens on each.

Deviations of the Warehouse measurement (`bench/`) from Table 1 and the reference's
`data/warehouse_env.py`:

| Table 1, reference | `bench/` | Reason |
| --- | --- | --- |
| event #1 is O_0, shown once (core:205) | event #1 is the run's first user message, which P holds, so every pi-state prompt repeats it | `pi` starts a run from a user message, and O_t is the outcome of an assistant message (pi mapping) |
| the action is JSON in the reply text (core:63-94); each event's text names that format | the action is a native `report` tool call; each event's text names the tool | a_t is a native tool call (pi mapping) |
| a reply without an action is a no-op step and the episode continues (core:63-94) | a reply without a tool call ends the run; the events left count as wrong | a message without a tool call is the final step (pi mapping) |
| Gemini-3-Flash against other memory strategies | Qwen 4 35B-A3B at `xhigh` effort, against `pi`'s compaction | the measurement compares `pi` with and without pi-state |
| 500 shelves (the reference's README) | 12 shelves | the reference environment's default |
