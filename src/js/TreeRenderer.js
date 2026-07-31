/**
 * TreeRenderer - Handles SVG rendering and interaction
 */

// Module-level cache of graph responses, keyed by full request URL (params
// included). Shared by every renderer so reopening the overlay — or toggling an
// option back to a previous combo — renders from memory with no network round
// trip. Bounded by a simple FIFO cap; genealogical graphs are small JSON.
const GRAPH_CACHE = new Map();
const GRAPH_CACHE_MAX = 24;

function cacheGraph(key, graph) {
  GRAPH_CACHE.set(key, graph);
  if (GRAPH_CACHE.size > GRAPH_CACHE_MAX) {
    GRAPH_CACHE.delete(GRAPH_CACHE.keys().next().value);
  }
}

export default class TreeRenderer {
  constructor(svgElement, options = {}) {
    this.svg = svgElement;
    this.config = {
      nodeSize: options.nodeSize || 100,
      genSpacing: options.genSpacing || 170,
      siblingSpacing: options.siblingSpacing || 190,
      cardW: options.cardW || 168,
      cardH: options.cardH || 84,
      ...options,
    };
    this.svgNS = 'http://www.w3.org/2000/svg';

    this.scale = 1;
    this.panX = 0;
    this.panY = 0;
    this.currentGraph = null;
    this.onSelect = options.onSelect || null;
    this.selectedXref = null;
    // Set of xrefs whose outward branch (further from root) is collapsed/hidden.
    this.collapsed = new Set();
    this.lastRoot = null;
    this.loading = svgElement.parentElement?.querySelector('[data-loading]');
    this.truncatedNotice = svgElement.parentElement?.querySelector('[data-truncated]');

    const stage = svgElement.parentElement;
    this.minimap = stage ? stage.querySelector('[data-itree-minimap]') : null;
    this.minimapSvg = stage ? stage.querySelector('[data-itree-minimap-svg]') : null;
    this.minimapViewport = null;

    this.setupEventHandlers();
    this.setupMinimap();
  }

  /**
   * Load and render graph from server
   */
  loadGraph(graphUrl, params = {}) {
    const url = new URL(graphUrl, window.location.origin);
    Object.keys(params).forEach((key) => {
      url.searchParams.set(key, params[key]);
    });
    const cacheKey = url.toString();

    // Cache hit (reopen / repeated option combo): render synchronously, no fetch.
    if (GRAPH_CACHE.has(cacheKey)) {
      this.currentGraph = GRAPH_CACHE.get(cacheKey);
      this.renderGraph(this.currentGraph);
      this.showLoading(false);
      return Promise.resolve(this.currentGraph);
    }

    // Only block with the spinner on the very first load. On re-navigation the
    // existing tree stays fully interactive and its cards pulse to signal that
    // fresh data is on the way, until the new graph swaps in.
    if (this.currentGraph) {
      this.setReloading(true);
    } else {
      this.showLoading(true);
    }

    return fetch(cacheKey)
      .then((response) => {
        if (!response.ok) throw new Error(`HTTP ${response.status}`);
        return response.json();
      })
      .then((graph) => {
        cacheGraph(cacheKey, graph);
        this.currentGraph = graph;
        this.renderGraph(graph);
        this.showLoading(false);
        this.setReloading(false);
        return graph;
      })
      .catch((error) => {
        // eslint-disable-next-line no-console
        console.error('Error loading graph:', error);
        this.showLoading(false);
        this.setReloading(false);
        this.showError('Error loading tree');
        return null;
      });
  }

