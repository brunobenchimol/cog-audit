import type { DiffFindingSummary } from "./diff.ts";
import type { Severity } from "./schema_profile.ts";

/**
 * Deterministic 1-to-N pairing heuristic for unmatched cognitive findings that
 * persisted across snapshots under a renamed `topic_key` or split across cards.
 * Source of truth: .agents/spec/001-core-pipeline-and-schemas.md (Section 8.2).
 */

export interface LikelyOngoingMatch {
  previous: DiffFindingSummary;
  current: DiffFindingSummary[];
  match_kind: "renamed" | "split";
  max_jaccard: number;
  severity_changed: boolean;
}

export interface LikelyOngoingPartition {
  resolved: DiffFindingSummary[];
  new: DiffFindingSummary[];
  likely_ongoing: LikelyOngoingMatch[];
}

const SEVERITY_RANK: Record<Severity, number> = {
  critical: 4,
  high: 3,
  medium: 2,
  low: 1,
};

const TOPIC_STOPWORDS = new Set([
  "rule",
  "spec",
  "file",
  "doc",
  "node",
  "check",
  "sync",
  "list",
  "mode",
  "step",
]);

const cmpLex = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

const cmpBySeverityThenId = (a: DiffFindingSummary, b: DiffFindingSummary): number =>
  SEVERITY_RANK[b.severity] - SEVERITY_RANK[a.severity] || cmpLex(a.id, b.id);

function meaningfulTopicTokens(topicKey: string): Set<string> {
  const tokens = new Set<string>();
  for (const raw of topicKey.toLowerCase().split(/[^a-z0-9]+/)) {
    if (raw.length >= 4 && !TOPIC_STOPWORDS.has(raw)) {
      tokens.add(raw);
    }
  }
  return tokens;
}

function sharesMeaningfulToken(aTokens: ReadonlySet<string>, bTokens: ReadonlySet<string>): boolean {
  for (const token of aTokens) {
    if (bTokens.has(token)) return true;
  }
  return false;
}

function pairSimilarity(
  prevF: DiffFindingSummary,
  currF: DiffFindingSummary,
  prevTokens: ReadonlySet<string>,
  currTokens: ReadonlySet<string>,
): number | null {
  if (prevF.source !== "cognitive" || currF.source !== "cognitive") return null;
  if (prevF.category !== currF.category) return null;

  const prevNodes = new Set(prevF.node_ids);
  const currNodes = new Set(currF.node_ids);
  if (prevNodes.size === 0 || currNodes.size === 0) return null;

  let intersection = 0;
  for (const id of prevNodes) {
    if (currNodes.has(id)) intersection += 1;
  }
  if (intersection === 0) return null;

  const union = prevNodes.size + currNodes.size - intersection;
  const jaccard = intersection / union;
  if (jaccard >= 0.5) return jaccard;

  const minSize = Math.min(prevNodes.size, currNodes.size);
  const isStrictSubset = intersection === minSize && prevNodes.size !== currNodes.size;
  if (isStrictSubset && (minSize >= 2 || sharesMeaningfulToken(prevTokens, currTokens))) {
    return jaccard;
  }

  return null;
}

/**
 * Runs a deterministic 1-to-N post-pass over unmatched cognitive findings,
 * moving paired entries out of `resolved` and `new` into `likely_ongoing`.
 */
export function partitionLikelyOngoing(
  unmatchedPrev: readonly DiffFindingSummary[],
  unmatchedCurr: readonly DiffFindingSummary[],
): LikelyOngoingPartition {
  const orderedPrev = [...unmatchedPrev].sort(cmpBySeverityThenId);
  const orderedCurr = [...unmatchedCurr].sort(cmpBySeverityThenId);
  const currTokensByFp = new Map<string, Set<string>>();
  for (const currF of orderedCurr) {
    currTokensByFp.set(currF.fingerprint, meaningfulTopicTokens(currF.topic_key));
  }

  const claimedPrev = new Set<string>();
  const claimedCurr = new Set<string>();
  const likelyOngoing: LikelyOngoingMatch[] = [];

  for (const prevF of orderedPrev) {
    if (prevF.source !== "cognitive") continue;
    const prevTokens = meaningfulTopicTokens(prevF.topic_key);
    const matched: DiffFindingSummary[] = [];
    let maxJaccard = 0;

    for (const currF of orderedCurr) {
      if (claimedCurr.has(currF.fingerprint)) continue;
      const currTokens = currTokensByFp.get(currF.fingerprint) ?? new Set<string>();
      const score = pairSimilarity(prevF, currF, prevTokens, currTokens);
      if (score === null) continue;
      matched.push(currF);
      if (score > maxJaccard) maxJaccard = score;
    }

    if (matched.length === 0) continue;

    claimedPrev.add(prevF.fingerprint);
    for (const c of matched) claimedCurr.add(c.fingerprint);

    matched.sort(cmpBySeverityThenId);
    likelyOngoing.push({
      previous: prevF,
      current: matched,
      match_kind: matched.length === 1 ? "renamed" : "split",
      max_jaccard: Math.round(maxJaccard * 100) / 100,
      severity_changed: matched.some((c) => c.severity !== prevF.severity),
    });
  }

  likelyOngoing.sort((a, b) => cmpBySeverityThenId(a.previous, b.previous));

  return {
    resolved: unmatchedPrev
      .filter((f) => !claimedPrev.has(f.fingerprint))
      .sort((a, b) => cmpLex(a.fingerprint, b.fingerprint)),
    new: unmatchedCurr
      .filter((f) => !claimedCurr.has(f.fingerprint))
      .sort((a, b) => cmpLex(a.fingerprint, b.fingerprint)),
    likely_ongoing: likelyOngoing,
  };
}
