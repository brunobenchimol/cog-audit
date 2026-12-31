(function () {
  "use strict";

  const C = (window.CogAudit = window.CogAudit || {});

  const DARK_RAW_RAMP = ["#475569", "#0f766e", "#0284c7", "#6366f1", "#f59e0b"];
  const LIGHT_RAW_RAMP = ["#94a3b8", "#14b8a6", "#3b82f6", "#6366f1", "#ea580c"];
  const SEV_RANK = { critical: 0, high: 1, medium: 2, low: 3, ok: 4 };
  const cmpLex = (a, b) => (a < b ? -1 : a > b ? 1 : 0);

  function hasActiveBudgets(concreteNodes) {
    return concreteNodes.some((n) => n.budget && !n.budget.exempt && typeof n.budget.utilization_pct === "number");
  }

  function rawSizeColor(bytesCrlf, minBytes, maxBytes, isLight) {
    const ramp = isLight ? LIGHT_RAW_RAMP : DARK_RAW_RAMP;
    const span = Math.max(1, maxBytes - minBytes);
    const ratio = Math.max(0, Math.min(1, ((bytesCrlf ?? 0) - minBytes) / span));
    return ramp[Math.min(ramp.length - 1, Math.floor(ratio * ramp.length))];
  }

  function computeHopDistances(nodes, edges) {
    const anchors = nodes.filter((n) => n.is_anchor).map((n) => n.id);
    if (anchors.length === 0) return null;
    const adj = new Map();
    edges.forEach((e) => {
      if (!adj.has(e.source)) adj.set(e.source, []);
      if (!adj.has(e.target)) adj.set(e.target, []);
      adj.get(e.source).push(e.target);
      adj.get(e.target).push(e.source);
    });
    const dist = new Map(), queue = [];
    anchors.forEach((a) => { dist.set(a, 0); queue.push(a); });
    while (queue.length > 0) {
      const cur = queue.shift(), d = dist.get(cur);
      (adj.get(cur) || []).forEach((nxt) => { if (!dist.has(nxt)) { dist.set(nxt, d + 1); queue.push(nxt); } });
    }
    return dist;
  }

  function sortNodesByPriority(nodes) {
    return nodes.slice().sort((a, b) => {
      const aAnc = a.data("isAnchor") ? 0 : 1;
      const bAnc = b.data("isAnchor") ? 0 : 1;
      if (aAnc !== bAnc) return aAnc - bAnc;
      const sa = SEV_RANK[a.data("health")] ?? 4;
      const sb = SEV_RANK[b.data("health")] ?? 4;
      if (sa !== sb) return sa - sb;
      return cmpLex(String(a.data("displayLabel") || a.id()), String(b.data("displayLabel") || b.id()));
    });
  }

  function buildUndirectedAdj(cy, nodeIdsSet) {
    const adj = new Map();
    nodeIdsSet.forEach((id) => adj.set(id, []));
    cy.edges().forEach((e) => {
      const s = e.data("source");
      const t = e.data("target");
      if (!nodeIdsSet.has(s) || !nodeIdsSet.has(t) || s === t) return;
      adj.get(s).push(t);
      adj.get(t).push(s);
    });
    return adj;
  }

  /**
   * Lens 1 (Risk): deterministic component-grouped spaced grid so 10-20+ risk
   * nodes and their bottom labels never collide.
   */
  function riskLayout(cy) {
    const nodes = cy.nodes().filter((n) => !n.hasClass("compound"));
    const positions = {};
    if (nodes.length === 0) return { name: "preset", positions, padding: 56, animate: false };

    const idSet = new Set(nodes.map((n) => n.id()));
    const nodeById = new Map(nodes.map((n) => [n.id(), n]));
    const adj = buildUndirectedAdj(cy, idSet);

    const visited = new Set();
    const components = [];
    sortNodesByPriority(nodes).forEach((startNode) => {
      const sid = startNode.id();
      if (visited.has(sid)) return;
      const comp = [];
      const queue = [sid];
      visited.add(sid);
      while (queue.length > 0) {
        const cur = queue.shift();
        comp.push(nodeById.get(cur));
        (adj.get(cur) || []).forEach((nxt) => {
          if (!visited.has(nxt)) {
            visited.add(nxt);
            queue.push(nxt);
          }
        });
      }
      components.push(comp);
    });

    components.sort((a, b) => b.length - a.length);

    const cellW = 195;
    const cellH = 122;
    const gutterX = 80;
    const gutterY = 74;
    const rowWidthLimit = Math.max(820, Math.ceil(Math.sqrt(nodes.length)) * cellW * 1.4);

    let cursorX = 0;
    let cursorY = 0;
    let rowMaxH = 0;

    components.forEach((comp) => {
      const cols = Math.max(1, Math.min(4, Math.ceil(Math.sqrt(comp.length))));
      const rows = Math.ceil(comp.length / cols);
      const boxW = cols * cellW;
      const boxH = rows * cellH;

      if (cursorX > 0 && cursorX + boxW > rowWidthLimit) {
        cursorX = 0;
        cursorY += rowMaxH + gutterY;
        rowMaxH = 0;
      }

      comp.forEach((node, idx) => {
        const c = idx % cols;
        const r = Math.floor(idx / cols);
        positions[node.id()] = {
          x: cursorX + c * cellW + cellW / 2,
          y: cursorY + r * cellH + cellH / 2,
        };
      });

      cursorX += boxW + gutterX;
      if (boxH > rowMaxH) rowMaxH = boxH;
    });

    return { name: "preset", positions, padding: 56, animate: false };
  }

  /**
   * Lens 2 (Isolation & Context): strictly partitioned compound grid layout.
   * Each context_group parent box occupies a non-overlapping sector with wide
   * gutters; ungrouped nodes (e.g., state_artifact) sit in a dedicated row.
   */
  function isolationLayout(cy) {
    const positions = {};
    const parents = cy.nodes(".compound").slice().sort((a, b) => {
      const aCo = a.hasClass("compound-exclusive") ? 1 : 0;
      const bCo = b.hasClass("compound-exclusive") ? 1 : 0;
      if (aCo !== bCo) return aCo - bCo;
      const diff = b.children().length - a.children().length;
      if (diff !== 0) return diff;
      return cmpLex(a.id(), b.id());
    });

    const cellW = 180;
    const cellH = 110;
    const padX = 40;
    const padTop = 58;
    const padBottom = 38;
    const gutterX = 110;
    const gutterY = 92;

    const specs = parents.map((parent) => {
      const children = sortNodesByPriority(parent.children().toArray());
      const count = Math.max(1, children.length);
      const cols = Math.max(1, Math.min(4, Math.ceil(Math.sqrt(count))));
      const rows = Math.ceil(count / cols);
      return {
        parent,
        children,
        cols,
        boxW: cols * cellW + padX * 2,
        boxH: rows * cellH + padTop + padBottom,
      };
    });

    const totalArea = specs.reduce((s, x) => s + (x.boxW + gutterX) * (x.boxH + gutterY), 0);
    const maxRowW = Math.max(
      specs.reduce((m, x) => Math.max(m, x.boxW), 0),
      Math.sqrt(totalArea) * 1.45,
    );

    let cursorX = 0;
    let cursorY = 0;
    let rowMaxH = 0;
    let maxSpanW = 0;

    specs.forEach((sp) => {
      if (cursorX > 0 && cursorX + sp.boxW > maxRowW) {
        cursorX = 0;
        cursorY += rowMaxH + gutterY;
        rowMaxH = 0;
      }

      sp.children.forEach((child, idx) => {
        const c = idx % sp.cols;
        const r = Math.floor(idx / sp.cols);
        positions[child.id()] = {
          x: cursorX + padX + c * cellW + cellW / 2,
          y: cursorY + padTop + r * cellH + cellH / 2,
        };
      });

      const endX = cursorX + sp.boxW;
      if (endX > maxSpanW) maxSpanW = endX;
      cursorX = endX + gutterX;
      if (sp.boxH > rowMaxH) rowMaxH = sp.boxH;
    });

    const ungrouped = sortNodesByPriority(
      cy.nodes().filter((n) => !n.hasClass("compound") && !n.data("parent")).toArray(),
    );
    if (ungrouped.length > 0) {
      const extCols = Math.max(1, Math.min(6, ungrouped.length));
      const extRowW = extCols * 190;
      const startX = Math.max(0, (maxSpanW - extRowW) / 2);
      const baseY = specs.length > 0 ? cursorY + rowMaxH + 115 : 0;

      ungrouped.forEach((node, idx) => {
        const c = idx % extCols;
        const r = Math.floor(idx / extCols);
        positions[node.id()] = {
          x: startX + c * 190 + 95,
          y: baseY + r * 116 + 58,
        };
      });
    }

    return { name: "preset", positions, padding: 56, animate: false };
  }

  /**
   * Lens 4 (Full Topology): concentric radial-by-hop-depth rings rooted at
   * anchor nodes, scaling each ring's radius to avoid label collisions even
   * on 50-60 node repositories.
   */
  function depthRingLayout(cy) {
    const nodes = cy.nodes().filter((n) => !n.hasClass("compound")).toArray();
    const positions = {};
    if (nodes.length === 0) return { name: "preset", positions, padding: 58, animate: false };

    const idSet = new Set(nodes.map((n) => n.id()));
    const nodeById = new Map(nodes.map((n) => [n.id(), n]));
    const adj = buildUndirectedAdj(cy, idSet);

    let roots = nodes.filter((n) => n.data("isAnchor"));
    if (roots.length === 0) {
      roots = [nodes.slice().sort((a, b) => (adj.get(b.id()) || []).length - (adj.get(a.id()) || []).length)[0]];
    }

    const depthById = new Map();
    const queue = [];
    sortNodesByPriority(roots).forEach((r) => {
      depthById.set(r.id(), 0);
      queue.push(r.id());
    });

    while (queue.length > 0) {
      const cur = queue.shift();
      const d = depthById.get(cur);
      const nexts = (adj.get(cur) || []).slice().sort(cmpLex);
      nexts.forEach((nxt) => {
        if (!depthById.has(nxt)) {
          depthById.set(nxt, d + 1);
          queue.push(nxt);
        }
      });
    }

    let maxConnectedDepth = 0;
    depthById.forEach((d) => { if (d > maxConnectedDepth) maxConnectedDepth = d; });
    const outerDepth = maxConnectedDepth + 1;

    const rings = new Map();
    nodes.forEach((n) => {
      const d = depthById.has(n.id()) ? depthById.get(n.id()) : outerDepth;
      if (!rings.has(d)) rings.set(d, []);
      rings.get(d).push(n);
    });

    const ringDepths = Array.from(rings.keys()).sort((a, b) => a - b);
    const angleById = new Map();
    let prevRadius = 0;
    const minArc = 165;
    const minRingGap = 155;

    ringDepths.forEach((d, ringIdx) => {
      const ringNodes = rings.get(d);
      // Order nodes by average angle of already-placed neighbors for cleaner rays.
      ringNodes.sort((a, b) => {
        const avgAngle = (node) => {
          const angles = (adj.get(node.id()) || [])
            .map((nid) => angleById.get(nid))
            .filter((val) => typeof val === "number");
          if (angles.length === 0) return 99;
          return angles.reduce((s, v) => s + v, 0) / angles.length;
        };
        const aa = avgAngle(a);
        const ab = avgAngle(b);
        if (aa !== ab) return aa - ab;
        return cmpLex(String(a.data("type") || ""), String(b.data("type") || "")) || cmpLex(a.id(), b.id());
      });

      const k = ringNodes.length;
      if (d === 0 && k === 1) {
        const only = nodeById.get(ringNodes[0].id());
        if (only) {
          positions[only.id()] = { x: 0, y: 0 };
          angleById.set(only.id(), -Math.PI / 2);
        }
        prevRadius = 0;
        return;
      }

      const requiredR = (k * minArc) / (2 * Math.PI);
      const radius = Math.max(
        prevRadius + minRingGap,
        requiredR,
        d === 0 ? 110 : 195,
      );
      const phase = -Math.PI / 2 + (ringIdx % 2 === 1 ? Math.PI / Math.max(2, k) : 0);

      ringNodes.forEach((node, i) => {
        const theta = phase + (i / k) * 2 * Math.PI;
        positions[node.id()] = {
          x: Math.round(Math.cos(theta) * radius),
          y: Math.round(Math.sin(theta) * radius),
        };
        angleById.set(node.id(), theta);
      });
      prevRadius = radius;
    });

    return { name: "preset", positions, padding: 58, animate: false };
  }

  C.layouts = { riskLayout, isolationLayout, depthRingLayout, hasActiveBudgets, rawSizeColor, computeHopDistances, DARK_RAW_RAMP, LIGHT_RAW_RAMP };
})();