  /**
   * Render graph to SVG
   */
  renderGraph(graph) {
    if (!graph.nodes || graph.nodes.length === 0) {
      this.showError('No data available');
      return;
    }

    // A different root means any collapse state from the previous tree is stale.
    if (graph.root !== this.lastRoot) {
      this.collapsed = new Set();
      this.lastRoot = graph.root;
    }

    this.svg.innerHTML = '';
    this.ensureDefs();

    // Lookup used by tap hit-testing to resolve a clicked <g> back to its node.
    this.nodeById = {};
    graph.nodes.forEach((node) => {
      this.nodeById[node.id] = node;
    });

    // Hierarchy (BFS outward from root over lineage edges) drives collapse: a
    // node hides everything reachable strictly further from the root through it.
    this.hierarchy = this.buildHierarchy(graph);
    const hidden = new Set();
    this.collapsed.forEach((xref) => this.collectSubtree(xref, hidden));
    this.hiddenSet = hidden;

    const visibleNodes = graph.nodes.filter((node) => !hidden.has(node.id));
    const visibleEdges = graph.edges.filter(
      (edge) => !hidden.has(edge.from) && !hidden.has(edge.to),
    );

    // Group nodes by generation
    const nodesByGen = {};
    visibleNodes.forEach((node) => {
      if (!nodesByGen[node.generation]) {
        nodesByGen[node.generation] = [];
      }
      nodesByGen[node.generation].push(node);
    });

    // Calculate positions
    const nodePositions = this.calculatePositions(nodesByGen);

    // Draw edges
    this.drawEdges(visibleEdges, nodePositions);

    // Draw nodes
    this.drawNodes(visibleNodes, nodePositions);

    // Draw collapse/expand toggles on branch nodes
    this.drawToggles(visibleNodes, nodePositions);

    // Set viewBox
    this.setViewBox(nodePositions);

    this.ensureLegend();
    this.showTruncatedNotice(Boolean(graph.meta && graph.meta.truncated));
    this.renderMinimap();
  }

  /**
   * Build a root-anchored hierarchy: BFS outward from the root over lineage
   * edges (CHILD/PARENT). Each non-root node gets exactly one inward parent, so
   * its BFS children are the branch that collapsing it should hide. Spouses of a
   * node are tracked separately so they hide together with their partner.
   */
  // eslint-disable-next-line class-methods-use-this
  buildHierarchy(graph) {
    const lineage = {};
    const spouses = {};
    graph.nodes.forEach((node) => {
      lineage[node.id] = [];
      spouses[node.id] = [];
    });

    graph.edges.forEach((edge) => {
      if (lineage[edge.from] === undefined || lineage[edge.to] === undefined) {
        return;
      }
      if (edge.kind === 'CHILD' || edge.kind === 'PARENT') {
        lineage[edge.from].push(edge.to);
        lineage[edge.to].push(edge.from);
      } else if (edge.kind === 'SPOUSE') {
        spouses[edge.from].push(edge.to);
        spouses[edge.to].push(edge.from);
      }
    });

    const children = {};
    graph.nodes.forEach((node) => { children[node.id] = []; });

    const { root } = graph;
    if (lineage[root] !== undefined) {
      const seen = new Set([root]);
      const queue = [root];
      while (queue.length) {
        const cur = queue.shift();
        lineage[cur].forEach((nb) => {
          if (!seen.has(nb)) {
            seen.add(nb);
            children[cur].push(nb);
            queue.push(nb);
          }
        });
      }
    }

    return { children, spouses };
  }

  /**
   * Collect (into `acc`) the outward branch of `xref`: its lineage descendants
   * in the hierarchy plus the spouses of every hidden node. `xref` stays visible.
   */
  collectSubtree(xref, acc) {
    if (!this.hierarchy) {
      return;
    }
    const { children, spouses } = this.hierarchy;
    (children[xref] || []).forEach((child) => {
      if (acc.has(child)) {
        return;
      }
      acc.add(child);
      (spouses[child] || []).forEach((sp) => acc.add(sp));
      this.collectSubtree(child, acc);
    });
  }

  /**
   * Calculate node positions
   */
  calculatePositions(nodesByGen) {
    const positions = {};
    const { genSpacing } = this.config;
    const { siblingSpacing } = this.config;

    Object.keys(nodesByGen).forEach((gen) => {
      const generation = parseInt(gen, 10);
      const nodes = nodesByGen[gen];
      const y = -generation * genSpacing;
      const totalWidth = nodes.length * siblingSpacing;
      const xStart = (600 - totalWidth) / 2;

      nodes.forEach((node, index) => {
        positions[node.id] = {
          x: xStart + (index * siblingSpacing),
          y,
          node,
        };
      });
    });

    return positions;
  }

