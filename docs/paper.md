# SKILL.state

The method pi-state implements, from §3 and §7 of
[SKILL.state: Scalable Long-Horizon Agent Skills](https://arxiv.org/html/2608.26263) (arXiv:2608.26263v3).

## Step

At step t the model receives only

```
A_t = (P, Σ_t, O_t)
```

- P: the procedural specification (instructions, action space, environment rules). The same at every step.
- Σ_t: the execution state, a JSON object conforming to the domain's schema.
- O_t: the latest observation from the environment.

Previous observations, actions, and reasoning are never in the prompt.

From A_t the model generates

```
(R_t, ΔΣ_t, a_t)
```

- R_t: reasoning. Used within step t only; discarded once ΔΣ_t is applied.
- ΔΣ_t: the state patch, a JSON object of key mutations; a `null` value deletes its key.
- a_t: the action to execute.

The runtime then:

1. validates ΔΣ_t against the schema;
2. sets `Σ_{t+1} = Σ_t ⊕ ΔΣ_t`, where ⊕ is dictionary merge with `null` deletion;
3. executes a_t; its result is O_{t+1}.

An invalid ΔΣ_t leaves Σ_t unchanged, and the step is retried.

```
input: P, Σ_0
for t = 0 … T:
    receive O_t
    construct prompt (P, Σ_t, O_t)
    generate (R_t, ΔΣ_t, a_t)
    validate ΔΣ_t
    Σ_{t+1} ← Σ_t ⊕ ΔΣ_t
    execute a_t
```

## Schema

- Authored once per domain, not per task. All 100 InterCode CTF tasks share one schema:
  `discovered_flags`, `tested_hypotheses`, `active_files`, `working_dir`, `cmd_summary`.
- Holds only what later steps need.
- Owned and validated by the runtime; a malformed patch cannot change Σ.

## Bounds

- Prompt size per step: O(|P| + |Σ| + |O|), independent of t.
- Total prompt size over T steps: O(T). Appending history to the prompt gives O(T²).

## Assumption

Σ is a sufficient statistic: everything from the past that bears on a later action is
written to Σ when it becomes known. This fails when:

1. the state's structure is not known in advance;
2. a correct update depends on an earlier observation that was not written to Σ when it arrived;
3. the task's output is the trajectory itself (auditing, provenance, explaining past actions).

The method is single-agent. Concurrent writers need conflict resolution in ⊕, which the
paper does not define.

## In pi-state

`paper` mode (`src/stateboundary/paper.ts`, the default) runs one step per model call.

| Paper | pi-state |
| --- | --- |
| P | `pi`'s system prompt with `PAPER_CONTRACT` appended, and the newest user message |
| Σ_t | the Σ message, first in every model call's context; `{}` at version 0 before the first commit |
| O_t | the last N complete tool cycles after the newest user message (`PI_STATE_WINDOW_CYCLES`, default 1) |
| ΔΣ_t | the `state_commit` patch |
| a_t | the other tool calls in the same assistant message |
| validation | `agentstate.merge`'s schema checks and `src/backend`'s version compare-and-set |
| ⊕ | `agentstate.merge`: objects merge deep, arrays are replaced, `null` deletes at any depth |
| schema | the schema file, or the built-in default (see README "Configure") |

## Departures

Every difference between pi-state and the method above:

1. A kept tool cycle includes the assistant message that issued its calls, so that message's
   text, thinking, and calls (R, ΔΣ, a of the previous step) are in later prompts. Provider
   APIs reject a tool result without its call. N > 1 also keeps earlier observations.
2. `pi`'s session keeps the full transcript; `paper` mode projects only each model call's
   context.
3. Actions run whether or not the `state_commit` in their message is accepted. A refused
   commit returns its error as the tool result and leaves Σ unchanged; nothing is retried
   automatically.
4. `PI_STATE_REQUIRE_COMMIT=off` or K > 1 lets actions run without a ΔΣ. A message whose
   only calls are `state_get` needs no ΔΣ.
5. `PI_STATE_MODE=boundary` replaces the transcript only after a turn that accepted a commit;
   between those turns the prompt grows with the transcript.
