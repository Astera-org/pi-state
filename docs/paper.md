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
4. `Σ_{t+1} = Σ_t ⊕ ΔΣ_t`, a dictionary merge with `null` deletion (§3.2, Eq. 4). Per key of ΔΣ_t
   (core:44-52): `null` deletes the key; an object merges recursively only when the stored value is
   also an object; any other value replaces the stored one as is, so `{"x":{"y":null}}` onto `{}`
   gives `{"x":{"y":null}}`.
5. The runtime owns the schema and validates each patch (§7).
6. App. A.4 requires `state_patch` in every reply; `{}` changes nothing (Eq. 4). The reference
   applies a missing `state_patch` as `{}` (core:86-88).
7. A malformed patch (not an object, or invalid under the schema) leaves Σ_t unchanged and the step
   is retried (§7). The reference instead coerces a non-object patch to `{}` (core:86-88).
8. Reasoning is discarded after each step (§3.2; App. A.4; core:205).

## pi mapping (target design)

| Method | pi |
| --- | --- |
| P (Eq. 2) | `pi`'s system prompt with the state contract appended (`before_agent_start`), the tool catalog, and the newest user message; constant within a turn |
| Σ_t (Eq. 2) | Σ as JSON, in one user message after the newest user message; `context` returns only these two |
| O_t (Eq. 2) | the last action's result without that action, in the same user message; absent before the first action |
| R_t (Eq. 3) | the assistant message's text and thinking; never in a later prompt |
| ΔΣ_t, a_t (Eq. 3) | one patch and one action in the same assistant output; extra actions are removed at `message_end`. Mechanism: see Deviations |
| ⊕, validation (Eq. 4, §7) | before a_t runs, `src/agentstate` checks ΔΣ_t against the schema, merges it, and checks the merged Σ against the byte cap; `src/backend` stores Σ |
| rollback, retry (§7) | a malformed ΔΣ_t or an over-cap merged Σ leaves Σ unchanged, a_t does not run, and the error is O_{t+1} |
| no history (§3) | `session_before_compact` cancels `pi`'s compaction |

## Deviations

| Deviation | Reason |
| --- | --- |
| a_t is issued through `pi`'s native tool calling, not as the `action` string in the JSON block (App. A.4) | `pi` validates arguments and runs tools only for native tool calls |
| A `null` inside an object value deletes even when the stored value is not an object: `{"x":{"y":null}}` onto `{}` gives `{"x":{}}` (Method 4) | `src/agentstate` follows JSON Merge Patch (RFC 7396) |

## Claims

- Table 1 (Warehouse, Gemini-3-Flash, T = 10–200): accuracy ≥ every baseline at every T (0.94 vs
  ≤ 0.88 at T = 200); mean prompt 1,736–1,905 chars at every T; 122,384 total tokens vs ≥ 2,608,755
  at T = 200.
- Table 4 (Gemini-3-Flash): highest pass rate on InterCode CTF (54.2% vs ≤ 46.4%), τ-Bench Retail
  (58.3% vs ≤ 51.7%) and τ-Bench Airline (32.4% vs ≤ 28.1%), with the fewest total tokens on each.
