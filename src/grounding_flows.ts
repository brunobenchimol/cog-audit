import * as fs from "node:fs";
import * as path from "node:path";
import type { Skeleton } from "./collector.ts";
import {
  checkEvidencePathSafe,
  verifyEvidenceOnDisk,
  type VerifiedEvidence,
} from "./grounding_evidence.ts";
import {
  MAX_FLOWS_ERRORS,
  validateFlows,
  type ExecutionFlow,
  type FlowStep,
  type FlowsDocument,
} from "./schema_flows.ts";
import type { ValidationDiagnostic } from "./schema_profile.ts";

/**
 * Stage 3a deterministic execution-flow grounding (Schema E).
 * Source of truth: .agents/spec/006-execution-flows-and-multi-subagent-orchestration.md (§4.1).
 */

export interface FlowsGroundingSummary {
  verified: number;
  auto_shifted: number;
  unverified: number;
  pruned: number;
}

export interface GroundedFlowStep extends Omit<FlowStep, "routing_evidence"> {
  routing_evidence: VerifiedEvidence[];
}

export interface GroundedExecutionFlow extends Omit<ExecutionFlow, "steps"> {
  steps: GroundedFlowStep[];
}

export interface GroundFlowsResult {
  execution_flows?: GroundedExecutionFlow[];
  flows_summary?: string;
  flows_grounding?: FlowsGroundingSummary;
  diagnostics: ValidationDiagnostic[];
}

function addDiag(
  diags: ValidationDiagnostic[],
  code: string,
  json_path: string,
  message: string,
): void {
  if (diags.length < MAX_FLOWS_ERRORS) {
    diags.push({ code, json_path, message });
  }
}

function checkReferentialIntegrity(
  skeleton: Skeleton,
  flowsDoc: FlowsDocument,
  validFindingIds: ReadonlySet<string>,
  canonicalRepoRoot: string,
): ValidationDiagnostic[] {
  const diags: ValidationDiagnostic[] = [];
  const skeletonNodeIds = new Set(skeleton.nodes.map((n) => n.id));
  const skeletonPaths = new Set(skeleton.nodes.map((n) => n.path));

  for (let i = 0; i < flowsDoc.flows.length; i++) {
    const flow = flowsDoc.flows[i];
    if (!flow) continue;
    const flowPath = `$.flows[${i}]`;

    if (!skeletonNodeIds.has(flow.entry_node_id)) {
      addDiag(
        diags,
        "INVALID_NODE_REF",
        `${flowPath}.entry_node_id`,
        `Flow entry_node_id '${flow.entry_node_id}' does not exist in skeleton.nodes.`,
      );
    }

    for (let j = 0; j < flow.steps.length; j++) {
      const step = flow.steps[j];
      if (!step) continue;
      const stepPath = `${flowPath}.steps[${j}]`;

      if (!skeletonNodeIds.has(step.actor_node_id)) {
        addDiag(
          diags,
          "INVALID_NODE_REF",
          `${stepPath}.actor_node_id`,
          `Step actor_node_id '${step.actor_node_id}' does not exist in skeleton.nodes.`,
        );
      }

      if (step.loads_node_ids) {
        for (let k = 0; k < step.loads_node_ids.length; k++) {
          const loadId = step.loads_node_ids[k];
          if (loadId && !skeletonNodeIds.has(loadId)) {
            addDiag(
              diags,
              "INVALID_NODE_REF",
              `${stepPath}.loads_node_ids[${k}]`,
              `Step loads_node_ids entry '${loadId}' does not exist in skeleton.nodes.`,
            );
          }
        }
      }

      if (step.related_finding_ids) {
        for (let k = 0; k < step.related_finding_ids.length; k++) {
          const fid = step.related_finding_ids[k];
          if (fid && !validFindingIds.has(fid)) {
            addDiag(
              diags,
              "INVALID_FINDING_REF",
              `${stepPath}.related_finding_ids[${k}]`,
              `Step related_finding_ids entry '${fid}' does not exist in effective findings.`,
            );
          }
        }
      }

      for (let k = 0; k < step.routing_evidence.length; k++) {
        const ev = step.routing_evidence[k];
        if (!ev) continue;
        const pathError = checkEvidencePathSafe(ev.path, skeletonPaths, canonicalRepoRoot);
        if (pathError) {
          addDiag(diags, "UNKNOWN_EVIDENCE_PATH", `${stepPath}.routing_evidence[${k}].path`, pathError);
        }
      }
    }
  }

  return diags.slice(0, MAX_FLOWS_ERRORS);
}

/**
 * Validates `flowsInput` against Schema E, enforces strict node/finding
 * referential integrity, verifies every `routing_evidence[]` entry against
 * disk, and returns separate `flows_grounding` metrics without contaminating
 * `meta.grounding_summary`.
 */
export function groundFlows(
  skeleton: Skeleton,
  flowsInput: unknown,
  validFindingIds: ReadonlySet<string>,
  repoRoot: string,
): GroundFlowsResult {
  const schemaDiags = validateFlows(flowsInput);
  if (schemaDiags.length > 0) {
    return { diagnostics: schemaDiags };
  }
  const flowsDoc = flowsInput as FlowsDocument;

  const resolvedRoot = path.resolve(repoRoot);
  let canonicalRepoRoot: string;
  try {
    canonicalRepoRoot = fs.realpathSync(resolvedRoot);
  } catch (err) {
    const message = err instanceof Error ? err.message : "Directory does not exist.";
    return {
      diagnostics: [
        {
          code: "REPO_ROOT_ERROR",
          json_path: "$",
          message: `Cannot access repository root '${resolvedRoot}': ${message}`,
        },
      ],
    };
  }

  const refDiags = checkReferentialIntegrity(skeleton, flowsDoc, validFindingIds, canonicalRepoRoot);
  if (refDiags.length > 0) {
    return { diagnostics: refDiags };
  }

  const fileLinesCache = new Map<string, string[] | null>();
  const summary: FlowsGroundingSummary = {
    verified: 0,
    auto_shifted: 0,
    unverified: 0,
    pruned: 0,
  };

  const executionFlows: GroundedExecutionFlow[] = flowsDoc.flows.map((flow) => ({
    ...flow,
    steps: flow.steps.map((step) => {
      const groundedEvidence = step.routing_evidence.map((ev) => {
        const checked = verifyEvidenceOnDisk(ev, fileLinesCache, canonicalRepoRoot);
        summary[checked.grounding_status] += 1;
        return checked;
      });
      return {
        ...step,
        routing_evidence: groundedEvidence,
      };
    }),
  }));

  return {
    execution_flows: executionFlows,
    flows_summary: flowsDoc.flows_summary,
    flows_grounding: summary,
    diagnostics: [],
  };
}
