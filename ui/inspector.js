(function () {
  "use strict";

  const C = (window.CogAudit = window.CogAudit || {});
  const SEV_ORDER = { critical: 0, high: 1, medium: 2, low: 3, ok: 4 };

  function renderInspector() {
    const ui = C.ui;
    const esc = ui.esc;
    const fmtNum = ui.fmtNum;
    const fmtBytes = ui.fmtBytes;
    const root = document.getElementById("tab-inspector");
    if (C.state.activeLens === "flows" && C.flows && C.flows.hasSelection && C.flows.hasSelection()) {
      C.flows.renderStepInspector(root);
      return;
    }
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
    root.querySelectorAll("[data-nav-node]").forEach((btn) => btn.addEventListener("click", () => ui.selectAndInspectNode(btn.getAttribute("data-nav-node"))));
    root.querySelectorAll("[data-nav-finding]").forEach((btn) => btn.addEventListener("click", () => ui.highlightFindingById(btn.getAttribute("data-nav-finding"))));
  }

  function renderBudgets() {
    const ui = C.ui;
    const esc = ui.esc;
    const fmtNum = ui.fmtNum;
    const fmtBytes = ui.fmtBytes;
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
    root.querySelectorAll("[data-inv-node]").forEach((el) => el.addEventListener("click", () => ui.selectAndInspectNode(el.getAttribute("data-inv-node"))));
  }

  C.inspector = { renderInspector, renderBudgets };
})();
