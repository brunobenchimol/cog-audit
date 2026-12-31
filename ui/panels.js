(function () {
  "use strict";

  const C = (window.CogAudit = window.CogAudit || {});
  const memStore = Object.create(null);
  const SEV_ORDER = { critical: 0, high: 1, medium: 2, low: 3, ok: 4 };
  const TRIAGE_OPTIONS = ["Open", "Accepted Risk", "False Positive", "Fixed"];
  const emptyFilters = () => ({ severity: "all", category: "all", origin: "all", grounding: "all", triage: "all", diff: "all", quickFocus: "all" });

  function esc(v) {
    return String(v ?? "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#39;");
  }

  function slugify(raw) {
    const cleaned = String(raw || "repo").trim().toLowerCase().replace(/[^a-z0-9_-]+/g, "-").replace(/-{2,}/g, "-").replace(/^[-_]+|[-_]+$/g, "");
    return (/^[a-z0-9]/.test(cleaned) ? cleaned : "r-" + cleaned).slice(0, 64).replace(/[-_]+$/, "") || "repo";
  }

  function fmtNum(n) { return typeof n === "number" && Number.isFinite(n) ? n.toLocaleString("en-US") : "\u2014"; }
  function fmtBytes(n) { return typeof n !== "number" || !Number.isFinite(n) ? "\u2014" : n < 1024 ? n + " B" : (n / 1024).toFixed(1) + " KB"; }
  function fmtTimestamp(iso) {
    if (!iso) return "";
    const d = new Date(iso);
    return Number.isNaN(d.getTime()) ? iso : d.toISOString().replace("T", " ").slice(0, 16) + " UTC";
  }

  function storageGet(key) {
    try { const v = window.localStorage.getItem(key); return v !== null ? v : memStore[key] ?? null; }
    catch { return memStore[key] ?? null; }
  }
  function storageSet(key, value) {
    memStore[key] = value;
    try { window.localStorage.setItem(key, value); } catch { /* in-memory fallback under restricted file:// */ }
  }

  function showToast(msg, isError) {
    const el = document.getElementById("toast-banner");
    if (!el) return;
    el.textContent = msg;
    el.hidden = false;
    el.style.color = isError ? "var(--crit)" : "var(--ok)";
    el.style.background = isError ? "var(--crit-bg)" : "var(--ok-bg)";
    el.style.borderColor = isError ? "rgba(239,68,68,0.45)" : "rgba(34,197,94,0.4)";
    clearTimeout(showToast._t);
    showToast._t = setTimeout(() => { el.hidden = true; }, 3200);
  }

  const triageKey = () => "cog-audit:triage:" + C.state.profileSlug;
  function loadTriage() {
    try { const p = JSON.parse(storageGet(triageKey()) || "{}"); return p && typeof p === "object" ? p : {}; }
    catch { return {}; }
  }
  function getTriageStatus(fp) {
    const entry = C.state.triage[fp];
    return entry && TRIAGE_OPTIONS.includes(entry.status) ? entry.status : "Open";
  }
  function setTriageStatus(fp, status) {
    if (status === "Open") delete C.state.triage[fp];
    else C.state.triage[fp] = { status, updated_at: new Date().toISOString() };
    storageSet(triageKey(), JSON.stringify(C.state.triage));
  }

  function findingGroundingKind(f) {
    if (f.evidence.some((e) => e.grounding_status === "unverified")) return "unverified";
    if (f.evidence.some((e) => e.grounding_status === "auto_shifted")) return "auto_shifted";
    return "verified";
  }
  function findingDiffStatus(fp) {
    const d = C.state.activeDiff;
    if (!d) return null;
    if (d.new.some((x) => x.fingerprint === fp)) return "new";
    if (d.persistent.some((x) => x.fingerprint === fp)) return "persistent";
    return null;
  }

  function applyTheme(theme) {
    const resolved = theme === "light" ? "light" : "dark";
    C.state.theme = resolved;
    document.documentElement.setAttribute("data-theme", resolved);
    const btn = document.getElementById("btn-theme-toggle");
    if (btn) btn.textContent = resolved === "dark" ? "Light" : "Dark";
    storageSet("cog-audit:theme", resolved);
    if (C.graph && C.graph.onThemeChange) C.graph.onThemeChange(resolved);
  }

  function renderHeader() {
    const meta = C.state.payload.meta;
    document.getElementById("meta-profile").textContent = meta.profile_name || "Repository";
    const tagEl = document.getElementById("meta-git-tag");
    const tag = typeof meta.git_tag === "string" && meta.git_tag.trim() ? meta.git_tag.trim() : null;
    const bc = document.getElementById("meta-branch-commit");
    const branch = typeof meta.branch === "string" && meta.branch.trim() ? meta.branch.trim() : null;
    const commit = typeof meta.commit_ref === "string" && meta.commit_ref.trim() ? meta.commit_ref.trim() : null;
    const subj = typeof meta.commit_subject === "string" && meta.commit_subject.trim() ? meta.commit_subject.trim() : null;
    const refText = branch && commit ? branch + "@" + commit : commit ? "@" + commit : branch || "";
    const tipParts = [];
    if (tag) tipParts.push("Tag: " + tag);
    if (branch) tipParts.push("Branch: " + branch);
    if (commit) tipParts.push("Commit: " + commit);
    if (subj) tipParts.push("Subject: " + subj);
    const tipText = tipParts.join("\n");
    if (tagEl) { tagEl.textContent = tag || ""; tagEl.hidden = !tag; tagEl.title = tipText; }
    bc.textContent = refText || "snapshot";
    bc.hidden = !refText;
    bc.title = tipText;
    document.getElementById("meta-timestamp").textContent = fmtTimestamp(meta.generated_at);
    document.getElementById("meta-lang").textContent = meta.report_lang || "en-US";

    const counts = meta.counts || {};
    ["critical", "high", "medium", "low", "deterministic", "cognitive"].forEach((k) => {
      const el = document.getElementById("kpi-" + k);
      if (el) el.textContent = String(counts[k] ?? 0);
    });
    document.querySelectorAll("[data-filter-severity]").forEach((b) => b.classList.toggle("active", C.state.filters.severity === b.getAttribute("data-filter-severity")));
    document.querySelectorAll("[data-filter-origin]").forEach((b) => b.classList.toggle("active", C.state.filters.origin === b.getAttribute("data-filter-origin")));

    const gs = meta.grounding_summary || { total_evidences: 0, verified: 0, auto_shifted: 0, unverified: 0, pruned_virtual_nodes: 0 };
    const badge = document.getElementById("grounding-badge");
    badge.classList.remove("trust-green", "trust-amber", "trust-red");
    if (gs.unverified > 0) { badge.classList.add("trust-red"); badge.textContent = gs.unverified + " Unverified Evidence"; }
    else if (gs.auto_shifted > 0) { badge.classList.add("trust-amber"); badge.textContent = "Grounded \u00b7 " + gs.auto_shifted + " Auto-shifted"; }
    else { badge.classList.add("trust-green"); badge.textContent = "100% Grounded"; }
    badge.title = "Verified: " + fmtNum(gs.verified) + " / Auto-shifted: " + fmtNum(gs.auto_shifted) + " / Unverified: " + fmtNum(gs.unverified) + " (Pruned virtual nodes: " + fmtNum(gs.pruned_virtual_nodes) + "). Click for breakdown.";
    document.getElementById("grounding-breakdown").innerHTML =
      "<span>Verified</span><span class=\"val\">" + fmtNum(gs.verified) + "</span>" +
      "<span>Auto-shifted</span><span class=\"val\">" + fmtNum(gs.auto_shifted) + "</span>" +
      "<span>Unverified</span><span class=\"val\">" + fmtNum(gs.unverified) + "</span>" +
      "<span>Pruned Virtual Nodes</span><span class=\"val\">" + fmtNum(gs.pruned_virtual_nodes) + "</span>";

    const diffPill = document.getElementById("active-diff-pill");
    if (C.state.activeDiff) {
      const d = C.state.activeDiff;
      const loCount = Array.isArray(d.likely_ongoing) ? d.likely_ongoing.length : 0;
      diffPill.hidden = false;
      diffPill.textContent = "+" + d.new.length + " New" + (loCount > 0 ? " \u00b7 ~" + loCount + " Likely Ongoing" : "") + " \u00b7 \u2713" + d.resolved.length + " Resolved \u00b7 =" + d.persistent.length + " Persistent";
    } else diffPill.hidden = true;
  }

  function switchTab(tabName) {
    C.state.activeTab = tabName;
    document.querySelectorAll(".tab-btn").forEach((btn) => {
      const active = btn.getAttribute("data-tab") === tabName;
      btn.classList.toggle("active", active);
      btn.setAttribute("aria-selected", active ? "true" : "false");
    });
    document.querySelectorAll(".tab-panel").forEach((p) => {
      const active = p.id === "tab-" + tabName;
      p.classList.toggle("active", active);
      p.hidden = !active;
    });
    if (tabName === "inspector") renderInspector();
    if (tabName === "budgets") renderBudgets();
    if (tabName === "diff" && C.diffExport) C.diffExport.renderDiffTab();
  }

  function filterFindings(list) {
    const f = C.state.filters;
    return list.filter((item) => {
      if (f.quickFocus === "cognitive_high" && !(item.source === "cognitive" && (item.severity === "critical" || item.severity === "high"))) return false;
      if (f.quickFocus === "deterministic" && item.source !== "deterministic") return false;
      if (f.severity !== "all" && item.severity !== f.severity) return false;
      if (f.category !== "all" && item.category !== f.category) return false;
      if (f.origin !== "all" && item.source !== f.origin) return false;
      if (f.grounding === "auto_shifted" && !item.evidence.some((e) => e.grounding_status === "auto_shifted")) return false;
      if (f.grounding === "unverified" && !item.evidence.some((e) => e.grounding_status === "unverified")) return false;
      if (f.triage !== "all" && getTriageStatus(item.fingerprint) !== f.triage) return false;
      if (f.diff !== "all" && C.state.activeDiff && findingDiffStatus(item.fingerprint) !== f.diff) return false;
      return true;
    });
  }

  function renderFindingCard(item) {
    const triage = getTriageStatus(item.fingerprint);
    const gKind = findingGroundingKind(item);
    const diffStatus = findingDiffStatus(item.fingerprint);
    const gLabel = gKind === "unverified" ? "[UNVERIFIED_EVIDENCE]" : gKind === "auto_shifted" ? "Auto-shifted" : "Verified";
    const evHtml = item.evidence.map((ev) => {
      const cite = ev.path + ":L" + ev.line_start + (ev.line_end !== ev.line_start ? "-L" + ev.line_end : "");
      const extra = ev.grounding_status === "auto_shifted" && ev.original_lines
        ? "<span class=\"badge b-auto_shifted\">originally L" + esc(ev.original_lines) + "</span>"
        : ev.grounding_status === "unverified" ? "<span class=\"badge b-unverified\">[UNVERIFIED_EVIDENCE]</span>"
          : "<span class=\"badge b-verified\">Verified</span>";
      return "<div class=\"evidence-item\"><div class=\"evidence-cite\"><code class=\"mono\" title=\"" + esc(cite) + "\">" + esc(cite) + "</code>" + extra +
        "</div><pre class=\"evidence-quote\"><code>" + esc(ev.quote) + "</code></pre></div>";
    }).join("");
    const chips = item.node_ids.map((id) => {
      const n = C.state.nodesById.get(id);
      const chipTitle = n ? n.label + (n.path ? " (" + n.path + ")" : n.virtual ? " (virtual)" : "") + " [" + id + "]" : id;
      return "<button class=\"node-chip\" type=\"button\" data-focus-node=\"" + esc(id) + "\" title=\"" + esc(chipTitle) + "\">" + esc(id) + "</button>";
    }).join("");
    const opts = TRIAGE_OPTIONS.map((o) => "<option value=\"" + esc(o) + "\"" + (o === triage ? " selected" : "") + ">" + esc(o) + "</option>").join("");

    return "<article class=\"finding-card" + (triage === "False Positive" ? " triage-fp" : "") +
      "\" data-finding-id=\"" + esc(item.id) + "\" data-finding-fp=\"" + esc(item.fingerprint) + "\">" +
      "<div class=\"badge-row\">" +
        "<span class=\"badge b-" + esc(item.severity) + "\">" + esc(item.severity.toUpperCase()) + "</span>" +
        "<span class=\"badge b-slate\" title=\"Category: " + esc(item.category) + "\">" + esc(item.category) + "</span>" +
        "<span class=\"badge b-slate\">" + (item.source === "deterministic" ? "Deterministic" : "Cognitive") + "</span>" +
        "<span class=\"badge b-slate mono\">" + esc(item.id) + "</span>" +
        (diffStatus ? "<span class=\"badge " + (diffStatus === "new" ? "b-critical" : "b-slate") + "\">" + diffStatus.toUpperCase() + "</span>" : "") +
        "<span class=\"badge b-" + gKind + "\">" + gLabel + "</span>" +
        (triage === "False Positive" ? "<span class=\"badge b-fp\">False Positive</span>" : "") +
        "<button class=\"btn-copy-card\" type=\"button\" data-copy-finding=\"" + esc(item.id) + "\" title=\"Copy Markdown for " + esc(item.id) + "\">Copy</button>" +
      "</div>" +
      "<h3 class=\"finding-title\">" + esc(item.title) + "</h3>" +
      "<p class=\"finding-summary\">" + esc(item.summary) + "</p>" +
      "<div class=\"chip-list\">" + chips + "</div>" +
      (item.read_only_warning ? "<div class=\"callout-warn\"><strong>Read-Only Spec Warning:</strong> Involves read-only synced spec(s) &mdash; apply fixes upstream or in referencing instruction files, not directly inside read-only files.</div>" : "") +
      "<details class=\"evidence-details\"" + (item.severity === "critical" || item.severity === "high" ? " open" : "") + "><summary>Evidence (" + item.evidence.length + ")</summary>" + evHtml + "</details>" +
      "<div class=\"callout-rec\"><strong>Recommendation:</strong> " + esc(item.recommendation) + "</div>" +
      "<div class=\"finding-footer\"><span class=\"meta-text mono\" title=\"Fingerprint: " + esc(item.fingerprint) + "\">" + esc(item.fingerprint) + "</span>" +
        "<label class=\"meta-text\">Triage: <select class=\"select-compact\" data-triage-fp=\"" + esc(item.fingerprint) + "\">" + opts + "</select></label></div></article>";
  }

  function renderFindings() {
    const root = document.getElementById("tab-findings");
    const all = C.state.payload.findings.slice().sort((a, b) => (SEV_ORDER[a.severity] ?? 9) - (SEV_ORDER[b.severity] ?? 9));
    const filtered = filterFindings(all);
    const categories = Array.from(new Set(all.map((x) => x.category))).sort();
    const f = C.state.filters;
    const mkSel = (id, lbl, cur, opts) =>
      "<select class=\"select-compact\" id=\"" + id + "\" aria-label=\"" + lbl + "\">" +
      opts.map(([v, t]) => "<option value=\"" + esc(v) + "\"" + (v === cur ? " selected" : "") + ">" + esc(t) + "</option>").join("") + "</select>";

    const filterHtml = "<div class=\"filter-bar\">" +
      mkSel("flt-severity", "Severity filter", f.severity, [["all", "Severity: All"], ["critical", "Critical"], ["high", "High"], ["medium", "Medium"], ["low", "Low"]]) +
      mkSel("flt-category", "Category filter", f.category, [["all", "Category: All"]].concat(categories.map((c) => [c, c]))) +
      mkSel("flt-origin", "Origin filter", f.origin, [["all", "Origin: All"], ["deterministic", "Deterministic"], ["cognitive", "Cognitive"]]) +
      mkSel("flt-grounding", "Grounding filter", f.grounding, [["all", "Grounding: All"], ["auto_shifted", "Auto-shifted"], ["unverified", "Unverified"]]) +
      mkSel("flt-triage", "Triage filter", f.triage, [["all", "Triage: All"]].concat(TRIAGE_OPTIONS.map((t) => [t, t]))) +
      (C.state.activeDiff ? mkSel("flt-diff", "Diff filter", f.diff, [["all", "Diff: All"], ["new", "New"], ["persistent", "Persistent"]]) : "") +
      "<div class=\"filter-meta\"><span>Showing " + filtered.length + " of " + all.length + "</span><button id=\"btn-reset-filters\" class=\"link-btn\" type=\"button\">Reset Filters</button></div></div>";

    const summaryText = C.state.payload.meta.audit_summary || "";
    const needsClamp = summaryText.length > 220;
    const expanded = Boolean(C.state.summaryExpanded);
    const summaryHtml = summaryText
      ? "<div class=\"summary-box\"><div class=\"summary-head\"><strong>Executive Summary</strong>" +
        (needsClamp ? "<button id=\"btn-toggle-summary\" class=\"link-btn\" type=\"button\">" + (expanded ? "Show less" : "Show full summary") + "</button>" : "") +
        "</div><div id=\"summary-text\" class=\"summary-text" + (needsClamp && !expanded ? " clamped" : "") + "\">" + esc(summaryText) + "</div></div>"
      : "";
    const qf = f.quickFocus || "all";
    const mkPill = (val, label) => "<button class=\"focus-pill" + (qf === val ? " active" : "") + "\" type=\"button\" data-quick-focus=\"" + val + "\">" + label + "</button>";
    const focusHtml = "<div class=\"focus-row\"><div class=\"focus-pills\" role=\"group\" aria-label=\"Quick focus\">" +
      mkPill("all", "All") + mkPill("cognitive_high", "Cognitive High+") + mkPill("deterministic", "Deterministic") +
      "</div><p class=\"onboarding-hint\">Click any finding card to zoom graph &middot; Hover nodes &amp; arrows for legend</p></div>";
    const cardsHtml = filtered.length > 0 ? filtered.map(renderFindingCard).join("") : "<div class=\"empty-panel\">No findings match the active filters.</div>";
    root.innerHTML = summaryHtml + focusHtml + filterHtml + cardsHtml;

    const sumBtn = document.getElementById("btn-toggle-summary");
    if (sumBtn) sumBtn.addEventListener("click", () => { C.state.summaryExpanded = !C.state.summaryExpanded; renderFindings(); });
    root.querySelectorAll("[data-quick-focus]").forEach((btn) => btn.addEventListener("click", () => {
      const mode = btn.getAttribute("data-quick-focus");
      C.state.filters = emptyFilters();
      C.state.filters.quickFocus = mode;
      renderHeader(); renderFindings();
    }));
    [["flt-severity", "severity"], ["flt-category", "category"], ["flt-origin", "origin"], ["flt-grounding", "grounding"], ["flt-triage", "triage"], ["flt-diff", "diff"]].forEach(([id, key]) => {
      const el = document.getElementById(id);
      if (el) el.addEventListener("change", () => { C.state.filters[key] = el.value; C.state.filters.quickFocus = "all"; renderHeader(); renderFindings(); });
    });
    document.getElementById("btn-reset-filters").addEventListener("click", () => { C.state.filters = emptyFilters(); renderHeader(); renderFindings(); });
    root.querySelectorAll("[data-triage-fp]").forEach((sel) => {
      sel.addEventListener("click", (e) => e.stopPropagation());
      sel.addEventListener("change", () => { setTriageStatus(sel.getAttribute("data-triage-fp"), sel.value); renderFindings(); showToast("Triage saved locally: " + sel.value); });
    });
    root.querySelectorAll("[data-focus-node]").forEach((chip) => chip.addEventListener("click", (e) => {
      e.stopPropagation();
      selectAndInspectNode(chip.getAttribute("data-focus-node"));
    }));
    root.querySelectorAll("[data-copy-finding]").forEach((btn) => btn.addEventListener("click", (e) => {
      e.stopPropagation();
      const found = C.state.payload.findings.find((x) => x.id === btn.getAttribute("data-copy-finding"));
      if (found && C.diffExport && C.diffExport.copySingleFinding) C.diffExport.copySingleFinding(found, btn);
    }));
    root.querySelectorAll(".finding-card").forEach((card) => card.addEventListener("click", (e) => {
      if (e.target.closest("summary, select, option, button, a, pre")) return;
      const found = C.state.payload.findings.find((x) => x.id === card.getAttribute("data-finding-id"));
      if (found && C.graph) C.graph.focusFinding(found);
    }));
  }

  function renderInspector() {
    const root = document.getElementById("tab-inspector");
    const node = C.state.nodesById.get(C.state.selectedNodeId);
    if (!node) {
      root.innerHTML = "<div class=\"empty-panel\">Click any node on the graph canvas or in <strong>Budgets &amp; Inventory</strong> to inspect its telemetry, connections, and findings.</div>";
      return;
    }
    const groupsByName = new Map((C.state.payload.context_groups || []).map((g) => [g.name, g]));
    const cgHtml = (node.context_groups || []).length > 0
      ? node.context_groups.map((gn) => {
          const mode = groupsByName.get(gn)?.mode || "co_loaded";
          const modeHint = mode === "co_loaded" ? "CO-LOADED \u2014 loaded together in the same context window" : "MUTUALLY EXCLUSIVE \u2014 isolated context";
          return "<span class=\"badge " + (mode === "co_loaded" ? "b-low" : "b-slate") + "\" title=\"" + esc(gn + " (" + modeHint + ")") + "\">" + esc(gn) + " (" + esc(mode) + ")</span>";
        }).join(" ")
      : "<span class=\"meta-text\">None</span>";

    let budgetHtml = "";
    if (!node.virtual) {
      const b = node.budget;
      let pctText = "No budget rule", fillColor = "#64748b", pctNum = 0;
      if (b && b.exempt) pctText = "Exempt";
      else if (b && typeof b.utilization_pct === "number") {
        pctNum = Math.max(0, b.utilization_pct);
        pctText = pctNum.toFixed(1) + "% of ceiling (" + esc(b.status) + ")";
        fillColor = pctNum > 100 ? "var(--crit)" : pctNum >= 85 ? "var(--med)" : pctNum >= 70 ? "var(--low)" : "var(--ok)";
      }
      budgetHtml = "<div class=\"inspector-card\"><div class=\"insight-title\">Metrics &amp; Budget</div><div class=\"kv-grid\">" +
        "<span class=\"kv-key\">Bytes (CRLF)</span><span class=\"kv-val mono\">" + fmtNum(node.bytes_crlf) + " (" + fmtBytes(node.bytes_crlf) + ")</span>" +
        "<span class=\"kv-key\">Bytes (LF)</span><span class=\"kv-val mono\">" + fmtNum(node.bytes_lf) + "</span>" +
        "<span class=\"kv-key\">Lines</span><span class=\"kv-val mono\">" + fmtNum(node.lines) + "</span>" +
        "<span class=\"kv-key\">Est. Tokens</span><span class=\"kv-val mono\">" + fmtNum(node.estimated_tokens) + "</span>" +
        "<span class=\"kv-key\">Budget</span><span class=\"kv-val\">" + pctText + "</span></div>" +
        "<div class=\"budget-track\"><div class=\"budget-fill\" style=\"width:" + Math.min(100, pctNum) + "%;background:" + fillColor + "\"></div></div></div>";
    }

    const incoming = C.state.payload.edges.filter((e) => e.target === node.id);
    const outgoing = C.state.payload.edges.filter((e) => e.source === node.id);
    const mkConn = (edges, key) => edges.length === 0 ? "<div class=\"meta-text\">None</div>"
      : "<div class=\"conn-list\">" + edges.map((e) => {
          const targetNode = C.state.nodesById.get(e[key]);
          const connTitle = (targetNode ? targetNode.label + (targetNode.path ? " (" + targetNode.path + ")" : "") : e[key]) + " [" + e.relation + (e.summary ? " \u2014 " + e.summary : "") + "]";
          return "<button class=\"conn-item\" type=\"button\" data-nav-node=\"" + esc(e[key]) + "\" title=\"" + esc(connTitle) + "\"><span class=\"mono\">" + esc(e[key]) +
          "</span><span class=\"badge " + (e.origin === "semantic" ? "b-" + esc(e.severity || "high") : "b-slate") + "\">" + esc(e.relation) + "</span></button>";
        }).join("") + "</div>";
    const nodeFindings = C.state.payload.findings.filter((f) => f.node_ids.includes(node.id));
    const nfHtml = nodeFindings.length === 0 ? "<div class=\"meta-text\">No findings reference this node.</div>"
      : "<div class=\"conn-list\">" + nodeFindings.map((f) =>
          "<button class=\"conn-item\" type=\"button\" data-nav-finding=\"" + esc(f.id) + "\" title=\"" + esc(f.id + ": " + f.title) + "\"><span><strong class=\"mono\">" + esc(f.id) + "</strong> " + esc(f.title) +
          "</span><span class=\"badge b-" + esc(f.severity) + "\">" + esc(f.severity.toUpperCase()) + "</span></button>"
        ).join("") + "</div>";

    root.innerHTML = "<div class=\"inspector-card\"><div class=\"badge-row\" style=\"margin-bottom:6px\">" +
        "<span class=\"badge b-" + esc(node.health) + "\">" + esc(node.health.toUpperCase()) + "</span>" +
        "<span class=\"badge b-slate\">" + esc(node.type) + "</span>" +
        (node.virtual ? "<span class=\"badge b-drift\">Virtual Node</span>" : "") +
        (node.is_anchor ? "<span class=\"badge b-low\">Anchor</span>" : "") +
        (node.read_only ? "<span class=\"badge b-medium\">[RO] Read-Only</span>" : "") + "</div>" +
      "<h3 class=\"finding-title\" style=\"margin-bottom:6px\">" + esc(node.label) + "</h3><div class=\"kv-grid\">" +
        "<span class=\"kv-key\">Node ID</span><span class=\"kv-val mono\" title=\"" + esc(node.id) + "\">" + esc(node.id) + "</span>" +
        "<span class=\"kv-key\">" + (node.virtual ? "Description" : "Path") + "</span><span class=\"kv-val " + (node.virtual ? "" : "mono") + "\" title=\"" + esc(node.virtual ? (node.description || "") : (node.path || "")) + "\">" + esc(node.virtual ? (node.description || "\u2014") : (node.path || "\u2014")) + "</span>" +
        "<span class=\"kv-key\">Context Groups</span><span class=\"kv-val\">" + cgHtml + "</span>" +
        (!node.virtual ? "<span class=\"kv-key\">SHA-256</span><span class=\"kv-val mono\" title=\"" + esc(node.sha256 || "") + "\">" + esc((node.sha256 || "").slice(0, 12) || "\u2014") + "</span>" : "") +
      "</div><div style=\"margin-top:10px\"><button id=\"btn-inspector-blast\" class=\"btn btn-primary btn-compact\" type=\"button\">Isolate Blast Radius (1-hop)</button></div></div>" +
      budgetHtml +
      "<div class=\"inspector-card\"><div class=\"insight-title\">Incoming &mdash; Referenced By (" + incoming.length + ")</div>" + mkConn(incoming, "source") + "</div>" +
      "<div class=\"inspector-card\"><div class=\"insight-title\">Outgoing &mdash; References (" + outgoing.length + ")</div>" + mkConn(outgoing, "target") + "</div>" +
      "<div class=\"inspector-card\"><div class=\"insight-title\">Node Findings (" + nodeFindings.length + ")</div>" + nfHtml + "</div>";

    document.getElementById("btn-inspector-blast").addEventListener("click", () => { if (C.graph) C.graph.isolateBlastRadius(node.id, 1); });
    root.querySelectorAll("[data-nav-node]").forEach((btn) => btn.addEventListener("click", () => selectAndInspectNode(btn.getAttribute("data-nav-node"))));
    root.querySelectorAll("[data-nav-finding]").forEach((btn) => btn.addEventListener("click", () => highlightFindingById(btn.getAttribute("data-nav-finding"))));
  }

  function renderBudgets() {
    const root = document.getElementById("tab-budgets");
    const concrete = C.state.payload.nodes.filter((n) => !n.virtual);
    const coLoaded = (C.state.payload.context_groups || []).filter((g) => g.mode === "co_loaded");
    const orphans = concrete.filter((n) => n.in_degree === 0 && !n.is_anchor);
    const readOnly = concrete.filter((n) => n.read_only);
    const hotspots = concrete.slice().sort((a, b) => (b.in_degree + b.out_degree) - (a.in_degree + a.out_degree)).slice(0, 5);
    const fCount = new Map();
    C.state.payload.findings.forEach((f) => f.node_ids.forEach((id) => fCount.set(id, (fCount.get(id) || 0) + 1)));
    const mkChips = (list) => list.length === 0 ? "<span class=\"meta-text\">None</span>"
      : "<div class=\"chip-list\">" + list.map((n) => "<button class=\"node-chip\" type=\"button\" data-inv-node=\"" + esc(n.id) + "\" title=\"" + esc(n.label + (n.path ? " (" + n.path + ")" : "") + " [" + n.id + "]") + "\">" + esc(n.label) + "</button>").join("") + "</div>";

    const insightsHtml = "<div class=\"insight-grid\">" +
      "<div class=\"insight-card\"><div class=\"insight-title\">Co-loaded Context Groups (" + coLoaded.length + ")</div>" +
        (coLoaded.length === 0 ? "<div class=\"meta-text\">No co_loaded groups configured.</div>"
          : coLoaded.map((g) => "<div class=\"insight-row\"><span class=\"mono\" title=\"" + esc(g.name + " \u2014 " + g.node_ids.length + " files (CO-LOADED)") + "\">" + esc(g.name) + " (" + g.node_ids.length + ")</span><span class=\"mono\" title=\"" + esc(fmtNum(g.total_bytes_crlf) + " bytes / " + fmtNum(g.total_estimated_tokens) + " estimated tokens") + "\">" + fmtBytes(g.total_bytes_crlf) + " &middot; " + fmtNum(g.total_estimated_tokens) + " tok</span></div>").join("")) + "</div>" +
      "<div class=\"insight-card\"><div class=\"insight-title\">Orphan Nodes (" + orphans.length + ")</div>" + mkChips(orphans) + "</div>" +
      "<div class=\"insight-card\"><div class=\"insight-title\">Read-Only Files (" + readOnly.length + ")</div>" + mkChips(readOnly) + "</div>" +
      "<div class=\"insight-card\"><div class=\"insight-title\">Coupling Hotspots (Top 5)</div>" +
        hotspots.map((n) => "<div class=\"insight-row\"><button class=\"link-btn mono\" type=\"button\" data-inv-node=\"" + esc(n.id) + "\" title=\"" + esc(n.label + (n.path ? " (" + n.path + ")" : "") + " [" + n.id + "]") + "\">" + esc(n.label) + "</button><span class=\"mono\">" + (n.in_degree + n.out_degree) + " deg</span></div>").join("") + "</div></div>";

    const s = C.state.invSort;
    const rows = concrete.map((n) => ({
      node: n, path: n.path || n.label, type: n.type, bytes: n.bytes_crlf ?? 0, lines: n.lines ?? 0, tokens: n.estimated_tokens ?? 0,
      pct: n.budget && !n.budget.exempt && typeof n.budget.utilization_pct === "number" ? n.budget.utilization_pct : -1,
      deg: n.in_degree + n.out_degree, findings: fCount.get(n.id) || 0, healthRank: SEV_ORDER[n.health] ?? 4,
    })).sort((a, b) => {
      const cmp = typeof a[s.key] === "string" ? a[s.key].localeCompare(b[s.key]) : a[s.key] - b[s.key];
      return s.dir === "asc" ? cmp : -cmp;
    });
    const th = (k, l, num) => "<th data-sort-key=\"" + k + "\"" + (num ? " class=\"num\"" : "") + ">" + l + (s.key === k ? (s.dir === "asc" ? " \u25b2" : " \u25bc") : "") + "</th>";
    const bodyHtml = rows.map((r) => {
      const n = r.node;
      const pctStr = n.budget && n.budget.exempt ? "Exempt" : r.pct >= 0 ? r.pct.toFixed(1) + "%" : "\u2014";
      return "<tr data-inv-node=\"" + esc(n.id) + "\" title=\"" + esc(n.label + " (" + r.path + ")") + "\"><td class=\"cell-path mono\" title=\"" + esc((n.read_only ? "[RO] " : "") + r.path) + "\">" + (n.read_only ? "[RO] " : "") + esc(r.path) +
        "</td><td title=\"" + esc(r.type) + "\">" + esc(r.type) + "</td><td class=\"num mono\">" + fmtNum(r.bytes) + "</td><td class=\"num mono\">" + fmtNum(r.lines) +
        "</td><td class=\"num mono\">" + fmtNum(r.tokens) + "</td><td class=\"num mono\">" + pctStr + "</td><td class=\"num mono\">" + n.in_degree + " / " + n.out_degree +
        "</td><td class=\"num mono\">" + r.findings + "</td><td><span class=\"badge b-" + esc(n.health) + "\">" + esc(n.health) + "</span></td></tr>";
    }).join("");

    root.innerHTML = insightsHtml + "<div class=\"table-wrap\"><table class=\"data-table\"><thead><tr>" +
      th("path", "File") + th("type", "Type") + th("bytes", "Bytes (CRLF)", true) + th("lines", "Lines", true) +
      th("tokens", "Est. Tokens", true) + th("pct", "% Budget", true) + th("deg", "In / Out", true) + th("findings", "Findings", true) + th("healthRank", "Health") +
      "</tr></thead><tbody>" + bodyHtml + "</tbody></table></div>";

    root.querySelectorAll("[data-sort-key]").forEach((hdr) => hdr.addEventListener("click", () => {
      const key = hdr.getAttribute("data-sort-key");
      C.state.invSort = s.key === key ? { key, dir: s.dir === "asc" ? "desc" : "asc" } : { key, dir: key === "path" || key === "type" ? "asc" : "desc" };
      renderBudgets();
    }));
    root.querySelectorAll("[data-inv-node]").forEach((el) => el.addEventListener("click", () => selectAndInspectNode(el.getAttribute("data-inv-node"))));
  }

  function selectAndInspectNode(nodeId) {
    if (!nodeId || !C.state.nodesById.has(nodeId)) return;
    C.state.selectedNodeId = nodeId;
    switchTab("inspector");
    if (C.graph) C.graph.focusNodes([nodeId]);
  }

  function highlightFindingById(findingId) {
    const f = C.state.payload.findings.find((x) => x.id === findingId);
    if (!f) return;
    if (filterFindings([f]).length === 0) C.state.filters = emptyFilters();
    switchTab("findings");
    renderHeader();
    renderFindings();
    const card = document.querySelector("[data-finding-id=\"" + CSS.escape(findingId) + "\"]");
    if (card) { card.scrollIntoView({ behavior: "smooth", block: "center" }); card.classList.remove("pulse-highlight"); void card.offsetWidth; card.classList.add("pulse-highlight"); }
    if (C.graph) C.graph.focusFinding(f);
  }

  function initSplitDivider() {
    const divider = document.getElementById("split-divider");
    const canvasPane = document.getElementById("canvas-pane");
    const workspace = document.getElementById("workspace");
    let dragging = false;
    divider.addEventListener("mousedown", (e) => { e.preventDefault(); dragging = true; divider.classList.add("dragging"); });
    window.addEventListener("mousemove", (e) => {
      if (!dragging) return;
      const rect = workspace.getBoundingClientRect();
      canvasPane.style.flex = "0 0 " + Math.min(Math.max(320, rect.width - 326), Math.max(320, e.clientX - rect.left)) + "px";
      if (C.graph) C.graph.resize();
    });
    window.addEventListener("mouseup", () => { if (!dragging) return; dragging = false; divider.classList.remove("dragging"); if (C.graph) C.graph.resize(); });
  }

  function wireGlobalEvents() {
    document.getElementById("btn-theme-toggle").addEventListener("click", () => applyTheme(C.state.theme === "dark" ? "light" : "dark"));
    document.querySelectorAll("[data-filter-severity]").forEach((btn) => btn.addEventListener("click", () => {
      const val = btn.getAttribute("data-filter-severity");
      C.state.filters.severity = C.state.filters.severity === val ? "all" : val;
      C.state.filters.quickFocus = "all";
      switchTab("findings"); renderHeader(); renderFindings();
    }));
    document.querySelectorAll("[data-filter-origin]").forEach((btn) => btn.addEventListener("click", () => {
      const val = btn.getAttribute("data-filter-origin");
      C.state.filters.origin = C.state.filters.origin === val ? "all" : val;
      C.state.filters.quickFocus = "all";
      switchTab("findings"); renderHeader(); renderFindings();
    }));
    const trustBtn = document.getElementById("grounding-badge");
    const popover = document.getElementById("grounding-popover");
    trustBtn.addEventListener("click", (e) => { e.stopPropagation(); popover.hidden = !popover.hidden; trustBtn.setAttribute("aria-expanded", !popover.hidden ? "true" : "false"); });
    document.addEventListener("click", (e) => { if (!popover.hidden && !e.target.closest(".trust-anchor")) { popover.hidden = true; trustBtn.setAttribute("aria-expanded", "false"); } });
    document.getElementById("active-diff-pill").addEventListener("click", () => switchTab("diff"));
    document.querySelectorAll(".tab-btn").forEach((btn) => btn.addEventListener("click", () => switchTab(btn.getAttribute("data-tab"))));
  }

  function initApp() {
    const payload = JSON.parse(document.getElementById("cog-audit-data").textContent);
    C.state = {
      payload, profileSlug: slugify(payload.meta.profile_name),
      nodesById: new Map(payload.nodes.map((n) => [n.id, n])),
      activeLens: "risk", activeTab: "findings", activeDiff: payload.diff || null,
      clientDiffLoaded: false, selectedNodeId: null,
      theme: storageGet("cog-audit:theme") === "light" ? "light" : "dark",
      filters: emptyFilters(), invSort: { key: "bytes", dir: "desc" }, triage: {},
    };
    C.state.triage = loadTriage();
    applyTheme(C.state.theme);
    renderHeader(); renderFindings(); renderInspector(); renderBudgets();
    if (C.diffExport) C.diffExport.init();
    if (C.graph) C.graph.init();
    initSplitDivider(); wireGlobalEvents();
  }

  C.ui = { esc, slugify, fmtNum, fmtBytes, fmtTimestamp, showToast, getTriageStatus, renderHeader, renderFindings, renderInspector, renderBudgets, switchTab, selectAndInspectNode, highlightFindingById };
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", initApp); else initApp();
})();
