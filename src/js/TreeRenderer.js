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
    this.loading = svgElement.parentElement?.querySelector('[data-loading]');
    this.truncatedNotice = svgElement.parentElement?.querySelector('[data-truncated]');

    this.setupEventHandlers();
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

    this.showLoading(true);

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
        return graph;
      })
      .catch((error) => {
        // eslint-disable-next-line no-console
        console.error('Error loading graph:', error);
        this.showLoading(false);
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

    this.svg.innerHTML = '';
    this.ensureDefs();

    // Group nodes by generation
    const nodesByGen = {};
    graph.nodes.forEach((node) => {
      if (!nodesByGen[node.generation]) {
        nodesByGen[node.generation] = [];
      }
      nodesByGen[node.generation].push(node);
    });

    // Calculate positions
    const nodePositions = this.calculatePositions(nodesByGen);

    // Draw edges
    this.drawEdges(graph.edges, nodePositions);

    // Draw nodes
    this.drawNodes(graph.nodes, nodePositions);

    // Set viewBox
    this.setViewBox(nodePositions);

    this.ensureLegend();
    this.showTruncatedNotice(Boolean(graph.meta && graph.meta.truncated));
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

      g.addEventListener('click', () => {
        if (node.url) {
          window.location.href = node.url;
        }
      });

      this.svg.appendChild(g);
    });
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

    // Pan by dragging
    let dragging = false;
    let startX = 0;
    let startY = 0;
    let originPanX = 0;
    let originPanY = 0;

    this.svg.addEventListener('pointerdown', (e) => {
      dragging = true;
      startX = e.clientX;
      startY = e.clientY;
      originPanX = this.panX;
      originPanY = this.panY;
      this.svg.setPointerCapture(e.pointerId);
      this.svg.classList.add('itree-dragging');
    });

    this.svg.addEventListener('pointermove', (e) => {
      if (!dragging) return;
      this.panX = originPanX + (e.clientX - startX);
      this.panY = originPanY + (e.clientY - startY);
      this.updateTransform();
    });

    const stopDrag = () => {
      dragging = false;
      this.svg.classList.remove('itree-dragging');
    };

    this.svg.addEventListener('pointerup', stopDrag);
    this.svg.addEventListener('pointerleave', stopDrag);
  }

  /**
   * Update SVG transform
   */
  updateTransform() {
    this.svg.style.transform = `translate(${this.panX}px, ${this.panY}px) scale(${this.scale})`;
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
   * Show loading indicator
   */
  showLoading(show) {
    if (this.loading) {
      this.loading.style.display = show ? 'block' : 'none';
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