  /**
   * Draw edges between nodes
   */
  drawEdges(edges, nodePositions) {
    const { nodeSize, cardW, cardH } = this.config;
    const half = nodeSize / 2;

    // Draw parent-child edges first (below), then couple/sibling links on top.
    const kindOrder = { SPOUSE: 2, SIBLING: 2 };
    const sorted = [...edges].sort(
      (a, b) => (kindOrder[a.kind] || 1) - (kindOrder[b.kind] || 1),
    );

    sorted.forEach((edge) => {
      const fromPos = nodePositions[edge.from];
      const toPos = nodePositions[edge.to];
      if (!fromPos || !toPos) return;

      const a = { cx: fromPos.x + half, cy: fromPos.y + half };
      const b = { cx: toPos.x + half, cy: toPos.y + half };
      const path = document.createElementNS(this.svgNS, 'path');

      if (edge.kind === 'SPOUSE' || edge.kind === 'SIBLING') {
        // Same generation: connect the nearest vertical card edges horizontally.
        const left = a.cx <= b.cx ? a : b;
        const right = a.cx <= b.cx ? b : a;
        const y = (left.cy + right.cy) / 2;
        const x1 = left.cx + (cardW / 2);
        const x2 = right.cx - (cardW / 2);
        path.setAttribute('d', `M ${x1} ${left.cy} L ${x1} ${y} L ${x2} ${y} L ${x2} ${right.cy}`);
        path.setAttribute(
          'class',
          edge.kind === 'SPOUSE' ? 'itree-edge itree-edge--spouse' : 'itree-edge itree-edge--sibling',
        );
      } else {
        // Parent/child: orthogonal elbow from the upper card's bottom to the lower card's top.
        const upper = a.cy <= b.cy ? a : b;
        const lower = a.cy <= b.cy ? b : a;
        const startY = upper.cy + (cardH / 2);
        const endY = lower.cy - (cardH / 2);
        const midY = (startY + endY) / 2;
        const r = Math.min(10, Math.abs(lower.cx - upper.cx) / 2, (endY - startY) / 2);
        path.setAttribute('d', this.elbowPath(upper.cx, startY, lower.cx, endY, midY, r));
        path.setAttribute('class', 'itree-edge itree-edge--lineage');
      }

      this.svg.appendChild(path);
    });
  }

  /**
   * Build an orthogonal connector (vertical → horizontal → vertical) with rounded corners.
   */
  // eslint-disable-next-line class-methods-use-this
  elbowPath(x1, y1, x2, y2, midY, r) {
    if (Math.abs(x1 - x2) < 1) {
      return `M ${x1} ${y1} L ${x2} ${y2}`;
    }
    const dir = x2 > x1 ? 1 : -1;
    return [
      `M ${x1} ${y1}`,
      `L ${x1} ${midY - r}`,
      `Q ${x1} ${midY} ${x1 + dir * r} ${midY}`,
      `L ${x2 - dir * r} ${midY}`,
      `Q ${x2} ${midY} ${x2} ${midY + r}`,
      `L ${x2} ${y2}`,
    ].join(' ');
  }

