# Recovery Playbook

Operational playbook co-loaded with [pipeline](../workflows/pipeline.md) and [triage](triage.md).

## Steps

1. Quarantine the failing run snapshot under `work/evals` per [ADR-002](../docs/adr/ADR-002-storage-hygiene.md).
2. Restore the previous verified baseline and re-run [collector](../workers/collector.md) before retrying Phase 2.
3. Require fresh confirmation from [planner](../core/planner.md) and [reviewer](../core/reviewer.md) before invoking [publisher](../workers/publisher.md) again.
4. Record the incident summary according to [policy](../config/policy.json).
