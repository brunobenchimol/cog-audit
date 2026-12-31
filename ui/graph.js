(function () {
  "use strict";

  const C = (window.CogAudit = window.CogAudit || {});
  const SHAPE_MAP = {
    architecture_rule: "hexagon", persona: "round-rectangle", skill: "round-tag",
    playbook: "cut-rectangle", workflow: "cut-rectangle", spec: "rectangle",
    tool_dep: "octagon", state_artifact: "diamond", gap_virtual: "round-rectangle", doc: "ellipse",
  };
  const ISOLATION_EDGES = new Set(["quarantined_from", "overlaps", "writes_conflict", "contradicts"]);
  const LENS_KEYS = ["risk", "isolation", "budget", "topology"];

  let cy = null;
  let topoDepth = "all";
  let enabledEdgeTypes = null;

  function themePalette() {
    const light = C.state.theme === "light";
    return {
      bg: light ? "#f1f5f9" : "#111827",
      text: light ? "#0f172a" : "#f1f5f9",
      nodeBg: light ? "#ffffff" : "#1e293b",
      nodeBorder: light ? "#64748b" : "#475569",
      coBg: light ? "rgba(2,132,199,0.08)" : "rgba(56,189,248,0.09)",
      coBorder: light ? "#0284c7" : "#38bdf8",
      exBg: light ? "rgba(71,85,105,0.08)" : "rgba(148,163,184,0.08)",
      exBorder: light ? "#64748b" : "#94a3b8",
      gapBg: light ? "#fef2f2" : "#2b1218",
      artBg: light ? "#faf5ff" : "#241633",
    };
  }

  function budgetColor(node) {
    const b = node.budget;
    if (!b || b.exempt || typeof b.utilization_pct !== "number") return "#64748b";
    if (b.utilization_pct > 100) return "#ef4444";
    if (b.utilization_pct >= 85) return "#eab308";
    if (b.utilization_pct >= 70) return "#38bdf8";
    return "#22c55e";
  }

  function buildStyles() {
    const p = themePalette();
    return [
      {
        selector: "node",
        style: {
          label: "data(displayLabel)", color: p.text, "font-size": 10.5,
          "font-family": "ui-sans-serif, system-ui, sans-serif", "text-valign": "bottom",
          "text-margin-y": 5, "text-wrap": "ellipsis", "text-max-width": 130,
          "background-color": p.nodeBg, "border-color": p.nodeBorder, "border-width": 2,
          shape: "ellipse", width: "data(size)", height: "data(size)", "overlay-opacity": 0,
        },
      },
      { selector: "node[shape]", style: { shape: "data(shape)" } },
      { selector: "node[health='critical']", style: { "border-color": "#ef4444", "border-width": 3 } },
      { selector: "node[health='high']", style: { "border-color": "#f97316", "border-width": 3 } },
      { selector: "node[health='medium']", style: { "border-color": "#eab308", "border-width": 2.5 } },
      { selector: "node[health='low']", style: { "border-color": "#38bdf8", "border-width": 2.5 } },
      { selector: "node[?isAnchor]", style: { "border-width": 4 } },
      { selector: "node[type='gap_virtual']", style: { "border-style": "dashed", "border-color": "#ef4444", "border-width": 2.5, "background-color": p.gapBg } },
      { selector: "node[type='state_artifact']", style: { "border-color": "#a855f7", "background-color": p.artBg } },
      { selector: "node[fillColor]", style: { "background-color": "data(fillColor)", "border-color": "data(fillColor)", "border-width": 2 } },
      {
        selector: "node.compound",
        style: {
          "text-valign": "top", "text-halign": "center", "text-margin-y": -8,
          "text-wrap": "wrap", "text-max-width": 280,
          "font-size": 11, "font-weight": 700, padding: 20, shape: "round-rectangle",
          "background-color": p.coBg, "border-color": p.coBorder, "border-width": 2, "border-style": "solid",
        },
      },
      { selector: "node.compound-exclusive", style: { "background-color": p.exBg, "border-color": p.exBorder, "border-style": "dashed" } },
      { selector: "node:selected", style: { "border-color": "#38bdf8", "border-width": 4 } },
      {
        selector: "edge",
        style: {
          width: 1.2, "line-color": "#64748b", "target-arrow-color": "#64748b",
          "target-arrow-shape": "triangle", "curve-style": "bezier", opacity: 0.45, "arrow-scale": 0.85,
        },
      },
      { selector: "edge.subtle", style: { opacity: 0.25 } },
      { selector: "edge[relation='contradicts']", style: { "line-color": "#ef4444", "target-arrow-color": "#ef4444", width: 3, opacity: 0.95, "line-style": "solid" } },
      { selector: "edge[relation='writes_conflict']", style: { "line-color": "#dc2626", "target-arrow-color": "#dc2626", width: 3.5, opacity: 0.98, "underlay-color": "#7f1d1d", "underlay-opacity": 0.45, "underlay-padding": 1.5 } },
      { selector: "edge[relation='quarantined_from']", style: { "line-color": "#f97316", "target-arrow-color": "#f97316", width: 2.5, opacity: 0.95, "line-style": "dashed", "target-arrow-shape": "tee" } },
      { selector: "edge[relation='overlaps']", style: { "line-color": "#eab308", "target-arrow-color": "#eab308", "source-arrow-color": "#eab308", "source-arrow-shape": "triangle", width: 2.5, opacity: 0.95 } },
      { selector: "edge[relation='drifts_from']", style: { "line-color": "#a855f7", "target-arrow-color": "#a855f7", width: 2.5, opacity: 0.95, "line-style": "dotted" } },
      { selector: "edge[relation='missing_coverage']", style: { "line-color": "#ef4444", "target-arrow-color": "#ef4444", width: 2.5, opacity: 0.95, "line-style": "dotted", "target-arrow-fill": "hollow" } },
      { selector: "edge:selected", style: { opacity: 1, width: 4 } },
      { selector: ".dimmed", style: { opacity: 0.12 } },
      { selector: ".blast-in", style: { "border-color": "#22c55e", "line-color": "#22c55e", "target-arrow-color": "#22c55e", opacity: 0.95 } },
      { selector: ".blast-out", style: { "border-color": "#38bdf8", "line-color": "#38bdf8", "target-arrow-color": "#38bdf8", opacity: 0.95 } },
      { selector: ".blast-focus", style: { "border-color": "#f59e0b", "border-width": 4, opacity: 1 } },
    ];
  }

  function makeNodeEl(n, extra) {
    return {
      group: "nodes",
      data: Object.assign({
        id: n.id, displayLabel: (n.read_only ? "[RO] " : "") + n.label,
        shape: SHAPE_MAP[n.type] || "ellipse", type: n.type, health: n.health,
        isAnchor: Boolean(n.is_anchor), size: n.is_anchor ? 40 : 34,
      }, extra || {}),
    };
  }

  function makeEdgeEl(e, cls) {
    return {
      group: "edges", classes: cls || "",
      data: { id: e.id, source: e.source, target: e.target, relation: e.relation, origin: e.origin, severity: e.severity, summary: e.summary, sourceLine: e.source_line },
    };
  }

  function computeHopDistances(edges) {
    const anchors = C.state.payload.nodes.filter((n) => n.is_anchor).map((n) => n.id);
    if (anchors.length === 0) return null;
    const adj = new Map();
    edges.forEach((e) => {
      if (!adj.has(e.source)) adj.set(e.source, []);
      if (!adj.has(e.target)) adj.set(e.target, []);
      adj.get(e.source).push(e.target);
      adj.get(e.target).push(e.source);
    });
    const dist = new Map();
    const queue = [];
    anchors.forEach((a) => { dist.set(a, 0); queue.push(a); });
    while (queue.length > 0) {
      const cur = queue.shift();
      const d = dist.get(cur);
      (adj.get(cur) || []).forEach((nxt) => { if (!dist.has(nxt)) { dist.set(nxt, d + 1); queue.push(nxt); } });
    }
    return dist;
  }

  function buildLensElements(lens) {
    const allNodes = C.state.payload.nodes;
    const allEdges = C.state.payload.edges;
    const elements = [];

    if (lens === "risk") {
      const riskEdges = allEdges.filter((e) => e.origin === "semantic");
      const keepIds = new Set();
      riskEdges.forEach((e) => { keepIds.add(e.source); keepIds.add(e.target); });
      allNodes.forEach((n) => {
        if (n.health !== "ok" || n.type === "gap_virtual" || n.type === "state_artifact") keepIds.add(n.id);
      });
      allNodes.filter((n) => keepIds.has(n.id)).forEach((n) => elements.push(makeNodeEl(n)));
      riskEdges.filter((e) => keepIds.has(e.source) && keepIds.has(e.target)).forEach((e) => elements.push(makeEdgeEl(e)));
      return { elements, defaultLayout: "cose", emptyRisk: keepIds.size === 0 && riskEdges.length === 0 };
    }

    if (lens === "isolation") {
      const groups = C.state.payload.context_groups || [];
      const parentByNode = new Map();
      // Prefer co_loaded as primary Cytoscape compound parent when a node belongs to multiple groups.
      const ordered = groups.slice().sort((a, b) => (a.mode === "co_loaded" ? -1 : 1) - (b.mode === "co_loaded" ? -1 : 1));
      const usedParents = new Set();
      ordered.forEach((g) => g.node_ids.forEach((id) => {
        if (!parentByNode.has(id) && C.state.nodesById.has(id)) {
          parentByNode.set(id, "cg:" + g.name);
          usedParents.add(g.name);
        }
      }));
      ordered.filter((g) => usedParents.has(g.name)).forEach((g) => {
        elements.push({
          group: "nodes",
          classes: g.mode === "co_loaded" ? "compound" : "compound compound-exclusive",
          data: { id: "cg:" + g.name, groupName: g.name, displayLabel: g.name + " [" + (g.mode === "co_loaded" ? "CO-LOADED" : "MUTUALLY EXCLUSIVE") + "]", size: 36 },
        });
      });
      const isoEdges = allEdges.filter((e) => ISOLATION_EDGES.has(e.relation));
      const keepIds = new Set(parentByNode.keys());
      isoEdges.forEach((e) => {
        const s = C.state.nodesById.get(e.source);
        const t = C.state.nodesById.get(e.target);
        if (s && s.type === "state_artifact") keepIds.add(s.id);
        if (t && t.type === "state_artifact") keepIds.add(t.id);
      });
      allNodes.filter((n) => keepIds.has(n.id)).forEach((n) => {
        const parent = parentByNode.get(n.id);
        elements.push(makeNodeEl(n, parent ? { parent } : {}));
      });
      isoEdges.filter((e) => keepIds.has(e.source) && keepIds.has(e.target)).forEach((e) => elements.push(makeEdgeEl(e)));
      return { elements, defaultLayout: "cose", emptyRisk: false };
    }

    if (lens === "budget") {
      const concrete = allNodes.filter((n) => !n.virtual);
      const bytes = concrete.map((n) => n.bytes_crlf ?? 0);
      const minB = Math.min.apply(null, bytes.concat([0]));
      const span = Math.max(1, Math.max.apply(null, bytes.concat([1])) - minB);
      const keepIds = new Set(concrete.map((n) => n.id));
      concrete.forEach((n) => {
        const size = Math.round(28 + (((n.bytes_crlf ?? 0) - minB) / span) * 40);
        elements.push(makeNodeEl(n, { size, fillColor: budgetColor(n) }));
      });
      allEdges.filter((e) => e.relation === "depends_on" && keepIds.has(e.source) && keepIds.has(e.target))
        .forEach((e) => elements.push(makeEdgeEl(e, "subtle")));
      return { elements, defaultLayout: "concentric", emptyRisk: false };
    }

    const dist = topoDepth === "all" ? null : computeHopDistances(allEdges);
    const maxH = topoDepth === "all" ? Infinity : Number(topoDepth);
    const keepIds = new Set();
    allNodes.forEach((n) => {
      if (!dist) { keepIds.add(n.id); return; }
      const d = dist.get(n.id);
      if (d !== undefined && d <= maxH) keepIds.add(n.id);
    });
    allNodes.filter((n) => keepIds.has(n.id)).forEach((n) => elements.push(makeNodeEl(n)));
    allEdges.filter((e) => keepIds.has(e.source) && keepIds.has(e.target) && (!enabledEdgeTypes || enabledEdgeTypes.has(e.relation)))
      .forEach((e) => elements.push(makeEdgeEl(e)));
    return { elements, defaultLayout: "breadthfirst", emptyRisk: false };
  }

  function layoutConfig(name) {
    if (name === "breadthfirst") {
      const roots = cy ? cy.nodes().filter((n) => n.data("isAnchor")) : null;
      return { name: "breadthfirst", directed: true, padding: 36, spacingFactor: 1.25, roots: roots && roots.length > 0 ? roots : undefined, animate: false };
    }
    if (name === "concentric") {
      return { name: "concentric", padding: 36, minNodeSpacing: 26, animate: false, concentric: (n) => n.data("size") || 30, levelWidth: () => 12 };
    }
    return { name: "cose", padding: 40, nodeRepulsion: () => 12000, idealEdgeLength: () => 95, animate: false, randomize: false };
  }

  function runLayout(name) {
    if (!cy || cy.elements().length === 0) return;
    cy.layout(layoutConfig(name)).run();
    cy.fit(cy.elements(), 44);
  }

  function renderEdgeTypeChips() {
    const wrap = document.getElementById("edge-type-chips");
    const rels = Array.from(new Set(C.state.payload.edges.map((e) => e.relation))).sort();
    if (!enabledEdgeTypes) enabledEdgeTypes = new Set(rels);
    wrap.innerHTML = "<span class=\"sub-label\">Edges:</span>" + rels.map((r) =>
      "<button class=\"chip-btn" + (enabledEdgeTypes.has(r) ? " active" : "") + "\" type=\"button\" data-edge-rel=\"" + C.ui.esc(r) + "\">" + C.ui.esc(r) + "</button>"
    ).join("");
    wrap.querySelectorAll("[data-edge-rel]").forEach((btn) => btn.addEventListener("click", () => {
      const rel = btn.getAttribute("data-edge-rel");
      if (enabledEdgeTypes.has(rel)) enabledEdgeTypes.delete(rel); else enabledEdgeTypes.add(rel);
      renderLens("topology", true);
    }));
  }

  function renderLens(lens, preserveLayout) {
    C.state.activeLens = lens;
    clearBlastRadius();
    document.querySelectorAll(".lens-btn").forEach((btn) => {
      const active = btn.getAttribute("data-lens") === lens;
      btn.classList.toggle("active", active);
      btn.setAttribute("aria-selected", active ? "true" : "false");
    });
    document.getElementById("topology-controls").hidden = lens !== "topology";
    if (lens === "topology") renderEdgeTypeChips();

    const built = buildLensElements(lens);
    document.getElementById("risk-empty-state").hidden = !built.emptyRisk;
    const layoutSel = document.getElementById("layout-select");
    const chosenLayout = preserveLayout ? layoutSel.value : built.defaultLayout;
    layoutSel.value = chosenLayout;

    cy.elements().remove();
    if (C.tooltip) C.tooltip.hide();
    if (built.elements.length > 0) {
      cy.add(built.elements);
      runLayout(chosenLayout);
    }
  }

  function updateBlastBar(nodeId) {
    const node = C.state.nodesById.get(nodeId);
    const bar = document.getElementById("blast-radius-bar");
    if (!node) { bar.hidden = true; return; }
    const nameEl = document.getElementById("blast-node-name");
    nameEl.textContent = node.label;
    nameEl.title = node.label + (node.path ? " (" + node.path + ")" : node.virtual ? " (virtual)" : "");
    bar.hidden = false;
  }

  function clearBlastRadius() {
    if (cy) cy.elements().removeClass("dimmed blast-in blast-out blast-focus");
    document.getElementById("blast-radius-bar").hidden = true;
  }

  function isolateBlastRadius(nodeId, hops) {
    if (!cy) return;
    if (!cy.getElementById(nodeId).length) renderLens("topology");
    const root = cy.getElementById(nodeId);
    if (!root.length) return;
    cy.elements().removeClass("dimmed blast-in blast-out blast-focus");
    const collect = (stepFn, limit) => {
      let frontier = root;
      let acc = cy.collection();
      for (let i = 0; i < limit; i++) {
        const next = stepFn(frontier).difference(acc).difference(root);
        if (next.length === 0) break;
        acc = acc.union(next);
        frontier = next;
      }
      return acc;
    };
    const limit = hops === "all" ? 50 : Number(hops);
    const inc = collect((els) => els.incomers(), limit);
    const out = collect((els) => els.outgoers(), limit);
    const keep = root.union(inc).union(out);
    cy.elements().not(keep).addClass("dimmed");
    inc.addClass("blast-in");
    out.addClass("blast-out");
    root.addClass("blast-focus");
    updateBlastBar(nodeId);
    cy.fit(keep, 60);
  }

  function focusNodes(nodeIds) {
    if (!cy || !nodeIds || nodeIds.length === 0) return;
    if (nodeIds.some((id) => !cy.getElementById(id).length)) renderLens("topology");
    let sel = cy.collection();
    nodeIds.forEach((id) => { sel = sel.union(cy.getElementById(id)); });
    if (sel.length === 0) return;
    cy.elements().unselect();
    sel.select();
    cy.animate({ fit: { eles: sel, padding: 60 }, duration: 250 });
  }

  function focusFinding(finding) {
    if (!cy || !finding) return;
    if (finding.node_ids.some((id) => !cy.getElementById(id).length) && C.state.activeLens !== "risk") renderLens("risk");
    if (finding.node_ids.some((id) => !cy.getElementById(id).length)) renderLens("topology");
    let sel = cy.collection();
    const idSet = new Set(finding.node_ids);
    finding.node_ids.forEach((id) => { sel = sel.union(cy.getElementById(id)); });
    cy.edges().forEach((e) => {
      if (e.data("origin") === "semantic" && idSet.has(e.data("source")) && idSet.has(e.data("target"))) sel = sel.union(e);
    });
    if (sel.length === 0) return;
    cy.elements().unselect();
    sel.select();
    cy.animate({ fit: { eles: sel, padding: 60 }, duration: 260 });
  }

  function wireSearch() {
    const input = document.getElementById("graph-search");
    const list = document.getElementById("search-results");
    let matches = [];
    input.addEventListener("input", () => {
      const q = input.value.trim().toLowerCase();
      if (!q) { list.hidden = true; matches = []; return; }
      matches = C.state.payload.nodes.filter((n) =>
        n.label.toLowerCase().includes(q) || n.id.toLowerCase().includes(q) || (n.path || "").toLowerCase().includes(q)
      ).slice(0, 12);
      if (matches.length === 0) { list.hidden = true; return; }
      list.innerHTML = matches.map((n) =>
        "<button class=\"search-item\" type=\"button\" data-pick-node=\"" + C.ui.esc(n.id) + "\" title=\"" + C.ui.esc(n.label + " — " + (n.path || n.id)) + "\">" +
        "<strong>" + C.ui.esc(n.label) + "</strong><span class=\"s-path mono\">" + C.ui.esc(n.path || n.id) + "</span></button>"
      ).join("");
      list.hidden = false;
      list.querySelectorAll("[data-pick-node]").forEach((btn) => btn.addEventListener("click", () => {
        list.hidden = true;
        C.ui.selectAndInspectNode(btn.getAttribute("data-pick-node"));
      }));
    });
    input.addEventListener("keydown", (e) => {
      if (e.key === "Enter" && matches.length > 0) { e.preventDefault(); list.hidden = true; C.ui.selectAndInspectNode(matches[0].id); }
      else if (e.key === "Escape") { list.hidden = true; input.blur(); }
    });
    document.addEventListener("click", (e) => { if (!e.target.closest(".search-wrap")) list.hidden = true; });
  }

  function exportPng() {
    if (!cy) return;
    const dataUrl = cy.png({ full: true, scale: 2, bg: themePalette().bg });
    const a = document.createElement("a");
    a.href = dataUrl;
    a.download = C.state.profileSlug + "-" + C.state.activeLens + ".png";
    document.body.appendChild(a);
    a.click();
    a.remove();
    C.ui.showToast("Exported " + a.download);
  }

  function init() {
    cy = window.cytoscape({ container: document.getElementById("cy"), elements: [], style: buildStyles() });
    if (C.tooltip) C.tooltip.bind(cy);
    cy.on("tap", "node", (evt) => {
      if (evt.target.hasClass("compound")) return;
      const id = evt.target.id();
      C.state.selectedNodeId = id;
      updateBlastBar(id);
      C.ui.switchTab("inspector");
    });
    cy.on("tap", "edge", (evt) => {
      const e = evt.target;
      if (e.data("origin") !== "semantic") return;
      const match = C.state.payload.findings.find((f) => f.node_ids.includes(e.data("source")) && f.node_ids.includes(e.data("target")));
      if (match) C.ui.highlightFindingById(match.id);
    });
    document.querySelectorAll(".lens-btn").forEach((btn) => btn.addEventListener("click", () => renderLens(btn.getAttribute("data-lens"))));
    document.querySelectorAll("[data-switch-lens]").forEach((btn) => btn.addEventListener("click", () => renderLens(btn.getAttribute("data-switch-lens"))));
    document.getElementById("layout-select").addEventListener("change", (e) => runLayout(e.target.value));
    document.getElementById("btn-fit-top").addEventListener("click", () => cy.fit(cy.elements(), 44));
    document.getElementById("btn-zoom-fit").addEventListener("click", () => cy.fit(cy.elements(), 44));
    document.getElementById("btn-zoom-in").addEventListener("click", () => cy.zoom({ level: cy.zoom() * 1.25, renderedPosition: { x: cy.width() / 2, y: cy.height() / 2 } }));
    document.getElementById("btn-zoom-out").addEventListener("click", () => cy.zoom({ level: cy.zoom() * 0.8, renderedPosition: { x: cy.width() / 2, y: cy.height() / 2 } }));
    document.getElementById("btn-export-png").addEventListener("click", exportPng);
    document.querySelectorAll("[data-depth]").forEach((btn) => btn.addEventListener("click", () => {
      topoDepth = btn.getAttribute("data-depth");
      document.querySelectorAll("[data-depth]").forEach((b) => b.classList.toggle("active", b === btn));
      renderLens("topology", true);
    }));
    document.querySelectorAll("[data-blast-mode]").forEach((btn) => btn.addEventListener("click", () => {
      const mode = btn.getAttribute("data-blast-mode");
      if (mode === "reset") { clearBlastRadius(); return; }
      if (C.state.selectedNodeId) isolateBlastRadius(C.state.selectedNodeId, mode);
    }));
    const legBtn = document.getElementById("legend-toggle");
    const legBody = document.getElementById("legend-body");
    legBtn.addEventListener("click", () => {
      legBody.hidden = !legBody.hidden;
      legBtn.setAttribute("aria-expanded", !legBody.hidden ? "true" : "false");
    });
    document.addEventListener("keydown", (e) => {
      const tag = (e.target && e.target.tagName) || "";
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "k") { e.preventDefault(); document.getElementById("graph-search").focus(); return; }
      if (e.key === "Escape") {
        document.getElementById("md-modal").hidden = true;
        document.getElementById("grounding-popover").hidden = true;
        document.getElementById("grounding-badge").setAttribute("aria-expanded", "false");
        document.getElementById("search-results").hidden = true;
        if (C.tooltip) C.tooltip.hide();
        clearBlastRadius();
        cy.elements().unselect();
        return;
      }
      if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return;
      if (e.key === "/") { e.preventDefault(); document.getElementById("graph-search").focus(); }
      else if (["1", "2", "3", "4"].includes(e.key)) renderLens(LENS_KEYS[Number(e.key) - 1]);
    });
    window.addEventListener("resize", () => { if (cy) cy.resize(); });
    wireSearch();
    renderLens("risk");
  }

  C.graph = {
    init, renderLens, focusNodes, focusFinding, isolateBlastRadius,
    resize: () => { if (cy) cy.resize(); },
    onThemeChange: () => { if (cy) cy.style(buildStyles()).update(); },
  };
})();
