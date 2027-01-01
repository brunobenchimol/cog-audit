# Upstream Notification Contract (Read-Only)

This specification is synchronized from an upstream schema repository and MUST NOT be edited directly in this workspace.

## Envelope v2

Every outbound notification payload MUST use the versioned v2 envelope:

- `schema_version`: literal string `"2.0"`
- `event_id`: UUID v4 string
- `severity`: `"info" | "warning" | "critical"`
- `payload`: structured object containing `summary` and `correlation_id`

Flat legacy payloads without `schema_version` are deprecated and rejected by downstream consumers.

## References

- Root rules: [AGENTS.md](../AGENTS.md)
- Consumer worker: [notifier](../workers/notifier.md)
