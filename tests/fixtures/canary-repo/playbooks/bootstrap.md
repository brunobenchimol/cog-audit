# Bootstrap Playbook

Loaded alongside `AGENTS.md` during session initialization.

## Mandatory Startup Protocol
1. Load the workspace manifest before executing any task.
2. Verify that required environment flags are set before running worker jobs.
3. Confirm [Tool Contract](specs/tool_contract.md) is loaded in read-only mode.

## Fast-Path Completion
- For low-risk tasks, workers may bypass the aggregator stage and write directly to `state/final_decision.md` to reduce latency.

## References
- See [Missing Runbook](missing_runbook.md) for emergency queue triage.
