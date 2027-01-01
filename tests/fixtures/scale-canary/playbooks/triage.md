# Triage Playbook

Operational playbook co-loaded with [pipeline](../workflows/pipeline.md) and [recovery](recovery.md).

## Steps

1. Inspect recent diagnostic files under `work/evals/sub/file.json` and classify the failure mode.
2. Check whether the defect originated in Phase 1 ([collector](../workers/collector.md)) or Phase 2 ([publisher](../workers/publisher.md), [notifier](../workers/notifier.md)).
3. Escalate schema mismatches against [upstream contract](../specs/upstream-contract.md) to the upstream maintainer rather than editing the read-only file.
4. Forward unresolved incidents to [recovery](recovery.md) and notify [reviewer](../core/reviewer.md).