  /**
   * Draw nodes
   */
  drawNodes(nodes, nodePositions) {
    const { nodeSize, cardW, cardH } = this.config;
    const half = nodeSize / 2;

    nodes.forEach((node) => {
      const pos = nodePositions[node.id];
      if (!pos) return;

      const cx = pos.x + half;
      const cy = pos.y + half;
      const x = cx - (cardW / 2);
      const y = cy - (cardH / 2);
      const sex = this.sexKey(node);

      const g = document.createElementNS(this.svgNS, 'g');
      const classes = ['itree-node', `itree-node--sex-${sex}`];
      if (node.isRoot) classes.push('itree-node--root');
      if (node.isImplex) classes.push('itree-node--implex');
      if (node.limited) classes.push('itree-node--limited');
      g.setAttribute('class', classes.join(' '));
      g.setAttribute('data-xref', node.id);

      // Accessible tooltip with the full name and lifespan.
      const title = document.createElementNS(this.svgNS, 'title');
      title.textContent = node.lifespan ? `${node.label} (${node.lifespan})` : node.label;
      g.appendChild(title);

      // Card background
      const rect = document.createElementNS(this.svgNS, 'rect');
      rect.setAttribute('class', 'itree-card');
      rect.setAttribute('x', String(x));
      rect.setAttribute('y', String(y));
      rect.setAttribute('width', String(cardW));
      rect.setAttribute('height', String(cardH));
      rect.setAttribute('rx', '10');
      rect.setAttribute('filter', 'url(#itree-shadow)');
      g.appendChild(rect);

      // Sex accent bar on the left edge
      const accent = document.createElementNS(this.svgNS, 'rect');
      accent.setAttribute('class', 'itree-accent');
      accent.setAttribute('x', String(x));
      accent.setAttribute('y', String(y));
      accent.setAttribute('width', '7');
      accent.setAttribute('height', String(cardH));
      accent.setAttribute('rx', '3.5');
      g.appendChild(accent);

      // Optional portrait (circular)
      let textLeft = x + 18;
      const textRight = x + cardW - 12;
      if (node.thumbnail) {
        const rPhoto = (cardH - 20) / 2;
        const pcx = x + 16 + rPhoto;
        const pcy = cy;
        const clipId = `itree-clip-${node.id}`;
        const clip = document.createElementNS(this.svgNS, 'clipPath');
        clip.setAttribute('id', clipId);
        const circle = document.createElementNS(this.svgNS, 'circle');
        circle.setAttribute('cx', String(pcx));
        circle.setAttribute('cy', String(pcy));
        circle.setAttribute('r', String(rPhoto));
        clip.appendChild(circle);
        g.appendChild(clip);

        const img = document.createElementNS(this.svgNS, 'image');
        img.setAttribute('href', node.thumbnail);
        img.setAttribute('x', String(pcx - rPhoto));
        img.setAttribute('y', String(pcy - rPhoto));
        img.setAttribute('width', String(rPhoto * 2));
        img.setAttribute('height', String(rPhoto * 2));
        img.setAttribute('preserveAspectRatio', 'xMidYMid slice');
        img.setAttribute('clip-path', `url(#${clipId})`);
        g.appendChild(img);

        const ring = document.createElementNS(this.svgNS, 'circle');
        ring.setAttribute('class', 'itree-photo-ring');
        ring.setAttribute('cx', String(pcx));
        ring.setAttribute('cy', String(pcy));
        ring.setAttribute('r', String(rPhoto));
        g.appendChild(ring);

        textLeft = pcx + rPhoto + 10;
      }

      // Name (wrapped up to 2 lines) and lifespan
      const avgChar = 7.1;
      const maxChars = Math.max(6, Math.floor((textRight - textLeft) / avgChar));
      const lines = this.wrapLabel(node.label, maxChars, 2);
      const hasDates = Boolean(node.lifespan);
      const tx = node.thumbnail ? textLeft : (textLeft + textRight) / 2;
      const textAnchor = node.thumbnail ? 'start' : 'middle';

      const nameLineH = 16;
      const blockH = lines.length * nameLineH + (hasDates ? 16 : 0);
      let ty = cy - (blockH / 2) + 12;

      const name = document.createElementNS(this.svgNS, 'text');
      name.setAttribute('class', 'itree-name');
      name.setAttribute('x', String(tx));
      name.setAttribute('y', String(ty));
      name.setAttribute('text-anchor', textAnchor);
      lines.forEach((line, i) => {
        const tspan = document.createElementNS(this.svgNS, 'tspan');
        tspan.setAttribute('x', String(tx));
        if (i > 0) tspan.setAttribute('dy', String(nameLineH));
        tspan.textContent = line;
        name.appendChild(tspan);
      });
      g.appendChild(name);
      ty += (lines.length - 1) * nameLineH;

      if (hasDates) {
        const dates = document.createElementNS(this.svgNS, 'text');
        dates.setAttribute('class', 'itree-dates');
        dates.setAttribute('x', String(tx));
        dates.setAttribute('y', String(ty + 16));
        dates.setAttribute('text-anchor', textAnchor);
        dates.textContent = node.lifespan.replace('-', '–');
        g.appendChild(dates);
      }

      // Implex marker (person also appears elsewhere in the tree)
      if (node.isImplex) {
        const badge = document.createElementNS(this.svgNS, 'text');
        badge.setAttribute('class', 'itree-implex-badge');
        badge.setAttribute('x', String(x + cardW - 8));
        badge.setAttribute('y', String(y + 16));
        badge.setAttribute('text-anchor', 'end');
        badge.textContent = '↗';
        badge.appendChild(this.makeTitle('También aparece en otra rama'));
        g.appendChild(badge);
      }

      this.svg.appendChild(g);
    });

    // Re-apply the selection highlight after a (re)render replaced the nodes.
    if (this.selectedXref) {
      this.setSelectedXref(this.selectedXref);
    }
  }

