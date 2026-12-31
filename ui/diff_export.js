(function () {
  "use strict";

  const C = (window.CogAudit = window.CogAudit || {});
  const SEV_ORDER = ["critical", "high", "medium", "low"];
  const cmpLex = (a, b) => (a < b ? -1 : a > b ? 1 : 0);

  function edgeKey(e) {
    return e.origin + "|" + e.source + "|" + e.relation + "|" + e.target;
  }

  function findingSummary(f) {
    return {
      fingerprint: f.fingerprint,
      id: f.id,
      source: f.source,
      category: f.category,
      severity: f.severity,
      topic_key: f.topic_key,
      title: f.title,
      node_ids: f.node_ids.slice(),
    };
  }

  function nodeSummary(n) {
    return { id: n.id, type: n.type, virtual: Boolean(n.virtual), label: n.label, path: n.path ?? null };
  }

  function edgeSummary(e) {
    return { origin: e.origin, source: e.source, target: e.target, relation: e.relation, severity: e.severity ?? null };
  }

  /**
   * Computes a snapshot diff with 100% parity to `src/diff.ts`.
   */
  function computeClientDiff(prevPayload, currPayload) {
    const prevFindings = new Map(prevPayload.findings.map((f) => [f.fingerprint, f]));
    const currFindings = new Map(currPayload.findings.map((f) => [f.fingerprint, f]));
    const resolved = [];
    const added = [];
    const persistent = [];

    prevFindings.forEach((prevF, fp) => {
      const currF = currFindings.get(fp);
      if (!currF) {
        resolved.push(findingSummary(prevF));
      } else {
        persistent.push({
          ...findingSummary(currF),
          severity_changed: prevF.severity !== currF.severity,
          previous_severity: prevF.severity,
        });
      }
    });
    currFindings.forEach((currF, fp) => {
      if (!prevFindings.has(fp)) added.push(findingSummary(currF));
    });
    resolved.sort((a, b) => cmpLex(a.fingerprint, b.fingerprint));
    added.sort((a, b) => cmpLex(a.fingerprint, b.fingerprint));
    persistent.sort((a, b) => cmpLex(a.fingerprint, b.fingerprint));

    const prevNodes = new Map(prevPayload.nodes.map((n) => [n.id, n]));
    const currNodes = new Map(currPayload.nodes.map((n) => [n.id, n]));
    const nodesAdded = [];
    const nodesRemoved = [];
    const nodeMetricDeltas = [];

    prevNodes.forEach((prevN, id) => {
      const currN = currNodes.get(id);
      if (!currN) {
        nodesRemoved.push(nodeSummary(prevN));
        return;
      }
      if (!prevN.virtual && !currN.virtual) {
        const dBytes = (currN.bytes_crlf ?? 0) - (prevN.bytes_crlf ?? 0);
        const dLines = (currN.lines ?? 0) - (prevN.lines ?? 0);
        const dTokens = (currN.estimated_tokens ?? 0) - (prevN.estimated_tokens ?? 0);
        if (dBytes !== 0 || dLines !== 0 || dTokens !== 0) {
          nodeMetricDeltas.push({
            id: currN.id,
            path: currN.path ?? prevN.path ?? currN.id,
            delta_bytes_crlf: dBytes,
            delta_lines: dLines,
            delta_tokens: dTokens,
          });
        }
      }
    });
    currNodes.forEach((currN, id) => {
      if (!prevNodes.has(id)) nodesAdded.push(nodeSummary(currN));
    });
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
        commit_ref: prevPayload.meta.commit_ref ?? null,
        branch: prevPayload.meta.branch ?? null,
        generated_at: prevPayload.meta.generated_at,
      },
      resolved,
      new: added,
      persistent,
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
    if (!scriptEl) {
      throw new Error("Missing embedded <script id=\"cog-audit-data\" type=\"application/json\">.");
    }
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

  function fmtSigned(n, unit) {
    const prefix = n > 0 ? "+" : "";
    return prefix + n.toLocaleString("en-US") + (unit ? " " + unit : "");
  }

  function renderDiffTab() {
    const ui = C.ui;
    const esc = ui.esc;
    const root = document.getElementById("tab-diff");
    const diff = C.state.activeDiff;

    if (!diff) {
      root.innerHTML = "<div class=\"empty-panel\">" +
        "<p style=\"margin:0 0 12px\">No baseline snapshot loaded. Compare against any previous <code>cog-audit.html</code> file completely offline in your browser.</p>" +
        "<button id=\"btn-diff-load\" class=\"btn btn-primary\" type=\"button\">Load Previous cog-audit.html...</button>" +
        "</div>";
      document.getElementById("btn-diff-load").addEventListener("click", triggerCompareFilePicker);
      return;
    }

    const baseMeta = diff.baseline_meta;
    const currMeta = C.state.payload.meta;
    const clearBtn = C.state.clientDiffLoaded
      ? "<button id=\"btn-diff-clear\" class=\"btn btn-compact\" type=\"button\">Clear Comparison</button>"
      : "";

    const headerHtml = "<div class=\"inspector-card\" style=\"display:flex;justify-content:space-between;align-items:center;gap:8px;flex-wrap:wrap\">" +
      "<div style=\"font-size:12px\"><strong>Baseline:</strong> <code class=\"mono\">" + esc(baseMeta.commit_ref || "snapshot") + "</code> (" + esc(ui.fmtTimestamp(baseMeta.generated_at)) + ")" +
      " &rarr; <strong>Current:</strong> <code class=\"mono\">" + esc(currMeta.commit_ref || "snapshot") + "</code> (" + esc(ui.fmtTimestamp(currMeta.generated_at)) + ")</div>" +
      clearBtn + "</div>";

    const cardsHtml = "<div class=\"diff-cards\">" +
      "<div class=\"diff-stat\" style=\"background:var(--ok-bg)\"><div class=\"big\" style=\"color:var(--ok)\">" + diff.resolved.length + "</div><div class=\"lbl\">Resolved</div></div>" +
      "<div class=\"diff-stat\" style=\"background:var(--crit-bg)\"><div class=\"big\" style=\"color:var(--crit)\">" + diff.new.length + "</div><div class=\"lbl\">New</div></div>" +
      "<div class=\"diff-stat\" style=\"background:var(--slate-bg)\"><div class=\"big\">" + diff.persistent.length + "</div><div class=\"lbl\">Persistent</div></div>" +
      "</div>";

    const resolvedHtml = "<div class=\"diff-section\"><div class=\"insight-title\">Resolved Findings (" + diff.resolved.length + ")</div>" +
      (diff.resolved.length === 0 ? "<div class=\"meta-text\">None</div>"
        : "<div class=\"conn-list\">" + diff.resolved.map((f) =>
            "<div class=\"conn-item\" style=\"cursor:default\" title=\"" + esc(f.id + ": " + f.title) + "\"><span><strong class=\"mono\">" + esc(f.id) + "</strong> " + esc(f.title) + "</span>" +
            "<span class=\"badge b-resolved\">" + esc(f.severity.toUpperCase()) + "</span></div>"
          ).join("") + "</div>") + "</div>";

    const newHtml = "<div class=\"diff-section\"><div class=\"insight-title\">New Findings (" + diff.new.length + ")</div>" +
      (diff.new.length === 0 ? "<div class=\"meta-text\">None</div>"
        : "<div class=\"conn-list\">" + diff.new.map((f) =>
            "<button class=\"conn-item\" type=\"button\" data-diff-finding=\"" + esc(f.id) + "\" title=\"" + esc(f.id + ": " + f.title) + "\">" +
            "<span><strong class=\"mono\">" + esc(f.id) + "</strong> " + esc(f.title) + "</span>" +
            "<span class=\"badge b-" + esc(f.severity) + "\">" + esc(f.severity.toUpperCase()) + "</span></button>"
          ).join("") + "</div>") + "</div>";

    const persistHtml = "<div class=\"diff-section\"><div class=\"insight-title\">Persistent Findings (" + diff.persistent.length + ")</div>" +
      (diff.persistent.length === 0 ? "<div class=\"meta-text\">None</div>"
        : "<div class=\"conn-list\">" + diff.persistent.map((f) => {
            const sevTag = f.severity_changed
              ? "<span class=\"badge b-drift\">" + esc(f.previous_severity) + " &rarr; " + esc(f.severity) + "</span>"
              : "<span class=\"badge b-" + esc(f.severity) + "\">" + esc(f.severity.toUpperCase()) + "</span>";
            return "<button class=\"conn-item\" type=\"button\" data-diff-finding=\"" + esc(f.id) + "\" title=\"" + esc(f.id + ": " + f.title) + "\">" +
              "<span><strong class=\"mono\">" + esc(f.id) + "</strong> " + esc(f.title) + "</span>" + sevTag + "</button>";
          }).join("") + "</div>") + "</div>";

    const metricRows = diff.node_metric_deltas.map((m) =>
      "<tr><td class=\"mono cell-path\" title=\"" + esc(m.path) + "\">" + esc(m.path) + "</td>" +
      "<td class=\"num mono " + (m.delta_bytes_crlf > 0 ? "delta-pos" : m.delta_bytes_crlf < 0 ? "delta-neg" : "") + "\">" + fmtSigned(m.delta_bytes_crlf, "B") + "</td>" +
      "<td class=\"num mono\">" + fmtSigned(m.delta_lines, "") + "</td>" +
      "<td class=\"num mono\">" + fmtSigned(m.delta_tokens, "") + "</td></tr>"
    ).join("");

    const metricsHtml = "<div class=\"diff-section\"><div class=\"insight-title\">Node Metric Deltas (" + diff.node_metric_deltas.length + ")</div>" +
      (diff.node_metric_deltas.length === 0 ? "<div class=\"meta-text\">No concrete file byte/line changes.</div>"
        : "<div class=\"table-wrap\"><table class=\"data-table\"><thead><tr><th>File</th><th class=\"num\">Bytes (CRLF)</th><th class=\"num\">Lines</th><th class=\"num\">Tokens</th></tr></thead><tbody>" +
          metricRows + "</tbody></table></div>") +
      "<div class=\"insight-grid\" style=\"margin-top:8px\">" +
        "<div><div class=\"sub-label\">Nodes Added (" + diff.nodes_added.length + ")</div>" +
          (diff.nodes_added.length === 0 ? "<span class=\"meta-text\">None</span>" : diff.nodes_added.map((n) => "<div class=\"meta-text mono\" title=\"" + esc(n.label + (n.path ? " (" + n.path + ")" : "") + " [" + n.id + "]") + "\">+ " + esc(n.id) + "</div>").join("")) + "</div>" +
        "<div><div class=\"sub-label\">Nodes Removed (" + diff.nodes_removed.length + ")</div>" +
          (diff.nodes_removed.length === 0 ? "<span class=\"meta-text\">None</span>" : diff.nodes_removed.map((n) => "<div class=\"meta-text mono\" title=\"" + esc(n.label + (n.path ? " (" + n.path + ")" : "") + " [" + n.id + "]") + "\">&minus; " + esc(n.id) + "</div>").join("")) + "</div>" +
      "</div></div>";

    const mkEdgeLine = (sign, e) => "<div class=\"meta-text mono\" title=\"" + esc("[" + e.origin + "] " + e.source + " -> " + e.target + " (" + e.relation + ")") + "\">" + sign + " [" + esc(e.origin) + "] " + esc(e.source) + " &mdash;(" + esc(e.relation) + ")&rarr; " + esc(e.target) + "</div>";
    const topoHtml = "<div class=\"diff-section\"><div class=\"insight-title\">Topology Delta Summary</div>" +
      "<div class=\"sub-label\">Edges Added (" + diff.edges_added.length + ")</div>" +
      (diff.edges_added.length === 0 ? "<div class=\"meta-text\">None</div>" : diff.edges_added.map((e) => mkEdgeLine("+", e)).join("")) +
      "<div class=\"sub-label\" style=\"margin-top:6px\">Edges Removed (" + diff.edges_removed.length + ")</div>" +
      (diff.edges_removed.length === 0 ? "<div class=\"meta-text\">None</div>" : diff.edges_removed.map((e) => mkEdgeLine("&minus;", e)).join("")) +
      "</div>";

    root.innerHTML = headerHtml + cardsHtml + newHtml + resolvedHtml + persistHtml + metricsHtml + topoHtml;

    const clearEl = document.getElementById("btn-diff-clear");
    if (clearEl) {
      clearEl.addEventListener("click", () => {
        C.state.activeDiff = C.state.payload.diff || null;
        C.state.clientDiffLoaded = false;
        C.state.filters.diff = "all";
        ui.renderHeader(); ui.renderFindings(); renderDiffTab();
      });
    }
    root.querySelectorAll("[data-diff-finding]").forEach((btn) => {
      btn.addEventListener("click", () => ui.highlightFindingById(btn.getAttribute("data-diff-finding")));
    });
  }

  function triggerCompareFilePicker() {
    const input = document.getElementById("compare-file-input");
    input.value = "";
    input.click();
  }

  function handleCompareFile(file) {
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      try {
        const prevPayload = extractPayloadViaDomParser(String(reader.result || ""));
        C.state.activeDiff = computeClientDiff(prevPayload, C.state.payload);
        C.state.clientDiffLoaded = true;
        C.ui.renderHeader();
        C.ui.renderFindings();
        renderDiffTab();
        C.ui.switchTab("diff");
        C.ui.showToast("Loaded baseline comparison: " + file.name);
      } catch (err) {
        C.ui.showToast(err instanceof Error ? err.message : "Failed to parse baseline HTML.", true);
      }
    };
    reader.onerror = () => C.ui.showToast("Unable to read selected HTML file.", true);
    reader.readAsText(file, "utf-8");
  }

  function buildMarkdownReport() {
    const payload = C.state.payload;
    const meta = payload.meta;
    const gs = meta.grounding_summary;
    const counts = meta.counts;
    const trustText = gs.unverified > 0
      ? gs.unverified + " Unverified Evidence"
      : gs.auto_shifted > 0 ? "Grounded (" + gs.auto_shifted + " Auto-shifted)" : "100% Grounded";

    const lines = [
      "# Cognitive Audit Report \u2014 " + meta.profile_name + " (" + (meta.commit_ref || "snapshot") + ")",
      "",
      "- **Generated:** " + meta.generated_at,
      "- **Branch:** " + (meta.branch || "n/a"),
      "- **Report Language:** " + (meta.report_lang || "en-US"),
      "- **Grounding Trust:** " + trustText + " (verified: " + gs.verified + ", auto-shifted: " + gs.auto_shifted + ", unverified: " + gs.unverified + ")",
      "",
      "| Critical | High | Medium | Low | Deterministic | Cognitive |",
      "| ---: | ---: | ---: | ---: | ---: | ---: |",
      "| " + counts.critical + " | " + counts.high + " | " + counts.medium + " | " + counts.low + " | " + counts.deterministic + " | " + counts.cognitive + " |",
      "",
    ];

    if (C.state.activeDiff) {
      const d = C.state.activeDiff;
      lines.push("## Diff vs " + (d.baseline_meta.commit_ref || "baseline") + " (" + d.baseline_meta.generated_at + ")", "");
      lines.push("- **New:** " + d.new.length + " | **Resolved:** " + d.resolved.length + " | **Persistent:** " + d.persistent.length, "");
    }

    if (meta.audit_summary) {
      lines.push("## Executive Summary", "", meta.audit_summary, "");
    }

    let suppressed = 0;
    const activeFindings = payload.findings.filter((f) => {
      if (C.ui.getTriageStatus(f.fingerprint) === "False Positive") { suppressed += 1; return false; }
      return true;
    });

    SEV_ORDER.forEach((sev) => {
      const group = activeFindings.filter((f) => f.severity === sev);
      if (group.length === 0) return;
      lines.push("## " + sev.charAt(0).toUpperCase() + sev.slice(1) + " (" + group.length + ")", "");
      group.forEach((f) => {
        const triage = C.ui.getTriageStatus(f.fingerprint);
        const tag = triage === "Accepted Risk" || triage === "Fixed" ? " [" + triage + "]" : "";
        lines.push("### " + f.id + ": " + f.title + tag);
        lines.push("- **Category:** `" + f.category + "` | **Origin:** " + f.source + " | **Nodes:** " + f.node_ids.map((id) => "`" + id + "`").join(", "));
        if (f.read_only_warning) lines.push("- **Read-Only Guardrail:** Involves read-only synced spec(s).");
        lines.push("", f.summary, "");
        f.evidence.forEach((ev) => {
          const cite = ev.path + ":L" + ev.line_start + (ev.line_end !== ev.line_start ? "-L" + ev.line_end : "");
          const flag = ev.grounding_status === "unverified" ? " `[UNVERIFIED_EVIDENCE]`"
            : ev.grounding_status === "auto_shifted" && ev.original_lines ? " `(originally L" + ev.original_lines + ")`" : "";
          lines.push("- `" + cite + "`" + flag);
          lines.push("> " + ev.quote.replace(/\r?\n/g, "\n> "));
        });
        lines.push("", "**Recommendation:** " + f.recommendation, "");
      });
    });

    if (suppressed > 0) {
      lines.push("---", "", "*" + suppressed + " finding" + (suppressed === 1 ? "" : "s") + " suppressed as False Positive during local triage.*");
    }
    return lines.join("\n");
  }

  function triggerDownload(filename, content, mime) {
    const blob = new Blob([content], { type: mime });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 500);
  }

  function openMdModal(md) {
    const modal = document.getElementById("md-modal");
    const ta = document.getElementById("md-modal-textarea");
    ta.value = md;
    modal.hidden = false;
    ta.focus();
    ta.select();
  }

  function copyMarkdownReport() {
    const md = buildMarkdownReport();
    if (navigator.clipboard && typeof navigator.clipboard.writeText === "function") {
      navigator.clipboard.writeText(md).then(
        () => C.ui.showToast("Markdown report copied to clipboard."),
        () => openMdModal(md),
      );
      return;
    }
    openMdModal(md);
  }

  function downloadJsonSnapshot() {
    const meta = C.state.payload.meta;
    const out = Object.assign({}, C.state.payload);
    if (Object.keys(C.state.triage).length > 0) out.local_triage = C.state.triage;
    const fname = C.state.profileSlug + "-" + (meta.commit_ref || "snapshot") + ".json";
    triggerDownload(fname, JSON.stringify(out, null, 2), "application/json");
    C.ui.showToast("Downloaded " + fname);
  }

  function init() {
    document.getElementById("btn-compare-html").addEventListener("click", triggerCompareFilePicker);
    document.getElementById("compare-file-input").addEventListener("change", (e) => {
      handleCompareFile(e.target.files && e.target.files[0]);
    });
    document.getElementById("btn-copy-md").addEventListener("click", copyMarkdownReport);
    document.getElementById("btn-download-json").addEventListener("click", downloadJsonSnapshot);

    const modal = document.getElementById("md-modal");
    const ta = document.getElementById("md-modal-textarea");
    document.getElementById("btn-md-close").addEventListener("click", () => { modal.hidden = true; });
    modal.addEventListener("click", (e) => { if (e.target === modal) modal.hidden = true; });
    document.getElementById("btn-md-select").addEventListener("click", () => { ta.focus(); ta.select(); });
    document.getElementById("btn-md-download").addEventListener("click", () => {
      const fname = C.state.profileSlug + "-" + (C.state.payload.meta.commit_ref || "report") + ".md";
      triggerDownload(fname, ta.value, "text/markdown;charset=utf-8");
    });

    renderDiffTab();
  }

  C.diffExport = { init, renderDiffTab, triggerDownload, buildMarkdownReport, computeClientDiff };
})();
