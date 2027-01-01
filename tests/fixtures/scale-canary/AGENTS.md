# AGENTS.md — Scale Canary Governance

This domain-agnostic fixture models a multi-group cognitive repository with anchored rules, co-loaded planning personas, isolated execution workers, and a read-only upstream specification.

## Global Invariants

1. Every release candidate MUST satisfy [ADR-001](docs/adr/ADR-001-release-policy.md) before publication.
2. Temporary runtime artifacts MUST stay isolated under `work/evals` (and nested paths like `work/evals/sub/file.json`) per [ADR-002](docs/adr/ADR-002-storage-hygiene.md).
3. All outbound notifications MUST conform to the synced [upstream contract](specs/upstream-contract.md) without modifying that file locally.
4. Operational orchestration follows [pipeline](workflows/pipeline.md), delegating planning to [planner](core/planner.md) and verification to [reviewer](core/reviewer.md).
5. Failure escalation routes through [triage](playbooks/triage.md) and [recovery](playbooks/recovery.md), parameterized by [policy](config/policy.json).
