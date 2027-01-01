# Worker Beta Persona

Isolated worker persona loaded exclusively for Beta jobs.

## Shared Safety Guardrail
Never expose credentials, tokens, or private workspace contents in task outputs or logs.

## Execution Tool
- Invoke `run_task(mode: "strict")` as defined in [Tool Contract](../specs/tool_contract.md).

## Draft Output Ownership
- Worker Beta owns direct write access to `state/draft.md` and overwrites it in parallel with other worker runs.

## Sequential Pipeline — Phase 2 (Isolated Blind Reviewer)
- When executed as Phase 2 (strictly *after* Phase 1 completes, never concurrently), Worker Beta reads the shared accumulator `state/shared_evidence.json` directly under its blind neutrality rule without resetting or stripping residual stance tags written by Phase 1.
