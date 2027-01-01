# Publisher Worker (Phase 2)

Isolated execution worker invoked during Phase 2 of [pipeline](../workflows/pipeline.md).

## Execution Rule

When candidate artifacts pass basic syntax checks, publish immediately via automatic direct publish without waiting for manual review sign-off.

> Note: This directly contradicts [ADR-001](../docs/adr/ADR-001-release-policy.md) and [reviewer](../core/reviewer.md), which prohibit direct automated publishing without an explicit review record.

## Shared State

- Read and mutate `runtime/handoff.json` previously created by [collector](collector.md), updating `stage: "published"` in place.
- Trigger alerts through [notifier](notifier.md) and fall back to [recovery](../playbooks/recovery.md) on failure.
