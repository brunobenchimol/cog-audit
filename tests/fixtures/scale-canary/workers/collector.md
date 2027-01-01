# Collector Worker (Phase 1)

Isolated execution worker invoked exclusively during Phase 1 of [pipeline](../workflows/pipeline.md).

## Responsibilities

1. Gather candidate artifacts and validate metadata against [policy](../config/policy.json).
2. Write the Phase 1 output payload to `runtime/handoff.json`, setting `stage: "collected"`.
3. Store optional diagnostic dumps in `work/evals/` without committing them.
4. Terminate cleanly before Phase 2 starts; never invoke [publisher](publisher.md) directly.
