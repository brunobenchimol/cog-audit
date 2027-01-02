(function () {
  "use strict";

  const C = (window.CogAudit = window.CogAudit || {});
  const SEV_ORDER = ["critical", "high", "medium", "low"];
  let activeDiffFilter = "all";

  function fmtSigned(n, unit) {
    return (n > 0 ? "+" : "") + n.toLocaleString("en-US") + (unit ? " " + unit : "");
  }

  function formatDiffEndpoint(meta, esc, fmtTs) {
    const label = C.diffEngine.formatGitLabel(meta);
    const fullSubj = typeof meta?.commit_subject === "string" ? meta.commit_subject.trim() : "";
    const shortSubj = C.diffEngine.truncateSubject(fullSubj, 72);
    const ts = fmtTs(meta?.generated_at);
    const subjHtml = shortSubj
      ? " <span class=\"diff-subj\" title=\"" + esc(fullSubj) + "\">&ldquo;" + esc(shortSubj) + "&rdquo;</span>"
      : "";
    return "<code class=\"mono diff-ref-code\" title=\"" + esc(fullSubj || label) + "\">" + esc(label) + "</code>" +
      (ts ? " <span class=\"meta-text\">(" + esc(ts) + ")</span>" : "") + subjHtml;
  }

  function renderLikelyOngoingRows(items, esc) {
    if (items.length === 0) return "<div class=\"meta-text\">No renamed or split carryover matches detected.</div>";
    return "<div class=\"conn-list\">" + items.map((m) => {
      const prev = m.previous;
      const currList = Array.isArray(m.current) ? m.current : [];
      const chips = currList.map((c) =>
        "<button class=\"node-chip lo-chip\" type=\"button\" data-diff-finding=\"" + esc(c.id) +
        "\" title=\"" + esc(c.id + " (" + c.severity + "): " + c.title) + "\">" + esc(c.id) + "</button>"
      ).join(", ");
      const kindLabel = m.match_kind === "split"
        ? "1\u2192" + currList.length + " split"
        : "1\u21921 renamed";
      const jacc = typeof m.max_jaccard === "number" ? m.max_jaccard.toFixed(2) : "0.00";
      let sevBadge = "";
      if (m.severity_changed) {
        const currSevs = Array.from(new Set(currList.map((c) => c.severity))).join("/");
        sevBadge = " <span class=\"badge b-drift\" title=\"Severity changed\">" + esc(prev.severity) + " &rarr; " + esc(currSevs) + "</span>";
      }
      const rowTip = prev.id + " (" + prev.severity + "): " + prev.title + " -> " +
        currList.map((c) => c.id + ": " + c.title).join(" | ");
      return "<div class=\"lo-row\" title=\"" + esc(rowTip) + "\">" +
        "<span class=\"mono\"><strong>" + esc(prev.id) + "</strong> <span class=\"meta-text\">(prev)</span></span>" +
        "<span class=\"meta-text\">&middot; " + esc(prev.category) + " &rarr;</span>" +
        chips +
        "<span class=\"meta-text\">(" + esc(kindLabel) + " &middot; Jaccard " + esc(jacc) + ")</span>" +
        sevBadge +
        "</div>";
    }).join("") + "</div>";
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

    const likelyOngoing = Array.isArray(diff.likely_ongoing) ? diff.likely_ongoing : [];
    const baseMeta = diff.baseline_meta;
    const currMeta = C.state.payload.meta;
    const fmtVer = (v) => (C.ui && C.ui.formatEngineVersion ? C.ui.formatEngineVersion(v) : (typeof v === "string" && v.trim() ? "v" + v.trim().replace(/^[vV]+/, "") : ""));
    const baseVer = fmtVer(baseMeta && baseMeta.cog_audit_version);
    const currVer = fmtVer(currMeta && currMeta.cog_audit_version);
    const versionNoticeHtml = currVer && baseVer !== currVer
      ? "<div class=\"diff-version-notice\" data-diff-version-notice=\"1\">Auditor version" +
        (baseVer ? " changed: <code class=\"mono\">" + esc(baseVer) + " &rarr; " + esc(currVer) + "</code>"
          : ": <code class=\"mono\">legacy &rarr; " + esc(currVer) + "</code>") +
        " &mdash; finding deltas may reflect auditor upgrades or bugfixes.</div>"
      : "";
    const baseScope = (baseMeta && baseMeta.audit_scope) || "defects_only";
    const currScope = (currMeta && currMeta.audit_scope) || "defects_only";
    const scopeNoticeHtml = baseScope !== currScope
      ? "<div class=\"diff-scope-warning\" data-diff-scope-warning=\"1\">Audit scope changed: <code class=\"mono\">" +
        esc(baseScope) + " -&gt; " + esc(currScope) +
        "</code> &mdash; Resolved/New defect counts are not directly comparable.</div>"
      : "";
    const clearBtn = C.state.clientDiffLoaded
      ? "<button id=\"btn-diff-clear\" class=\"btn btn-compact\" type=\"button\">Clear Comparison</button>"
      : "";

    const headerHtml = "<div class=\"inspector-card diff-header\">" +
      "<div class=\"diff-endpoints\">" +
        "<div><strong>Baseline:</strong> " + formatDiffEndpoint(baseMeta, esc, ui.fmtTimestamp) + "</div>" +
        "<div><strong>Current:</strong> " + formatDiffEndpoint(currMeta, esc, ui.fmtTimestamp) + "</div>" +
        versionNoticeHtml + scopeNoticeHtml +
      "</div>" + clearBtn + "</div>";

    const mkStat = (key, count, label, cls) =>
      "<button class=\"diff-stat " + cls + (activeDiffFilter === key ? " active" : "") +
      "\" type=\"button\" data-diff-filter=\"" + key + "\" aria-pressed=\"" + (activeDiffFilter === key ? "true" : "false") + "\">" +
      "<span class=\"big\">" + count + "</span><span class=\"lbl\">" + label + "</span></button>";

    const pillsHtml = "<div class=\"diff-cards-4\" role=\"group\" aria-label=\"Filter diff sections\">" +
      mkStat("resolved", diff.resolved.length, "Resolved", "ds-resolved") +
      mkStat("likely_ongoing", likelyOngoing.length, "Likely Ongoing", "ds-ongoing") +
      mkStat("new", diff.new.length, "New", "ds-new") +
      mkStat("persistent", diff.persistent.length, "Persistent", "ds-persist") +
      "</div>";

    const showAll = activeDiffFilter === "all";
    const resolvedHtml = (showAll || activeDiffFilter === "resolved")
      ? "<div class=\"diff-section\" id=\"diff-sec-resolved\"><div class=\"insight-title\">Resolved Findings (" + diff.resolved.length + ")</div>" +
        (diff.resolved.length === 0 ? "<div class=\"meta-text\">None</div>"
          : "<div class=\"conn-list\">" + diff.resolved.map((f) =>
              "<div class=\"conn-item\" style=\"cursor:default\" title=\"" + esc(f.id + ": " + f.title) + "\"><span><strong class=\"mono\">" + esc(f.id) + "</strong> " + esc(f.title) + "</span>" +
              "<span class=\"badge b-resolved\">" + esc(f.severity.toUpperCase()) + "</span></div>"
            ).join("") + "</div>") + "</div>"
      : "";

    const loOpen = activeDiffFilter === "likely_ongoing" ? " open" : "";
    const ongoingHtml = (showAll || activeDiffFilter === "likely_ongoing")
      ? "<details class=\"diff-section diff-lo-details\" id=\"diff-sec-ongoing\"" + loOpen + ">" +
        "<summary class=\"lo-summary\"><span>Likely Ongoing / Renamed (" + likelyOngoing.length + ")</span>" +
        " <span class=\"meta-text\">&mdash; probable carryover under renamed topic_key or split cards</span></summary>" +
        "<div class=\"lo-body\">" + renderLikelyOngoingRows(likelyOngoing, esc) + "</div></details>"
      : "";

    const newHtml = (showAll || activeDiffFilter === "new")
      ? "<div class=\"diff-section\" id=\"diff-sec-new\"><div class=\"insight-title\">New Findings (" + diff.new.length + ")</div>" +
        (diff.new.length === 0 ? "<div class=\"meta-text\">None</div>"
          : "<div class=\"conn-list\">" + diff.new.map((f) =>
              "<button class=\"conn-item\" type=\"button\" data-diff-finding=\"" + esc(f.id) + "\" title=\"" + esc(f.id + ": " + f.title) + "\">" +
              "<span><strong class=\"mono\">" + esc(f.id) + "</strong> " + esc(f.title) + "</span>" +
              "<span class=\"badge b-" + esc(f.severity) + "\">" + esc(f.severity.toUpperCase()) + "</span></button>"
            ).join("") + "</div>") + "</div>"
      : "";

    const persistHtml = (showAll || activeDiffFilter === "persistent")
      ? "<div class=\"diff-section\" id=\"diff-sec-persistent\"><div class=\"insight-title\">Persistent Findings (" + diff.persistent.length + ")</div>" +
        (diff.persistent.length === 0 ? "<div class=\"meta-text\">None</div>"
          : "<div class=\"conn-list\">" + diff.persistent.map((f) => {
              const sevTag = f.severity_changed
                ? "<span class=\"badge b-drift\">" + esc(f.previous_severity) + " &rarr; " + esc(f.severity) + "</span>"
                : "<span class=\"badge b-" + esc(f.severity) + "\">" + esc(f.severity.toUpperCase()) + "</span>";
              return "<button class=\"conn-item\" type=\"button\" data-diff-finding=\"" + esc(f.id) + "\" title=\"" + esc(f.id + ": " + f.title) + "\">" +
                "<span><strong class=\"mono\">" + esc(f.id) + "</strong> " + esc(f.title) + "</span>" + sevTag + "</button>";
            }).join("") + "</div>") + "</div>"
      : "";

    const metricRows = diff.node_metric_deltas.map((m) =>
      "<tr><td class=\"mono cell-path\" title=\"" + esc(m.path) + "\">" + esc(m.path) + "</td>" +
      "<td class=\"num mono " + (m.delta_bytes_crlf > 0 ? "delta-pos" : m.delta_bytes_crlf < 0 ? "delta-neg" : "") + "\">" + fmtSigned(m.delta_bytes_crlf, "B") + "</td>" +
      "<td class=\"num mono\">" + fmtSigned(m.delta_lines, "") + "</td>" +
      "<td class=\"num mono\">" + fmtSigned(m.delta_tokens, "") + "</td></tr>"
    ).join("");

    const metricsHtml = showAll ? "<div class=\"diff-section\"><div class=\"insight-title\">Node Metric Deltas (" + diff.node_metric_deltas.length + ")</div>" +
      (diff.node_metric_deltas.length === 0 ? "<div class=\"meta-text\">No concrete file byte/line changes.</div>"
        : "<div class=\"table-wrap\"><table class=\"data-table\"><thead><tr><th>File</th><th class=\"num\">Bytes (CRLF)</th><th class=\"num\">Lines</th><th class=\"num\">Tokens</th></tr></thead><tbody>" +
          metricRows + "</tbody></table></div>") +
      "<div class=\"insight-grid\" style=\"margin-top:8px\">" +
        "<div><div class=\"sub-label\">Nodes Added (" + diff.nodes_added.length + ")</div>" +
          (diff.nodes_added.length === 0 ? "<span class=\"meta-text\">None</span>" : diff.nodes_added.map((n) => "<div class=\"meta-text mono\" title=\"" + esc(n.label + (n.path ? " (" + n.path + ")" : "") + " [" + n.id + "]") + "\">+ " + esc(n.id) + "</div>").join("")) + "</div>" +
        "<div><div class=\"sub-label\">Nodes Removed (" + diff.nodes_removed.length + ")</div>" +
          (diff.nodes_removed.length === 0 ? "<span class=\"meta-text\">None</span>" : diff.nodes_removed.map((n) => "<div class=\"meta-text mono\" title=\"" + esc(n.label + (n.path ? " (" + n.path + ")" : "") + " [" + n.id + "]") + "\">&minus; " + esc(n.id) + "</div>").join("")) + "</div>" +
      "</div></div>" : "";

    const mkEdgeLine = (sign, e) => "<div class=\"meta-text mono\" title=\"" + esc("[" + e.origin + "] " + e.source + " -> " + e.target + " (" + e.relation + ")") + "\">" + sign + " [" + esc(e.origin) + "] " + esc(e.source) + " &mdash;(" + esc(e.relation) + ")&rarr; " + esc(e.target) + "</div>";
    const topoHtml = showAll ? "<div class=\"diff-section\"><div class=\"insight-title\">Topology Delta Summary</div>" +
      "<div class=\"sub-label\">Edges Added (" + diff.edges_added.length + ")</div>" +
      (diff.edges_added.length === 0 ? "<div class=\"meta-text\">None</div>" : diff.edges_added.map((e) => mkEdgeLine("+", e)).join("")) +
      "<div class=\"sub-label\" style=\"margin-top:6px\">Edges Removed (" + diff.edges_removed.length + ")</div>" +
      (diff.edges_removed.length === 0 ? "<div class=\"meta-text\">None</div>" : diff.edges_removed.map((e) => mkEdgeLine("&minus;", e)).join("")) +
      "</div>" : "";

    root.innerHTML = headerHtml + pillsHtml + resolvedHtml + ongoingHtml + newHtml + persistHtml + metricsHtml + topoHtml;

    const clearEl = document.getElementById("btn-diff-clear");
    if (clearEl) {
      clearEl.addEventListener("click", () => {
        activeDiffFilter = "all";
        C.state.activeDiff = C.state.payload.diff || null;
        C.state.clientDiffLoaded = false;
        C.state.filters.diff = "all";
        ui.renderHeader(); ui.renderFindings(); renderDiffTab();
      });
    }
    root.querySelectorAll("[data-diff-filter]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const key = btn.getAttribute("data-diff-filter");
        activeDiffFilter = activeDiffFilter === key ? "all" : key;
        renderDiffTab();
      });
    });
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
        const prevPayload = C.diffEngine.extractPayloadViaDomParser(String(reader.result || ""));
        activeDiffFilter = "all";
        C.state.activeDiff = C.diffEngine.computeClientDiff(prevPayload, C.state.payload);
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

  function formatSingleFindingMarkdown(f, payload, triageMap) {
    const map = triageMap || (C.state && C.state.triage) || {};
    const entry = map[f.fingerprint];
    const triage = entry && typeof entry.status === "string" ? entry.status : "Open";
    const triageTag = triage !== "Open" ? " [" + triage + "]" : "";
    const metaRef = payload && payload.meta ? " (" + C.diffEngine.formatGitLabel(payload.meta) + ")" : "";
    const lines = [
      "### " + f.id + ": " + f.title + triageTag + metaRef,
      "- **Severity:** `" + f.severity.toUpperCase() + "` | **Category:** `" + f.category + "` | **Origin:** " + f.source,
      "- **Nodes:** " + (f.node_ids || []).map((id) => "`" + id + "`").join(", "),
    ];
    if (f.read_only_warning) {
      lines.push("- **Read-Only Guardrail:** Involves read-only synced spec(s) — verify upstream source of truth before editing referencing instruction files or regenerating specs.");
    }
    lines.push("", f.summary, "");
    (f.evidence || []).forEach((ev) => {
      const cite = ev.path + ":L" + ev.line_start + (ev.line_end !== ev.line_start ? "-L" + ev.line_end : "");
      const flag = ev.grounding_status === "unverified" ? " `[UNVERIFIED_EVIDENCE]`"
        : ev.grounding_status === "auto_shifted" && ev.original_lines ? " `(originally L" + ev.original_lines + ")`" : "";
      lines.push("- `" + cite + "`" + flag);
      lines.push("> " + String(ev.quote || "").replace(/\r?\n/g, "\n> "));
    });
    lines.push("", "**Recommendation:** " + f.recommendation);
    return lines.join("\n");
  }

  function buildMarkdownReport() {
    const payload = C.state.payload;
    const meta = payload.meta;
    const gs = meta.grounding_summary;
    const counts = meta.counts;
    const trustText = gs.unverified > 0
      ? gs.unverified + " Unverified Evidence"
      : gs.auto_shifted > 0 ? "Grounded (" + gs.auto_shifted + " Auto-shifted)" : "100% Grounded";

    const displayRepo = C.ui && C.ui.resolveDisplayRepoName
      ? C.ui.resolveDisplayRepoName(meta)
      : ((meta.display_name && meta.display_name.trim()) || (meta.repo_name && meta.repo_name.trim()) || meta.profile_name || "unknown");
    const engVer = C.ui && C.ui.formatEngineVersion
      ? C.ui.formatEngineVersion(meta.cog_audit_version)
      : (typeof meta.cog_audit_version === "string" && meta.cog_audit_version.trim() ? "v" + meta.cog_audit_version.trim().replace(/^[vV]+/, "") : "");

    const auditScope = meta.audit_scope || "defects_only";
    const trustLine = auditScope === "flows_only"
      ? "- **Grounding Trust:** Skipped (flows_only \u2014 cognitive defect audit skipped)"
      : "- **Grounding Trust:** " + trustText + " (verified: " + gs.verified + ", auto-shifted: " + gs.auto_shifted + ", unverified: " + gs.unverified + ")";
    const fg = meta.flows_grounding;
    const flowEvLine = fg
      ? ["- **Flow Evidence:** verified: " + fg.verified + ", auto-shifted: " + fg.auto_shifted + ", unverified: " + fg.unverified]
      : [];
    const lines = [
      "# Cognitive Architecture Audit \u2014 " + displayRepo + " (" + C.diffEngine.formatGitLabel(meta) + ")",
      "",
      ...(engVer ? ["- **Auditor:** cog-audit " + engVer] : []),
      "- **Audit Scope:** " + auditScope,
      "- **Generated:** " + meta.generated_at,
      "- **Branch:** " + (meta.branch || "n/a"),
      ...(meta.git_tag ? ["- **Git Tag:** `" + meta.git_tag + "`"] : []),
      ...(meta.commit_subject ? ["- **Commit:** " + meta.commit_subject] : []),
      "- **Report Language:** " + (meta.report_lang || "en-US"),
      trustLine,
      ...flowEvLine,
      "",
      "| Critical | High | Medium | Low | Deterministic | Cognitive |",
      "| ---: | ---: | ---: | ---: | ---: | ---: |",
      "| " + counts.critical + " | " + counts.high + " | " + counts.medium + " | " + counts.low + " | " + counts.deterministic + " | " + counts.cognitive + " |",
      "",
    ];

    if (C.state.activeDiff) {
      const d = C.state.activeDiff;
      const loLen = Array.isArray(d.likely_ongoing) ? d.likely_ongoing.length : 0;
      lines.push("## Diff vs " + C.diffEngine.formatGitLabel(d.baseline_meta) + " (" + d.baseline_meta.generated_at + ")", "");
      lines.push("- **Resolved:** " + d.resolved.length + " | **Likely Ongoing:** " + loLen + " | **New:** " + d.new.length + " | **Persistent:** " + d.persistent.length, "");
    }
    if (meta.audit_summary) lines.push("## Executive Summary", "", meta.audit_summary, "");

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
        lines.push(formatSingleFindingMarkdown(f, null, C.state.triage), "");
      });
    });
    if (suppressed > 0) {
      lines.push("---", "", "*" + suppressed + " finding" + (suppressed === 1 ? "" : "s") + " suppressed as False Positive during local triage.*");
    }
    const flowsMd = C.flows && C.flows.formatFlowsMarkdown ? C.flows.formatFlowsMarkdown(payload) : "";
    if (flowsMd) lines.push("", flowsMd);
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

  function openMdModal(md, title) {
    const modal = document.getElementById("md-modal");
    const titleEl = document.getElementById("md-modal-title");
    const ta = document.getElementById("md-modal-textarea");
    if (titleEl) titleEl.textContent = title || "Markdown Report Export";
    ta.value = md;
    modal.hidden = false;
    ta.focus();
    ta.select();
  }

  function markButtonCopied(buttonEl) {
    if (!buttonEl) return;
    const orig = buttonEl.dataset.origLabel || buttonEl.textContent || "Copy";
    buttonEl.dataset.origLabel = orig;
    buttonEl.textContent = "Copied!";
    buttonEl.classList.add("is-copied");
    clearTimeout(buttonEl._copyTimer);
    buttonEl._copyTimer = setTimeout(() => {
      buttonEl.textContent = orig;
      buttonEl.classList.remove("is-copied");
    }, 1800);
  }

  function copySingleFinding(finding, buttonEl) {
    const md = formatSingleFindingMarkdown(finding, C.state.payload, C.state.triage);
    if (navigator.clipboard && typeof navigator.clipboard.writeText === "function") {
      navigator.clipboard.writeText(md).then(
        () => { markButtonCopied(buttonEl); C.ui.showToast("Copied " + finding.id + " as Markdown."); },
        () => openMdModal(md, finding.id + " Markdown Export"),
      );
      return;
    }
    openMdModal(md, finding.id + " Markdown Export");
  }

  function copyMarkdownReport() {
    const md = buildMarkdownReport();
    if (navigator.clipboard && typeof navigator.clipboard.writeText === "function") {
      navigator.clipboard.writeText(md).then(
        () => C.ui.showToast("Markdown report copied to clipboard."),
        () => openMdModal(md, "Markdown Report Export"),
      );
      return;
    }
    openMdModal(md, "Markdown Report Export");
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

  C.diffExport = {
    init,
    renderDiffTab,
    triggerDownload,
    buildMarkdownReport,
    formatSingleFindingMarkdown,
    copySingleFinding,
    computeClientDiff: (prev, curr) => C.diffEngine.computeClientDiff(prev, curr),
  };
})();
