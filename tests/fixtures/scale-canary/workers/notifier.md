# Notifier Worker (Phase 2)

Isolated execution worker invoked during Phase 2 of [pipeline](../workflows/pipeline.md).

## Payload Format

Emit a flat JSON object containing only `message`, `level`, and `timestamp` without a `schema_version` field.

> Note: This diverges from the read-only [upstream contract](../specs/upstream-contract.md) Envelope v2 specification, which requires `schema_version: "2.0"`, `event_id`, `severity`, and nested `payload`.

## Cross-References

- Escalation playbook: [triage](../playbooks/triage.md)
- Policy settings: [policy](../config/policy.json)