  /**
   * Draw a small ± control on every branch node (a node with an outward
   * lineage subtree). Collapsed nodes show "+" and a hidden-count badge;
   * expanded ones show "−". Toggles live outside the node <g> so hit-testing
   * can distinguish a branch toggle from a node selection.
   */
  drawToggles(visibleNodes, nodePositions) {
    const { nodeSize, cardH } = this.config;
    const half = nodeSize / 2;
    const children = this.hierarchy ? this.hierarchy.children : {};

    visibleNodes.forEach((node) => {
      if (node.id === this.lastRoot) {
        return;
      }
      const kids = children[node.id] || [];
      const collapsed = this.collapsed.has(node.id);
      if (kids.length === 0 && !collapsed) {
        return;
      }

      const pos = nodePositions[node.id];
      if (!pos) {
        return;
      }
      const cx = pos.x + half;
      const cy = pos.y + half;
      // Place the control on the side pointing away from the root.
      const outwardTop = node.generation > 0;
      const ty = outwardTop ? cy - (cardH / 2) : cy + (cardH / 2);

      const g = document.createElementNS(this.svgNS, 'g');
      g.setAttribute('class', `itree-toggle${collapsed ? ' itree-toggle--collapsed' : ''}`);
      g.setAttribute('data-toggle-xref', node.id);

      const circle = document.createElementNS(this.svgNS, 'circle');
      circle.setAttribute('class', 'itree-toggle__bg');
      circle.setAttribute('cx', String(cx));
      circle.setAttribute('cy', String(ty));
      circle.setAttribute('r', '9');
      g.appendChild(circle);

      const sign = document.createElementNS(this.svgNS, 'text');
      sign.setAttribute('class', 'itree-toggle__sign');
      sign.setAttribute('x', String(cx));
      sign.setAttribute('y', String(ty));
      sign.setAttribute('text-anchor', 'middle');
      sign.setAttribute('dominant-baseline', 'central');
      sign.textContent = collapsed ? '+' : '−';
      g.appendChild(sign);

      if (collapsed) {
        const acc = new Set();
        this.collectSubtree(node.id, acc);
        const count = acc.size;
        if (count > 0) {
          const badge = document.createElementNS(this.svgNS, 'text');
          badge.setAttribute('class', 'itree-toggle__count');
          badge.setAttribute('x', String(cx + 13));
          badge.setAttribute('y', String(ty));
          badge.setAttribute('text-anchor', 'start');
          badge.setAttribute('dominant-baseline', 'central');
          badge.textContent = String(count);
          g.appendChild(badge);
        }
      }

      this.svg.appendChild(g);
    });
  }

  /**
   * Toggle the collapsed state of a branch node and re-render in place.
   */
  toggleCollapse(xref) {
    if (this.collapsed.has(xref)) {
      this.collapsed.delete(xref);
    } else {
      this.collapsed.add(xref);
    }
    if (this.currentGraph) {
      this.renderGraph(this.currentGraph);
    }
  }

  /**
   * Highlight a single node as selected, clearing any previous selection.
   */
  setSelectedXref(xref) {
    this.selectedXref = xref;
    this.svg.querySelectorAll('.itree-node--selected').forEach((el) => {
      el.classList.remove('itree-node--selected');
    });
    if (!xref) {
      return;
    }
    const g = this.svg.querySelector(`.itree-node[data-xref="${xref}"]`);
    if (g) {
      g.classList.add('itree-node--selected');
    }
  }

  makeTitle(text) {
    const t = document.createElementNS(this.svgNS, 'title');
    t.textContent = text;
    return t;
  }

  // eslint-disable-next-line class-methods-use-this
  sexKey(node) {
    if (node.sex === 'F') return 'F';
    if (node.sex === 'M') return 'M';
    return 'U';
  }

  /**
   * Greedy word-wrap into at most `maxLines` lines of ~`maxChars`, adding an ellipsis if clipped.
   */
  // eslint-disable-next-line class-methods-use-this
  wrapLabel(label, maxChars, maxLines) {
    const words = String(label || '').trim().split(/\s+/);
    const lines = [];
    let current = '';

    words.forEach((word) => {
      const candidate = current ? `${current} ${word}` : word;
      if (candidate.length <= maxChars || !current) {
        current = candidate;
      } else {
        lines.push(current);
        current = word;
      }
    });
    if (current) lines.push(current);

    if (lines.length > maxLines) {
      const kept = lines.slice(0, maxLines);
      let last = kept[maxLines - 1];
      if (last.length > maxChars - 1) last = last.slice(0, maxChars - 1);
      kept[maxLines - 1] = `${last.trim()}…`;
      return kept;
    }

    // Hard-truncate any single overlong line (e.g. one very long word).
    return lines.map((line) => (line.length > maxChars ? `${line.slice(0, maxChars - 1)}…` : line));
  }

  /**
   * Inject the SVG <defs> (drop shadow) used by cards.
   */
  ensureDefs() {
    const defs = document.createElementNS(this.svgNS, 'defs');
    defs.innerHTML = ''
      + '<filter id="itree-shadow" x="-20%" y="-20%" width="140%" height="150%">'
      + '<feDropShadow dx="0" dy="1.5" stdDeviation="2.2" flood-color="#0b1f33" flood-opacity="0.18"/>'
      + '</filter>';
    this.svg.appendChild(defs);
  }

