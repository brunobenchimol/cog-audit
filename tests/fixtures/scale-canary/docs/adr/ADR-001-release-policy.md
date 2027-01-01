# ADR-001: Release Policy

- **Status:** Accepted
- **Scope:** All control-plane and execution-worker components.

## Decision

All publication actions require an explicit sign-off record from [reviewer](../../core/reviewer.md) after [planner](../../core/planner.md) drafts the release plan. Direct automated publishing without a recorded review decision is strictly prohibited across every execution worker, including [publisher](../../workers/publisher.md).

## Traceability

- Orchestration entry: [pipeline](../../workflows/pipeline.md)
- Policy thresholds: [policy](../../config/policy.json)
- Storage boundaries: [ADR-002](ADR-002-storage-hygiene.md)
