# Execution Pipeline Workflow

This workflow coordinates sequential stages across isolated execution workers.

## Phase 1: Collection

1. Invoke [collector](../workers/collector.md) to assemble candidate records.
2. Phase 1 writes the intermediate state snapshot to `runtime/handoff.json`.
3. Optional diagnostic logs are emitted to `work/evals/sub/file.json`.

## Phase 2: Publication & Notification

1. Wait for Phase 1 to complete, then invoke [publisher](../workers/publisher.md).
2. Phase 2 reads `runtime/handoff.json` and updates its status marker in place.
3. Dispatch summary alerts via [notifier](../workers/notifier.md) following the [upstream contract](../specs/upstream-contract.md).

## Supervision

- Planning guidance: [planner](../core/planner.md)
- Review gate: [reviewer](../core/reviewer.md)
- Incident fallback: [triage](../playbooks/triage.md) and [recovery](../playbooks/recovery.md)