  /**
   * Set SVG viewBox
   */
  setViewBox(nodePositions) {
    const { nodeSize, cardW, cardH } = this.config;
    const half = nodeSize / 2;
    const positions = Object.values(nodePositions);

    if (positions.length === 0) {
      this.svg.setAttribute('viewBox', '0 0 600 600');
      return;
    }

    const margin = 28;
    const minX = Math.min(...positions.map((p) => p.x + half - cardW / 2)) - margin;
    const minY = Math.min(...positions.map((p) => p.y + half - cardH / 2)) - margin;
    const maxX = Math.max(...positions.map((p) => p.x + half + cardW / 2)) + margin;
    const maxY = Math.max(...positions.map((p) => p.y + half + cardH / 2)) + margin;

    this.svg.setAttribute('viewBox', `${minX} ${minY} ${maxX - minX} ${maxY - minY}`);
    this.svg.setAttribute('preserveAspectRatio', 'xMidYMid meet');
  }

  /**
   * Inject a compact HTML legend into the canvas container (once).
   */
  ensureLegend() {
    const container = this.svg.parentElement;
    if (!container || container.querySelector('.itree-legend')) return;

    const legend = document.createElement('div');
    legend.className = 'itree-legend';
    legend.innerHTML = ''
      + '<span class="itree-legend__item"><i class="itree-legend__swatch itree-legend__swatch--M"></i>Hombre</span>'
      + '<span class="itree-legend__item"><i class="itree-legend__swatch itree-legend__swatch--F"></i>Mujer</span>'
      + '<span class="itree-legend__item"><i class="itree-legend__swatch itree-legend__swatch--root"></i>Persona principal</span>'
      + '<span class="itree-legend__item"><i class="itree-legend__line itree-legend__line--lineage"></i>Filiación</span>'
      + '<span class="itree-legend__item"><i class="itree-legend__line itree-legend__line--spouse"></i>Pareja</span>';
    container.appendChild(legend);
  }

  /**
   * Setup event handlers
   */
  setupEventHandlers() {
    // Zoom with mouse wheel
    this.svg.addEventListener('wheel', (e) => {
      e.preventDefault();
      const delta = e.deltaY > 0 ? 0.9 : 1.1;
      this.scale *= delta;
      this.scale = Math.max(0.5, Math.min(3, this.scale));
      this.updateTransform();
    });

    // Pan by dragging. We capture the pointer for smooth panning, which means
    // the browser's synthetic `click` is delivered to the SVG (the capturing
    // element) and never reaches the node <g>. So we detect a tap ourselves —
    // pointer down + up with negligible movement — and hit-test the node under
    // the cursor to trigger selection.
    let dragging = false;
    let moved = false;
    let startX = 0;
    let startY = 0;
    let originPanX = 0;
    let originPanY = 0;

    this.svg.addEventListener('pointerdown', (e) => {
      dragging = true;
      moved = false;
      startX = e.clientX;
      startY = e.clientY;
      originPanX = this.panX;
      originPanY = this.panY;
      this.svg.setPointerCapture(e.pointerId);
      this.svg.classList.add('itree-dragging');
    });

    this.svg.addEventListener('pointermove', (e) => {
      if (!dragging) return;
      const dx = e.clientX - startX;
      const dy = e.clientY - startY;
      if (Math.abs(dx) > 4 || Math.abs(dy) > 4) {
        moved = true;
      }
      this.panX = originPanX + dx;
      this.panY = originPanY + dy;
      this.updateTransform();
    });

    const endPointer = (e) => {
      if (!dragging) return;
      dragging = false;
      this.svg.classList.remove('itree-dragging');
      if (e && this.svg.hasPointerCapture && this.svg.hasPointerCapture(e.pointerId)) {
        this.svg.releasePointerCapture(e.pointerId);
      }
      if (!moved && e) {
        this.handleTap(e.clientX, e.clientY);
      }
    };

    this.svg.addEventListener('pointerup', endPointer);
    this.svg.addEventListener('pointercancel', endPointer);
  }

