(function () {
  "use strict";

  const C = (window.CogAudit = window.CogAudit || {});
  const SEV_RANK = { critical: 4, high: 3, medium: 2, low: 1 };
  const SEV_BADGE = { critical: "CRIT", high: "HIGH", medium: "MED", low: "LOW" };
  const SEV_COLOR = { critical: "#ef4444", high: "#f97316", medium: "#eab308", low: "#38bdf8" };
  const COL_W = 285, ROW_H = 148, ART_ROW_H = 86;

  let cyFlows = null, selectedFlowId = null, flowMode = "understand", selectedEl = null, wired = false;

  const esc = (v) => (C.ui && C.ui.esc ? C.ui.esc(v) : String(v ?? "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;"));
  const getAuditScope = () => (C.state && C.state.payload && C.state.payload.meta && C.state.payload.meta.audit_scope) || "defects_only";
  const getFlows = () => (C.state && C.state.payload && Array.isArray(C.state.payload.execution_flows) ? C.state.payload.execution_flows : []);
  const getFlowById = (id) => getFlows().find((f) => f.id === id) || getFlows()[0] || null;
  const truncate = (text, max) => { const s = String(text || "").trim(); return s.length > max ? s.slice(0, max - 1) + "\u2026" : s; };

  function themePalette() {
    const light = C.state && C.state.theme === "light";
    return {
      bg: light ? "#f1f5f9" : "#111827", text: light ? "#0f172a" : "#f1f5f9",
      stepBg: light ? "#ffffff" : "#1e293b", stepBorder: light ? "#0284c7" : "#38bdf8",
      artBg: light ? "#faf5ff" : "#241633", artBorder: light ? "#7c3aed" : "#a855f7",
      bndBg: light ? "rgba(217,119,6,0.06)" : "rgba(234,179,8,0.07)", bndBorder: light ? "#d97706" : "#eab308",
      ctrlEdge: light ? "#475569" : "#94a3b8", writeEdge: light ? "#7c3aed" : "#c084fc", readEdge: light ? "#0284c7" : "#38bdf8",
    };
  }

  function findingsMap() {
    return new Map(((C.state && C.state.payload && C.state.payload.findings) || []).map((f) => [f.id, f]));
  }

  function distinctFindingIds(flow) {
    const set = new Set();
    if (flow && Array.isArray(flow.steps)) flow.steps.forEach((s) => (s.related_finding_ids || []).forEach((id) => set.add(id)));
    return Array.from(set);
  }

  function highestSeverity(ids, fMap) {
    let best = null;
    (ids || []).forEach((id) => {
      const f = fMap.get(id);
      if (f && (!best || (SEV_RANK[f.severity] || 0) > (SEV_RANK[best] || 0))) best = f.severity;
    });
    return best;
  }

  function pickPrimaryFindingId(ids, fMap) {
    let bestId = null, bestRank = -1;
    (ids || []).forEach((id) => {
      const f = fMap.get(id), r = f ? (SEV_RANK[f.severity] || 0) : 0;
      if (bestId === null || r > bestRank) { bestId = id; bestRank = r; }
    });
    return bestId;
  }

  function buildStyles() {
    const p = themePalette();
    return [
      { selector: "node.flow-boundary", style: {
        label: "data(displayLabel)", color: p.bndBorder, "font-size": 10.5, "font-weight": 700,
        "text-valign": "top", "text-halign": "center", "text-margin-y": -8, padding: 24,
        shape: "round-rectangle", "background-color": p.bndBg, "border-color": p.bndBorder,
        "border-width": 1.8, "border-style": "dashed", "overlay-opacity": 0,
      } },
      { selector: "node.flow-step", style: {
        label: "data(displayLabel)", color: p.text, "font-size": 10.5,
        "font-family": "ui-sans-serif, system-ui, sans-serif", "text-valign": "center", "text-halign": "center",
        "text-wrap": "wrap", "text-max-width": 176, width: 196, height: 88, shape: "round-rectangle",
        "background-color": p.stepBg, "border-color": p.stepBorder, "border-width": 2, "overlay-opacity": 0,
      } },
      { selector: "node.flow-artifact", style: {
        label: "data(displayLabel)", color: p.text, "font-size": 9.8,
        "font-family": "ui-monospace, SFMono-Regular, Menlo, Consolas, monospace", "text-valign": "center",
        "text-halign": "center", "text-wrap": "wrap", "text-max-width": 168, width: 184, height: 48,
        shape: "cut-rectangle", "background-color": p.artBg, "border-color": p.artBorder, "border-width": 1.8, "overlay-opacity": 0,
      } },
      { selector: "node.debug-dim", style: { opacity: 0.3 } },
      { selector: "node.debug-critical", style: { "border-color": SEV_COLOR.critical, "border-width": 4, opacity: 1 } },
      { selector: "node.debug-high", style: { "border-color": SEV_COLOR.high, "border-width": 4, opacity: 1 } },
      { selector: "node.debug-medium", style: { "border-color": SEV_COLOR.medium, "border-width": 3.5, opacity: 1 } },
      { selector: "node.debug-low", style: { "border-color": SEV_COLOR.low, "border-width": 3.5, opacity: 1 } },
      { selector: "node:selected", style: { "border-width": 4, "underlay-color": p.stepBorder, "underlay-opacity": 0.18, "underlay-padding": 5 } },
      { selector: "edge.flow-control", style: {
        width: 2.2, "line-color": p.ctrlEdge, "target-arrow-color": p.ctrlEdge,
        "target-arrow-shape": "triangle", "curve-style": "bezier", opacity: 0.85, "arrow-scale": 0.9,
      } },
      { selector: "edge.flow-data-write", style: {
        label: "writes", "font-size": 8.5, color: p.writeEdge, "text-rotation": "autorotate",
        "text-background-color": p.bg, "text-background-opacity": 0.88, "text-background-padding": 2,
        width: 1.6, "line-color": p.writeEdge, "target-arrow-color": p.writeEdge,
        "target-arrow-shape": "triangle", "line-style": "dashed", "curve-style": "bezier", opacity: 0.82,
      } },
      { selector: "edge.flow-data-read", style: {
        label: "reads", "font-size": 8.5, color: p.readEdge, "text-rotation": "autorotate",
        "text-background-color": p.bg, "text-background-opacity": 0.88, "text-background-padding": 2,
        width: 1.6, "line-color": p.readEdge, "target-arrow-color": p.readEdge,
        "target-arrow-shape": "triangle", "line-style": "dashed", "curve-style": "bezier", opacity: 0.82,
      } },
      { selector: "edge.debug-dim", style: { opacity: 0.14 } },
      { selector: "edge.debug-hit", style: { opacity: 0.96, width: 2.4 } },
    ];
  }

  function buildFlowElements(flow) {
    const fMap = findingsMap(), isDebug = flowMode === "debug", steps = flow.steps || [];
    const phases = Array.from(new Set(steps.map((s) => s.phase))).sort((a, b) => a - b);
    const stepsByPhase = new Map(phases.map((ph) => [ph, []]));
    steps.forEach((s) => stepsByPhase.get(s.phase).push(s));

    const elements = [], boundaries = new Set();
    steps.forEach((s) => { if (s.isolation_boundary) boundaries.add(s.isolation_boundary); });
    boundaries.forEach((b) => elements.push({
      group: "nodes", classes: "flow-boundary",
      data: { id: "bnd:" + b, boundary: b, displayLabel: "Boundary: " + b },
    }));

    let maxStepY = 0;
    const artifactCols = new Map(), artifactFindingIds = new Map();
    const recordArt = (art, colIdx, relIds) => {
      if (!artifactCols.has(art)) artifactCols.set(art, []);
      artifactCols.get(art).push(colIdx);
      if (!artifactFindingIds.has(art)) artifactFindingIds.set(art, new Set());
      (relIds || []).forEach((id) => artifactFindingIds.get(art).add(id));
    };

    phases.forEach((ph, colIdx) => {
      stepsByPhase.get(ph).forEach((s, rowIdx) => {
        const y = 90 + rowIdx * ROW_H;
        if (y > maxStepY) maxStepY = y;
        const actorNode = C.state.nodesById.get(s.actor_node_id);
        const actorLabel = actorNode ? actorNode.label : s.actor_node_id;
        const relIds = s.related_finding_ids || [], sev = highestSeverity(relIds, fMap);
        const loadCount = (s.loads_node_ids || []).length;
        const head = s.step_id + " \u00b7 P" + s.phase + (isDebug && sev ? " [" + SEV_BADGE[sev] + "]" : "");
        const loadLine = loadCount > 0 ? "\nloads: " + loadCount + (loadCount === 1 ? " node" : " nodes") : "";
        const label = head + "\n" + truncate(actorLabel, 26) + "\n" + truncate(s.action, 44) + loadLine;
        const data = { id: "step:" + s.step_id, kind: "step", flowId: flow.id, stepId: s.step_id, step: s, actorLabel, displayLabel: label, sev };
        if (s.isolation_boundary) data.parent = "bnd:" + s.isolation_boundary;
        elements.push({ group: "nodes", classes: "flow-step" + (isDebug ? (sev ? " debug-" + sev : " debug-dim") : ""), data, position: { x: 150 + colIdx * COL_W, y } });
        (s.writes_artifacts || []).forEach((a) => recordArt(a, colIdx, relIds));
        (s.reads_artifacts || []).forEach((a) => recordArt(a, colIdx, relIds));
      });
    });

    const artLaneY = maxStepY + 170, laneSlots = new Map();
    Array.from(artifactCols.keys()).sort().forEach((art) => {
      const cols = artifactCols.get(art), avgCol = cols.reduce((acc, v) => acc + v, 0) / cols.length;
      const slotKey = Math.round(avgCol * 2), row = laneSlots.get(slotKey) || 0;
      laneSlots.set(slotKey, row + 1);
      const sev = highestSeverity(Array.from(artifactFindingIds.get(art)), fMap);
      elements.push({
        group: "nodes", classes: "flow-artifact" + (isDebug ? (sev ? " debug-" + sev : " debug-dim") : ""),
        data: { id: "art:" + art, kind: "artifact", flowId: flow.id, artifact: art, displayLabel: truncate(art, 28), sev },
        position: { x: 150 + avgCol * COL_W, y: artLaneY + row * ART_ROW_H },
      });
    });

    for (let i = 0; i < phases.length - 1; i++) {
      stepsByPhase.get(phases[i]).forEach((a) => stepsByPhase.get(phases[i + 1]).forEach((b) => {
        const hit = isDebug && ((a.related_finding_ids || []).length > 0 || (b.related_finding_ids || []).length > 0);
        elements.push({
          group: "edges", classes: "flow-control" + (isDebug ? (hit ? " debug-hit" : " debug-dim") : ""),
          data: { id: "ctrl:" + a.step_id + "->" + b.step_id, source: "step:" + a.step_id, target: "step:" + b.step_id, kind: "control" },
        });
      }));
    }

    steps.forEach((s) => {
      const cls = isDebug ? ((s.related_finding_ids || []).length > 0 ? " debug-hit" : " debug-dim") : "";
      (s.writes_artifacts || []).forEach((art) => elements.push({
        group: "edges", classes: "flow-data-write" + cls,
        data: { id: "wr:" + s.step_id + "->" + art, source: "step:" + s.step_id, target: "art:" + art, kind: "writes", artifact: art },
      }));
      (s.reads_artifacts || []).forEach((art) => elements.push({
        group: "edges", classes: "flow-data-read" + cls,
        data: { id: "rd:" + art + "->" + s.step_id, source: "art:" + art, target: "step:" + s.step_id, kind: "reads", artifact: art },
      }));
    });
    return elements;
  }

  function syncTrustPill() {
    const pill = document.getElementById("flow-trust-pill");
    if (!pill) return;
    const fg = C.state.payload.meta && C.state.payload.meta.flows_grounding;
    if (!fg) { pill.hidden = true; return; }
    const total = (fg.verified || 0) + (fg.auto_shifted || 0) + (fg.unverified || 0);
    pill.hidden = false;
    pill.classList.remove("trust-green", "trust-amber", "trust-red");
    if (fg.unverified > 0) {
      pill.classList.add("trust-red"); pill.textContent = "Flow evidence: " + fg.unverified + " unverified";
    } else if (fg.auto_shifted > 0) {
      pill.classList.add("trust-amber"); pill.textContent = "Flow evidence: " + fg.verified + "/" + total + " verified \u00b7 " + fg.auto_shifted + " shifted";
    } else {
      pill.classList.add("trust-green"); pill.textContent = "Flow evidence: " + fg.verified + "/" + total + " verified";
    }
    pill.title = "Routing evidence — Verified: " + fg.verified + " | Auto-shifted: " + fg.auto_shifted + " | Unverified: " + fg.unverified;
  }

  function syncSubToolbar(flow) {
    const sel = document.getElementById("flow-selector"), flows = getFlows();
    if (sel) {
      sel.innerHTML = flows.map((f) => "<option value=\"" + esc(f.id) + "\"" + (flow && f.id === flow.id ? " selected" : "") + ">" + esc(f.id + " \u00b7 " + f.name) + "</option>").join("");
      sel.disabled = flows.length === 0;
    }
    const relCount = flow ? distinctFindingIds(flow).length : 0;
    if (relCount === 0 && flowMode === "debug") flowMode = "understand";
    const uBtn = document.getElementById("btn-flow-understand"), dBtn = document.getElementById("btn-flow-debug");
    if (uBtn) { uBtn.classList.toggle("active", flowMode === "understand"); uBtn.setAttribute("aria-pressed", flowMode === "understand" ? "true" : "false"); }
    if (dBtn) {
      dBtn.textContent = "Debug Overlay (" + relCount + ")"; dBtn.disabled = relCount === 0;
      dBtn.classList.toggle("active", flowMode === "debug"); dBtn.setAttribute("aria-pressed", flowMode === "debug" ? "true" : "false");
      dBtn.title = relCount === 0 ? "No findings linked to this flow" : "Highlight " + relCount + " linked finding(s)";
    }
    syncTrustPill();
  }

  function renderSelectedFlow() {
    const emptyEl = document.getElementById("flows-empty-state"), cyEl = document.getElementById("cy-flows");
    const scope = getAuditScope(), flows = getFlows(), flow = getFlowById(selectedFlowId);
    if (flow) selectedFlowId = flow.id;
    syncSubToolbar(flow);

    if (scope === "defects_only" || flows.length === 0 || !flow) {
      if (cyEl) cyEl.hidden = true;
      if (emptyEl) {
        emptyEl.hidden = false;
        const isSkipped = scope === "defects_only";
        document.getElementById("flows-empty-title").textContent = isSkipped ? "Execution flow mapping skipped for this run" : "No execution flows recorded for this repository";
        document.getElementById("flows-empty-subtitle").textContent = isSkipped ? "Re-run with --flows <flows.json> to populate Lens 5." : (C.state.payload.flows_summary || "Static repository without operational orchestration flows.");
      }
      return;
    }
    if (emptyEl) emptyEl.hidden = true;
    if (cyEl) cyEl.hidden = false;
    if (!cyFlows) {
      cyFlows = window.cytoscape({ container: cyEl, elements: [], style: buildStyles() });
      cyFlows.on("mouseover", "node.flow-step, node.flow-artifact", (evt) => {
        if (C.tooltip && C.tooltip.showFlowNode) C.tooltip.showFlowNode(evt.target.data(), evt, getFlowById(selectedFlowId), cyFlows);
      });
      cyFlows.on("mousemove", "node.flow-step, node.flow-artifact", (evt) => {
        if (C.tooltip && C.tooltip.position) C.tooltip.position(evt, cyFlows);
      });
      cyFlows.on("mouseout pan zoom drag grab", () => { if (C.tooltip) C.tooltip.hide(); });
      cyFlows.on("tap", "node", (evt) => {
        if (C.tooltip) C.tooltip.hide();
        const d = evt.target.data();
        if (d.kind === "step") {
          selectedEl = { kind: "step", flowId: d.flowId, stepId: d.stepId };
          if (flowMode === "debug" && d.step.related_finding_ids && d.step.related_finding_ids.length > 0) {
            const targetFid = pickPrimaryFindingId(d.step.related_finding_ids, findingsMap());
            if (targetFid && C.ui.highlightFindingById) { C.ui.highlightFindingById(targetFid); return; }
          }
          C.ui.switchTab("inspector");
        } else if (d.kind === "artifact") {
          selectedEl = { kind: "artifact", flowId: d.flowId, artifact: d.artifact };
          C.ui.switchTab("inspector");
        }
      });
    }
    if (C.tooltip) C.tooltip.hide();
    cyFlows.elements().remove(); cyFlows.add(buildFlowElements(flow)); cyFlows.resize(); cyFlows.fit(cyFlows.elements(), 44);
  }

  function renderStepInspector(root) {
    if (!selectedEl) return;
    const flow = getFlowById(selectedEl.flowId);
    if (!flow) return;
    const fMap = findingsMap();
    if (selectedEl.kind === "artifact") {
      const art = selectedEl.artifact;
      const writers = flow.steps.filter((s) => (s.writes_artifacts || []).includes(art));
      const readers = flow.steps.filter((s) => (s.reads_artifacts || []).includes(art));
      const mkSteps = (list) => list.length === 0 ? "<div class=\"meta-text\">None</div>" : "<div class=\"conn-list\">" +
        list.map((s) => "<button class=\"conn-item\" type=\"button\" data-pick-step=\"" + esc(s.step_id) + "\"><span class=\"mono\"><strong>" + esc(s.step_id) + "</strong> (P" + s.phase + ")</span><span>" + esc(truncate(s.action, 44)) + "</span></button>").join("") + "</div>";
      root.innerHTML = "<div class=\"inspector-card\"><div class=\"badge-row\" style=\"margin-bottom:6px\"><span class=\"badge b-drift\">Runtime Artifact</span><span class=\"badge b-slate mono\">" + esc(flow.id) + "</span></div>" +
        "<h3 class=\"finding-title mono\" style=\"margin-bottom:6px\">" + esc(art) + "</h3>" +
        "<div class=\"insight-title\" style=\"margin-top:8px\">Written By (" + writers.length + ")</div>" + mkSteps(writers) +
        "<div class=\"insight-title\" style=\"margin-top:8px\">Read By (" + readers.length + ")</div>" + mkSteps(readers) + "</div>";
      root.querySelectorAll("[data-pick-step]").forEach((btn) => btn.addEventListener("click", () => {
        selectedEl = { kind: "step", flowId: flow.id, stepId: btn.getAttribute("data-pick-step") }; renderStepInspector(root);
      }));
      return;
    }

    const step = flow.steps.find((s) => s.step_id === selectedEl.stepId);
    if (!step) return;
    const actor = C.state.nodesById.get(step.actor_node_id);
    const chips = (ids, attr) => !ids || ids.length === 0 ? "<span class=\"meta-text\">None</span>"
      : "<div class=\"chip-list\">" + ids.map((id) => "<button class=\"node-chip\" type=\"button\" " + attr + "=\"" + esc(id) + "\">" + esc(id) + "</button>").join("") + "</div>";
    const evHtml = (step.routing_evidence || []).map((ev) => {
      const cite = ev.path + ":L" + ev.line_start + (ev.line_end !== ev.line_start ? "-L" + ev.line_end : ""), st = ev.grounding_status || "verified";
      const extra = st === "auto_shifted" && ev.original_lines ? "<span class=\"badge b-auto_shifted\">originally L" + esc(ev.original_lines) + "</span>"
        : st === "unverified" ? "<span class=\"badge b-unverified\">[UNVERIFIED_EVIDENCE]</span>" : "<span class=\"badge b-verified\">Verified</span>";
      return "<div class=\"evidence-item\"><div class=\"evidence-cite\"><code class=\"mono\">" + esc(cite) + "</code>" + extra + "</div><pre class=\"evidence-quote\"><code>" + esc(ev.quote) + "</code></pre></div>";
    }).join("");
    const fChips = (step.related_finding_ids || []).length === 0 ? "<span class=\"meta-text\">None</span>"
      : "<div class=\"chip-list\">" + step.related_finding_ids.map((id) => {
          const f = fMap.get(id);
          return "<button class=\"node-chip badge b-" + esc(f ? f.severity : "slate") + "\" type=\"button\" data-flow-finding=\"" + esc(id) + "\">" + esc(id + (f ? " \u00b7 " + f.severity.toUpperCase() : "")) + "</button>";
        }).join("") + "</div>";

    root.innerHTML = "<div class=\"inspector-card\"><div class=\"badge-row\" style=\"margin-bottom:6px\">" +
        "<span class=\"badge b-low mono\">" + esc(flow.id) + "</span><span class=\"badge b-slate mono\">" + esc(step.step_id) + "</span>" +
        "<span class=\"badge b-slate\">Phase " + step.phase + "</span>" +
        (step.isolation_boundary ? "<span class=\"badge b-medium\">Boundary: " + esc(step.isolation_boundary) + "</span>" : "") + "</div>" +
      "<h3 class=\"finding-title\" style=\"margin-bottom:6px\">" + esc(step.action) + "</h3><div class=\"kv-grid\">" +
        "<span class=\"kv-key\">Flow</span><span class=\"kv-val\">" + esc(flow.name) + "</span>" +
        "<span class=\"kv-key\">Actor</span><span class=\"kv-val\"><button class=\"link-btn mono\" type=\"button\" data-flow-node=\"" + esc(step.actor_node_id) + "\">" + esc(step.actor_node_id) + "</button>" + (actor && actor.path ? " <span class=\"meta-text mono\">(" + esc(actor.path) + ")</span>" : "") + "</span>" +
        "<span class=\"kv-key\">Loads Nodes</span><span class=\"kv-val\">" + chips(step.loads_node_ids, "data-flow-node") + "</span>" +
        "<span class=\"kv-key\">Reads</span><span class=\"kv-val\">" + chips(step.reads_artifacts, "data-flow-art") + "</span>" +
        "<span class=\"kv-key\">Writes</span><span class=\"kv-val\">" + chips(step.writes_artifacts, "data-flow-art") + "</span>" +
        "<span class=\"kv-key\">Findings</span><span class=\"kv-val\">" + fChips + "</span></div></div>" +
      "<div class=\"inspector-card\"><div class=\"insight-title\">Routing Evidence (" + (step.routing_evidence || []).length + ")</div>" + evHtml + "</div>";

    root.querySelectorAll("[data-flow-node]").forEach((b) => b.addEventListener("click", () => C.ui.selectAndInspectNode(b.getAttribute("data-flow-node"))));
    root.querySelectorAll("[data-flow-art]").forEach((b) => b.addEventListener("click", () => { selectedEl = { kind: "artifact", flowId: flow.id, artifact: b.getAttribute("data-flow-art") }; renderStepInspector(root); }));
    root.querySelectorAll("[data-flow-finding]").forEach((b) => b.addEventListener("click", () => C.ui.highlightFindingById(b.getAttribute("data-flow-finding"))));
  }

  function formatFlowsMarkdown(payload) {
    const flows = payload && Array.isArray(payload.execution_flows) ? payload.execution_flows : [];
    const summary = payload && typeof payload.flows_summary === "string" ? payload.flows_summary.trim() : "";
    const auditSum = payload && ((payload.meta && typeof payload.meta.audit_summary === "string" && payload.meta.audit_summary) || (typeof payload.audit_summary === "string" && payload.audit_summary) || "").trim();
    const scope = (payload && payload.meta && payload.meta.audit_scope) || "defects_only";
    if (flows.length === 0 && !summary && scope === "defects_only") return "";
    const lines = ["## Execution Flows (" + flows.length + ")", ""];
    if (summary && summary !== auditSum) lines.push(summary, "");
    flows.forEach((f) => {
      lines.push("### " + f.id + ": " + f.name, "- **Trigger:** " + f.trigger, "- **Entry Node:** `" + f.entry_node_id + "`", "");
      (f.steps || []).forEach((s, idx) => {
        const extras = [];
        if (s.isolation_boundary) extras.push("Boundary: `" + s.isolation_boundary + "`");
        if (s.reads_artifacts && s.reads_artifacts.length) extras.push("Reads: " + s.reads_artifacts.map((a) => "`" + a + "`").join(", "));
        if (s.writes_artifacts && s.writes_artifacts.length) extras.push("Writes: " + s.writes_artifacts.map((a) => "`" + a + "`").join(", "));
        if (s.loads_node_ids && s.loads_node_ids.length) extras.push("Loads: " + s.loads_node_ids.map((n) => "`" + n + "`").join(", "));
        lines.push((idx + 1) + ". **`" + s.step_id + "` (Phase " + s.phase + ")** — `" + s.actor_node_id + "`: " + s.action + (extras.length ? " *(" + extras.join(" | ") + ")*" : ""));
      });
      lines.push("");
    });
    return lines.join("\n").trimEnd();
  }

  function wireControls() {
    if (wired) return;
    wired = true;
    const sel = document.getElementById("flow-selector");
    if (sel) sel.addEventListener("change", () => { selectedFlowId = sel.value; selectedEl = null; renderSelectedFlow(); });
    document.querySelectorAll("[data-flow-mode]").forEach((btn) => btn.addEventListener("click", () => {
      if (btn.disabled) return;
      flowMode = btn.getAttribute("data-flow-mode"); renderSelectedFlow();
    }));
  }

  C.flows = {
    getAuditScope, show: () => { wireControls(); renderSelectedFlow(); },
    hide: () => { if (C.tooltip) C.tooltip.hide(); const e = document.getElementById("flows-empty-state"), c = document.getElementById("cy-flows"); if (e) e.hidden = true; if (c) c.hidden = true; },
    hasSelection: () => selectedEl !== null, clearSelection: () => { selectedEl = null; },
    renderStepInspector, formatFlowsMarkdown,
    resize: () => { if (cyFlows) cyFlows.resize(); },
    fit: () => { if (cyFlows && cyFlows.elements().length) cyFlows.fit(cyFlows.elements(), 44); },
    zoomIn: () => { if (cyFlows) cyFlows.zoom({ level: cyFlows.zoom() * 1.25, renderedPosition: { x: cyFlows.width() / 2, y: cyFlows.height() / 2 } }); },
    zoomOut: () => { if (cyFlows) cyFlows.zoom({ level: cyFlows.zoom() * 0.8, renderedPosition: { x: cyFlows.width() / 2, y: cyFlows.height() / 2 } }); },
    exportPng: () => {
      if (!cyFlows || cyFlows.elements().length === 0) return;
      const a = document.createElement("a");
      a.href = cyFlows.png({ full: true, scale: 2, bg: themePalette().bg });
      a.download = C.state.profileSlug + "-" + (selectedFlowId || "flows") + ".png";
      document.body.appendChild(a); a.click(); a.remove(); C.ui.showToast("Exported " + a.download);
    },
    onThemeChange: () => { if (cyFlows) cyFlows.style(buildStyles()).update(); },
  };
})();
