# AGENTS.md — Canary Governance

This file is the root anchor for the synthetic canary multi-agent repository.

## Mandatory Startup Protocol
1. Load the workspace manifest before executing any task.
2. Verify that required environment flags are set before running worker jobs.
3. Read [Bootstrap Playbook](playbooks/bootstrap.md) and follow [Tool Contract](specs/tool_contract.md).

## Write Isolation Invariant
- Workers MUST NEVER write directly to `state/final_decision.md`.
- Only the final aggregator stage may publish `state/final_decision.md` after review.

## Sequential Phase Quarantine
- In the sequential two-phase review pipeline, Phase 2 (Blind Reviewer) MUST operate under strict neutrality and isolation from Phase 1's preliminary stance tags, draft rankings, or filtered exclusions.

## Release Requirement
- Every release must execute the mandatory rollback checklist before promotion to production.

## Active Personas
- [Worker Alpha](personas/worker_alpha.md)
- [Worker Beta](personas/worker_beta.md)