  /**
   * Resolve the node under a screen point and trigger selection (falling back to
   * the legacy URL navigation when no onSelect handler is set).
   */
  handleTap(clientX, clientY) {
    const el = document.elementFromPoint(clientX, clientY);
    // A branch toggle takes precedence over selecting the node beneath it.
    const toggle = el && el.closest ? el.closest('.itree-toggle') : null;
    if (toggle) {
      this.toggleCollapse(toggle.getAttribute('data-toggle-xref'));
      return;
    }
    const g = el && el.closest ? el.closest('.itree-node') : null;
    if (!g) return;
    const xref = g.getAttribute('data-xref');
    const node = this.nodeById ? this.nodeById[xref] : null;
    if (!node) return;
    if (this.onSelect) {
      this.onSelect(node);
    } else if (node.url) {
      window.location.href = node.url;
    }
  }

  /**
   * Update SVG transform
   */
  updateTransform() {
    this.svg.style.transform = `translate(${this.panX}px, ${this.panY}px) scale(${this.scale})`;
    this.updateMinimapViewport();
  }

  /**
   * Center on root
   */
  centerOnRoot() {
    this.scale = 1;
    this.panX = 0;
    this.panY = 0;
    this.updateTransform();
  }

  /**
   * Step the zoom in, clamped to the same range as wheel zoom.
   */
  zoomIn() {
    this.scale = Math.min(3, this.scale * 1.2);
    this.updateTransform();
  }

  /**
   * Step the zoom out, clamped to the same range as wheel zoom.
   */
  zoomOut() {
    this.scale = Math.max(0.5, this.scale / 1.2);
    this.updateTransform();
  }

  /**
   * Serialize the current tree as a standalone SVG string, framed by its
   * viewBox (independent of the live pan/zoom) with `cssText` embedded so it
   * keeps its styling and a solid background so a rasterized PNG is not
   * transparent. Returns { svg, width, height } or null when nothing rendered.
   */
  buildExportSvg(cssText) {
    const vb = this.svg.getAttribute('viewBox');
    if (!vb) {
      return null;
    }
    const parts = vb.split(/\s+/).map(Number);
    const [minX, minY, width, height] = parts;

    const clone = this.svg.cloneNode(true);
    clone.removeAttribute('style');
    clone.setAttribute('xmlns', this.svgNS);
    clone.setAttribute('xmlns:xlink', 'http://www.w3.org/1999/xlink');
    clone.setAttribute('width', String(width));
    clone.setAttribute('height', String(height));

    const bg = document.createElementNS(this.svgNS, 'rect');
    bg.setAttribute('x', String(minX));
    bg.setAttribute('y', String(minY));
    bg.setAttribute('width', String(width));
    bg.setAttribute('height', String(height));
    bg.setAttribute('fill', '#f4f1ea');
    clone.insertBefore(bg, clone.firstChild);

    if (cssText) {
      const style = document.createElementNS(this.svgNS, 'style');
      style.textContent = cssText;
      clone.insertBefore(style, clone.firstChild);
    }

    const xml = new XMLSerializer().serializeToString(clone);
    return { svg: `<?xml version="1.0" encoding="UTF-8"?>\n${xml}`, width, height };
  }

  /**
   * Bind the minimap: a click (or drag) recenters the main view on the mapped
   * content point. Coordinates are read through the minimap's own CTM, which is
   * reliable because the minimap SVG carries a viewBox but no CSS transform.
   */
  setupMinimap() {
    if (!this.minimapSvg) {
      return;
    }
    const recenter = (e) => {
      const ctm = this.minimapSvg.getScreenCTM();
      if (!ctm) {
        return;
      }
      const pt = this.minimapSvg.createSVGPoint();
      pt.x = e.clientX;
      pt.y = e.clientY;
      const c = pt.matrixTransform(ctm.inverse());
      this.centerOnContent(c.x, c.y);
    };
    let dragging = false;
    this.minimapSvg.addEventListener('pointerdown', (e) => {
      dragging = true;
      this.minimapSvg.setPointerCapture(e.pointerId);
      recenter(e);
    });
    this.minimapSvg.addEventListener('pointermove', (e) => {
      if (dragging) {
        recenter(e);
      }
    });
    const stop = (e) => {
      dragging = false;
      if (this.minimapSvg.hasPointerCapture(e.pointerId)) {
        this.minimapSvg.releasePointerCapture(e.pointerId);
      }
    };
    this.minimapSvg.addEventListener('pointerup', stop);
    this.minimapSvg.addEventListener('pointercancel', stop);

    window.addEventListener('resize', () => this.updateMinimapViewport());
  }

