# ADR-002: Storage Hygiene

- **Status:** Accepted
- **Scope:** Ephemeral evaluation outputs and handoff files.

## Decision

Evaluation scripts write temporary artifacts to the directory `work/evals` and subdirectories such as `work/evals/` or `work/evals/sub/file.json`. Because those paths are ephemeral and excluded from version control, governance documents may cite them as runtime locations without treating them as missing repository source files.

## Cross-References

- Root governance: [AGENTS.md](../../AGENTS.md)
- Collector handoff: [collector](../../workers/collector.md)
- Recovery procedure: [recovery](../../playbooks/recovery.md)
