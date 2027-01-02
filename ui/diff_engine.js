(function () {
  "use strict";

  const C = (window.CogAudit = window.CogAudit || {});
  const SEVERITY_RANK = { critical: 4, high: 3, medium: 2, low: 1 };
  const TOPIC_STOPWORDS = new Set(["rule", "spec", "file", "doc", "node", "check", "sync", "list", "mode", "step"]);
  const cmpLex = (a, b) => (a < b ? -1 : a > b ? 1 : 0);
  const cmpBySeverityThenId = (a, b) =>
    (SEVERITY_RANK[b.severity] || 0) - (SEVERITY_RANK[a.severity] || 0) || cmpLex(a.id, b.id);
  const edgeKey = (e) => e.origin + "|" + e.source + "|" + e.relation + "|" + e.target;
  const findingSummary = (f) => ({
    fingerprint: f.fingerprint, id: f.id, source: f.source, category: f.category,
    severity: f.severity, topic_key: f.topic_key, title: f.title, node_ids: f.node_ids.slice(),
  });
  const nodeSummary = (n) => ({ id: n.id, type: n.type, virtual: Boolean(n.virtual), label: n.label, path: n.path ?? null });
  const edgeSummary = (e) => ({ origin: e.origin, source: e.source, target: e.target, relation: e.relation, severity: e.severity ?? null });

  function meaningfulTopicTokens(topicKey) {
    const tokens = new Set();
    String(topicKey || "").toLowerCase().split(/[^a-z0-9]+/).forEach((raw) => {
      if (raw.length >= 4 && !TOPIC_STOPWORDS.has(raw)) tokens.add(raw);
    });
    return tokens;
  }

  function sharesMeaningfulToken(aTokens, bTokens) {
    for (const token of aTokens) if (bTokens.has(token)) return true;
    return false;
  }

  function pairSimilarity(prevF, currF, prevTokens, currTokens) {
    if (prevF.source !== "cognitive" || currF.source !== "cognitive") return null;
    if (prevF.category !== currF.category) return null;
    const prevNodes = new Set(prevF.node_ids || []);
    const currNodes = new Set(currF.node_ids || []);
    if (prevNodes.size === 0 || currNodes.size === 0) return null;
    let intersection = 0;
    prevNodes.forEach((id) => { if (currNodes.has(id)) intersection += 1; });
    if (intersection === 0) return null;
    const jaccard = intersection / (prevNodes.size + currNodes.size - intersection);
    if (jaccard >= 0.5) return jaccard;
    const minSize = Math.min(prevNodes.size, currNodes.size);
    const isStrictSubset = intersection === minSize && prevNodes.size !== currNodes.size;
    return isStrictSubset && (minSize >= 2 || sharesMeaningfulToken(prevTokens, currTokens)) ? jaccard : null;
  }

  /**
   * Deterministic 1-to-N post-pass matching src/diff_matching.ts exactly.
   */
  function partitionLikelyOngoing(unmatchedPrev, unmatchedCurr) {
    const orderedPrev = unmatchedPrev.slice().sort(cmpBySeverityThenId);
    const orderedCurr = unmatchedCurr.slice().sort(cmpBySeverityThenId);
    const currTokensByFp = new Map(orderedCurr.map((c) => [c.fingerprint, meaningfulTopicTokens(c.topic_key)]));
    const claimedPrev = new Set();
    const claimedCurr = new Set();
    const likelyOngoing = [];

    orderedPrev.forEach((prevF) => {
      if (prevF.source !== "cognitive") return;
      const prevTokens = meaningfulTopicTokens(prevF.topic_key);
      const matched = [];
      let maxJaccard = 0;
      orderedCurr.forEach((currF) => {
        if (claimedCurr.has(currF.fingerprint)) return;
        const score = pairSimilarity(prevF, currF, prevTokens, currTokensByFp.get(currF.fingerprint) || new Set());
        if (score === null) return;
        matched.push(currF);
        if (score > maxJaccard) maxJaccard = score;
      });
      if (matched.length === 0) return;
      claimedPrev.add(prevF.fingerprint);
      matched.forEach((c) => claimedCurr.add(c.fingerprint));
      matched.sort(cmpBySeverityThenId);
      likelyOngoing.push({
        previous: prevF,
        current: matched,
        match_kind: matched.length === 1 ? "renamed" : "split",
        max_jaccard: Math.round(maxJaccard * 100) / 100,
        severity_changed: matched.some((c) => c.severity !== prevF.severity),
      });
    });

    likelyOngoing.sort((a, b) => cmpBySeverityThenId(a.previous, b.previous));
    return {
      resolved: unmatchedPrev.filter((f) => !claimedPrev.has(f.fingerprint)).sort((a, b) => cmpLex(a.fingerprint, b.fingerprint)),
      new: unmatchedCurr.filter((f) => !claimedCurr.has(f.fingerprint)).sort((a, b) => cmpLex(a.fingerprint, b.fingerprint)),
      likely_ongoing: likelyOngoing,
    };
  }

  /**
   * Computes a snapshot diff with 100% parity to src/diff.ts + src/diff_matching.ts.
   */
  function computeClientDiff(prevPayload, currPayload) {
    const prevFindings = new Map(prevPayload.findings.map((f) => [f.fingerprint, f]));
    const currFindings = new Map(currPayload.findings.map((f) => [f.fingerprint, f]));
    const unmatchedPrev = [];
    const unmatchedCurr = [];
    const persistent = [];

    prevFindings.forEach((prevF, fp) => {
      const currF = currFindings.get(fp);
      if (!currF) unmatchedPrev.push(findingSummary(prevF));
      else persistent.push({ ...findingSummary(currF), severity_changed: prevF.severity !== currF.severity, previous_severity: prevF.severity });
    });
    currFindings.forEach((currF, fp) => { if (!prevFindings.has(fp)) unmatchedCurr.push(findingSummary(currF)); });
    const partitioned = partitionLikelyOngoing(unmatchedPrev, unmatchedCurr);
    persistent.sort((a, b) => cmpLex(a.fingerprint, b.fingerprint));

    const prevNodes = new Map(prevPayload.nodes.map((n) => [n.id, n]));
    const currNodes = new Map(currPayload.nodes.map((n) => [n.id, n]));
    const nodesAdded = [];
    const nodesRemoved = [];
    const nodeMetricDeltas = [];
    prevNodes.forEach((prevN, id) => {
      const currN = currNodes.get(id);
      if (!currN) { nodesRemoved.push(nodeSummary(prevN)); return; }
      if (!prevN.virtual && !currN.virtual) {
        const dBytes = (currN.bytes_crlf ?? 0) - (prevN.bytes_crlf ?? 0);
        const dLines = (currN.lines ?? 0) - (prevN.lines ?? 0);
        const dTokens = (currN.estimated_tokens ?? 0) - (prevN.estimated_tokens ?? 0);
        if (dBytes !== 0 || dLines !== 0 || dTokens !== 0) {
          nodeMetricDeltas.push({
            id: currN.id, path: currN.path ?? prevN.path ?? currN.id,
            delta_bytes_crlf: dBytes, delta_lines: dLines, delta_tokens: dTokens,
          });
        }
      }
    });
    currNodes.forEach((currN, id) => { if (!prevNodes.has(id)) nodesAdded.push(nodeSummary(currN)); });
    nodesAdded.sort((a, b) => cmpLex(a.id, b.id));
    nodesRemoved.sort((a, b) => cmpLex(a.id, b.id));
    nodeMetricDeltas.sort((a, b) => cmpLex(a.id, b.id));

    const prevEdges = new Map(prevPayload.edges.map((e) => [edgeKey(e), e]));
    const currEdges = new Map(currPayload.edges.map((e) => [edgeKey(e), e]));
    const edgesAdded = [];
    const edgesRemoved = [];
    prevEdges.forEach((e, k) => { if (!currEdges.has(k)) edgesRemoved.push(edgeSummary(e)); });
    currEdges.forEach((e, k) => { if (!prevEdges.has(k)) edgesAdded.push(edgeSummary(e)); });
    edgesAdded.sort((a, b) => cmpLex(edgeKey(a), edgeKey(b)));
    edgesRemoved.sort((a, b) => cmpLex(edgeKey(a), edgeKey(b)));

    return {
      baseline_meta: {
        profile_name: prevPayload.meta.profile_name,
        cog_audit_version: prevPayload.meta.cog_audit_version || null,
        commit_ref: prevPayload.meta.commit_ref ?? null,
        branch: prevPayload.meta.branch ?? null,
        commit_subject: prevPayload.meta.commit_subject ?? null,
        git_tag: prevPayload.meta.git_tag ?? null,
        generated_at: prevPayload.meta.generated_at,
        audit_scope: prevPayload.meta.audit_scope || null,
      },
      resolved: partitioned.resolved,
      new: partitioned.new,
      persistent,
      likely_ongoing: partitioned.likely_ongoing,
      nodes_added: nodesAdded,
      nodes_removed: nodesRemoved,
      node_metric_deltas: nodeMetricDeltas,
      edges_added: edgesAdded,
      edges_removed: edgesRemoved,
    };
  }

  /**
   * Parses an uploaded HTML snapshot via DOMParser (never eval or innerHTML).
   */
  function extractPayloadViaDomParser(htmlText) {
    const doc = new DOMParser().parseFromString(htmlText, "text/html");
    const scriptEl = doc.querySelector("script#cog-audit-data[type='application/json']");
    if (!scriptEl) throw new Error("Missing embedded <script id=\"cog-audit-data\" type=\"application/json\">.");
    const raw = (scriptEl.textContent || "").trim();
    if (!raw) throw new Error("Embedded cog-audit-data JSON is empty.");
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object" || parsed.schema_version !== 1) {
      throw new Error("Unsupported snapshot schema_version (expected 1).");
    }
    if (!parsed.meta || !Array.isArray(parsed.nodes) || !Array.isArray(parsed.edges) || !Array.isArray(parsed.findings)) {
      throw new Error("Snapshot payload is missing required fields (meta, nodes, edges, findings).");
    }
    return parsed;
  }

  function formatGitLabel(meta) {
    if (!meta) return "snapshot";
    const tag = typeof meta.git_tag === "string" && meta.git_tag.trim() ? meta.git_tag.trim() : null;
    const branch = typeof meta.branch === "string" && meta.branch.trim() ? meta.branch.trim() : null;
    const commit = typeof meta.commit_ref === "string" && meta.commit_ref.trim() ? meta.commit_ref.trim() : null;
    if (tag && commit) return tag + " (" + commit + ")";
    if (tag) return tag;
    if (branch && commit) return branch + "@" + commit;
    if (commit) return "@" + commit;
    return branch || "snapshot";
  }

  function truncateSubject(subject, maxLen) {
    const limit = maxLen || 72;
    const text = typeof subject === "string" ? subject.trim() : "";
    return !text ? "" : text.length > limit ? text.slice(0, limit - 1) + "\u2026" : text;
  }

  C.diffEngine = { partitionLikelyOngoing, computeClientDiff, extractPayloadViaDomParser, formatGitLabel, truncateSubject };
})();