  /**
   * Mirror the rendered tree into the minimap: same viewBox, a lightweight clone
   * of the content (drop the shadow filter and the toggles), plus the viewport
   * rectangle drawn in content units so it lines up with the clone.
   */
  renderMinimap() {
    if (!this.minimapSvg) {
      return;
    }
    const vb = this.svg.getAttribute('viewBox');
    if (!vb) {
      this.minimap.style.display = 'none';
      return;
    }
    this.minimap.style.display = '';
    this.minimapSvg.setAttribute('viewBox', vb);
    this.minimapSvg.innerHTML = '';

    Array.from(this.svg.childNodes).forEach((child) => {
      if (child.nodeType !== 1 || child.tagName === 'defs' || child.classList.contains('itree-toggle')) {
        return;
      }
      const clone = child.cloneNode(true);
      clone.removeAttribute('filter');
      this.minimapSvg.appendChild(clone);
    });

    const vp = document.createElementNS(this.svgNS, 'rect');
    vp.setAttribute('class', 'itree-minimap__viewport');
    this.minimapSvg.appendChild(vp);
    this.minimapViewport = vp;

    this.updateMinimapViewport();
  }

  /**
   * Geometry mapping content units ↔ the (untransformed) SVG box: the base
   * "meet" fit scale s0 and the centering offsets. Returns null when unsizable.
   */
  viewGeometry() {
    const vb = this.svg.getAttribute('viewBox');
    const sw = this.svg.clientWidth;
    const sh = this.svg.clientHeight;
    if (!vb || !sw || !sh) {
      return null;
    }
    const [minX, minY, w, h] = vb.split(/\s+/).map(Number);
    const s0 = Math.min(sw / w, sh / h);
    return {
      minX, minY, w, h, sw, sh, s0, offsetX: (sw - w * s0) / 2, offsetY: (sh - h * s0) / 2,
    };
  }

  /**
   * Position the minimap viewport rectangle to match the content region the main
   * stage currently shows, derived by inverting the center-origin CSS transform.
   */
  updateMinimapViewport() {
    if (!this.minimapViewport) {
      return;
    }
    const g = this.viewGeometry();
    if (!g) {
      return;
    }
    const toContentX = (sx) => {
      const px = (sx - g.sw / 2 - this.panX) / this.scale + g.sw / 2;
      return g.minX + (px - g.offsetX) / g.s0;
    };
    const toContentY = (sy) => {
      const py = (sy - g.sh / 2 - this.panY) / this.scale + g.sh / 2;
      return g.minY + (py - g.offsetY) / g.s0;
    };
    const cx0 = toContentX(0);
    const cy0 = toContentY(0);
    const cx1 = toContentX(g.sw);
    const cy1 = toContentY(g.sh);
    this.minimapViewport.setAttribute('x', String(cx0));
    this.minimapViewport.setAttribute('y', String(cy0));
    this.minimapViewport.setAttribute('width', String(Math.max(0, cx1 - cx0)));
    this.minimapViewport.setAttribute('height', String(Math.max(0, cy1 - cy0)));
  }

  /**
   * Pan (keeping the current zoom) so a content point sits at the stage center.
   */
  centerOnContent(cx, cy) {
    const g = this.viewGeometry();
    if (!g) {
      return;
    }
    const px = g.offsetX + (cx - g.minX) * g.s0;
    const py = g.offsetY + (cy - g.minY) * g.s0;
    this.panX = this.scale * (g.sw / 2 - px);
    this.panY = this.scale * (g.sh / 2 - py);
    this.updateTransform();
  }

  /**
   * Show loading indicator
   */
  showLoading(show) {
    if (this.loading) {
      this.loading.style.display = show ? 'block' : 'none';
    }
  }

  // Non-blocking "fetching" hint used on re-navigation: the current cards keep
  // their place and gently pulse while the next graph loads (see the
  // .itree-fs--reloading rules in the SCSS).
  setReloading(on) {
    const stage = this.svg.parentElement;
    if (stage) {
      stage.classList.toggle('itree-fs--reloading', on);
    }
  }

  /**
   * Show a notice that the graph was truncated by the node limit
   */
  showTruncatedNotice(show) {
    if (this.truncatedNotice) {
      this.truncatedNotice.style.display = show ? 'block' : 'none';
    }
  }

  /**
   * Show error message
   */
  showError(message) {
    const text = document.createElementNS('http://www.w3.org/2000/svg', 'text');
    text.setAttribute('x', '10');
    text.setAttribute('y', '20');
    text.textContent = message;
    this.svg.appendChild(text);
  }
}
