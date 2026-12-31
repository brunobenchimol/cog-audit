(function () {
  "use strict";

  const C = (window.CogAudit = window.CogAudit || {});

  const NODE_TYPE_LEGEND = {
    architecture_rule: { name: "Architecture Rule", meaning: "Top-level governance & system invariants." },
    persona: { name: "Persona", meaning: "Agent role, scope, or behavioral instructions." },
    skill: { name: "Skill", meaning: "Reusable procedure or specialized capability." },
    playbook: { name: "Playbook", meaning: "Step-by-step operational runbook." },
    workflow: { name: "Workflow", meaning: "Orchestrated multi-step process." },
    spec: { name: "Specification", meaning: "Authoritative contract or technical standard." },
    tool_dep: { name: "Tool Dependency", meaning: "External CLI, MCP server, or integration." },
    state_artifact: { name: "State Artifact", meaning: "Shared mutable file or memory state." },
    gap_virtual: { name: "Virtual Coverage Gap", meaning: "Referenced concept missing a concrete file." },
    doc: { name: "Documentation", meaning: "Reference guide or explanatory note." },
  };

  const EDGE_RELATION_LEGEND = {
    contradicts: "Direct conflict between instructions or invariants.",
    writes_conflict: "Uncoordinated writes to the same shared state artifact.",
    quarantined_from: "Isolation boundary separating contexts that must not interact.",
    overlaps: "Duplicated instructions causing drift or context-budget waste.",
    drifts_from: "Divergence from an authoritative anchor or specification.",
    missing_coverage: "Expected rule, handler, or specification coverage is absent.",
    depends_on: "Structural dependency required for execution or coherence.",
    triggers: "Structural invocation or workflow activation link.",
    references: "Structural cross-reference or citation between files.",
  };

  let tipEl = null;
  let boundCy = null;

  function ensureEl() {
    if (!tipEl) tipEl = document.getElementById("graph-tooltip");
    return tipEl;
  }

  function hide() {
    const el = ensureEl();
    if (el) el.hidden = true;
  }

  function getClientCoords(evt) {
    const orig = evt && evt.originalEvent;
    if (orig && typeof orig.clientX === "number" && typeof orig.clientY === "number") {
      return { x: orig.clientX, y: orig.clientY };
    }
    if (boundCy && evt && evt.renderedPosition) {
      const rect = boundCy.container().getBoundingClientRect();
      return { x: rect.left + evt.renderedPosition.x, y: rect.top + evt.renderedPosition.y };
    }
    return { x: 0, y: 0 };
  }

  function position(evt) {
    const el = ensureEl();
    if (!el || el.hidden) return;
    const pt = getClientCoords(evt);
    const pad = 10;
    const offset = 14;
    const w = el.offsetWidth;
    const h = el.offsetHeight;
    let x = pt.x + offset;
    let y = pt.y + offset;
    if (x + w + pad > window.innerWidth) x = pt.x - w - offset;
    if (y + h + pad > window.innerHeight) y = pt.y - h - offset;
    x = Math.max(pad, Math.min(x, window.innerWidth - w - pad));
    y = Math.max(pad, Math.min(y, window.innerHeight - h - pad));
    el.style.left = x + "px";
    el.style.top = y + "px";
  }

  function show(html, evt) {
    const el = ensureEl();
    if (!el || !html) { hide(); return; }
    el.innerHTML = html;
    el.hidden = false;
    position(evt);
  }

  function nodeTypeLabel(node) {
    const info = NODE_TYPE_LEGEND[node.type] || { name: node.type, meaning: "Repository graph node." };
    let title = info.name;
    if (node.type === "architecture_rule" && node.is_anchor) title = "Architecture Rule (Anchor)";
    else if (node.type === "spec" && node.read_only) title = "Synced Spec [Read-Only]";
    return { title, meaning: info.meaning };
  }

  function formatBudgetPct(node) {
    const b = node.budget;
    if (!b) return "No rule";
    if (b.exempt) return "Exempt";
    if (typeof b.utilization_pct === "number") return b.utilization_pct.toFixed(1) + "%";
    return "No rule";
  }

  function buildCompoundHtml(target) {
    const esc = C.ui.esc;
    const name = target.data("groupName") || String(target.id() || "").replace(/^cg:/, "");
    const groups = C.state.payload.context_groups || [];
    const g = groups.find((x) => x.name === name);
    const isCo = g ? g.mode === "co_loaded" : !target.hasClass("compound-exclusive");
    const modeLabel = isCo ? "CO-LOADED" : "MUTUALLY EXCLUSIVE";
    const modeDesc = isCo
      ? "CO-LOADED \u2014 files loaded together in the same context window; duplication is an overlap risk."
      : "MUTUALLY EXCLUSIVE \u2014 isolated workers that never coexist; shared guardrails are intentional.";
    const count = g ? g.node_ids.length : target.children().length;
    const tokenLine = isCo && g && typeof g.total_estimated_tokens === "number"
      ? "<span>Est. Tokens</span><span class=\"mono gt-val\">" + C.ui.fmtNum(g.total_estimated_tokens) + " tok (" + C.ui.fmtBytes(g.total_bytes_crlf) + ")</span>" : "";
    const inh = g && (g.anchor_inheritance === "inherited" || g.anchor_inheritance === "isolated") ? g.anchor_inheritance : null;
    const inhRow = inh ? "<span>Anchor inheritance</span><span class=\"mono gt-val\">" + esc(inh) + "</span>" : "";
    const inhNote = inh === "inherited" ? "<div class=\"gt-summary\">Root anchors co-load into this group.</div>"
      : inh === "isolated" ? "<div class=\"gt-summary\">Runs without root anchors; shared invariants must be restated.</div>" : "";
    return "<div class=\"gt-header\"><span class=\"gt-title mono\">" + esc(name) + "</span>" +
        "<span class=\"badge " + (isCo ? "b-low" : "b-slate") + "\">" + modeLabel + "</span></div>" +
      "<div class=\"gt-legend\">" + esc(modeDesc) + "</div>" + inhNote +
      "<div class=\"gt-metrics\"><span>Members</span><span class=\"mono gt-val\">" + C.ui.fmtNum(count) + "</span>" +
        inhRow + tokenLine + "</div>";
  }

  function buildNodeHtml(target) {
    if (target.hasClass("compound")) return buildCompoundHtml(target);
    const esc = C.ui.esc;
    const node = C.state.nodesById.get(target.id());
    if (!node) return "";
    const tInfo = nodeTypeLabel(node);
    const sub = node.virtual ? (node.description || "Virtual node") : (node.path || node.id);
    const badges = "<span class=\"badge b-" + esc(node.health) + "\">" + esc(node.health.toUpperCase()) + "</span>" +
      (node.is_anchor ? "<span class=\"badge b-low\">Anchor</span>" : "") +
      (node.read_only ? "<span class=\"badge b-medium\">[RO]</span>" : "") +
      (node.virtual ? "<span class=\"badge b-drift\">Virtual</span>" : "");
    const metricsHtml = node.virtual
      ? ""
      : "<div class=\"gt-metrics\">" +
          "<span>Bytes (CRLF)</span><span class=\"mono gt-val\">" + C.ui.fmtNum(node.bytes_crlf) + " (" + C.ui.fmtBytes(node.bytes_crlf) + ")</span>" +
          "<span>Lines</span><span class=\"mono gt-val\">" + C.ui.fmtNum(node.lines) + "</span>" +
          "<span>% Budget</span><span class=\"mono gt-val\">" + esc(formatBudgetPct(node)) + "</span>" +
        "</div>";

    return "<div class=\"gt-header\">" +
        "<span class=\"gt-title\">" + esc(node.label) + "</span>" +
        "<div class=\"gt-badges\">" + badges + "</div>" +
      "</div>" +
      "<div class=\"gt-sub" + (node.virtual ? "" : " mono") + "\">" + esc(sub) + "</div>" +
      "<div class=\"gt-legend\"><strong>" + esc(tInfo.title) + "</strong> <span class=\"mono gt-type\">(" + esc(node.type) + ")</span> &mdash; " + esc(tInfo.meaning) + "</div>" +
      metricsHtml;
  }

  function buildEdgeHtml(target) {
    const esc = C.ui.esc;
    const d = target.data();
    const rel = d.relation || "references";
    const origin = d.origin || "structural";
    const meaning = EDGE_RELATION_LEGEND[rel] || "Graph connection between nodes.";
    const srcNode = C.state.nodesById.get(d.source);
    const tgtNode = C.state.nodesById.get(d.target);
    const srcLabel = srcNode ? srcNode.label : d.source;
    const tgtLabel = tgtNode ? tgtNode.label : d.target;
    const sevBadge = d.severity
      ? "<span class=\"badge b-" + esc(d.severity) + "\">" + esc(d.severity.toUpperCase()) + "</span>"
      : "";
    const relClass = origin === "semantic" ? "b-" + esc(d.severity || "high") : "b-slate";
    const detail = d.summary
      ? "<div class=\"gt-summary\">" + esc(d.summary) + "</div>"
      : typeof d.sourceLine === "number"
        ? "<div class=\"gt-sub mono\">Source line: L" + d.sourceLine + "</div>"
        : "";

    return "<div class=\"gt-header\">" +
        "<div class=\"gt-badges\"><span class=\"badge " + relClass + "\">" + esc(rel) + "</span>" + sevBadge +
        "<span class=\"badge b-slate\">" + esc(origin) + "</span></div>" +
      "</div>" +
      "<div class=\"gt-legend\">" + esc(meaning) + "</div>" +
      "<div class=\"gt-flow\"><strong>" + esc(srcLabel) + "</strong> &rarr; <strong>" + esc(tgtLabel) + "</strong></div>" +
      detail;
  }

  function bind(cy) {
    boundCy = cy;
    cy.on("mouseover", "node", (evt) => show(buildNodeHtml(evt.target), evt));
    cy.on("mousemove", "node", position);
    cy.on("mouseout", "node", hide);
    cy.on("mouseover", "edge", (evt) => show(buildEdgeHtml(evt.target), evt));
    cy.on("mousemove", "edge", position);
    cy.on("mouseout", "edge", hide);
    cy.on("pan zoom drag grab", hide);
    window.addEventListener("blur", hide);
  }

  C.tooltip = { bind, hide, NODE_TYPE_LEGEND, EDGE_RELATION_LEGEND };
})();
