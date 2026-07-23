/**
 * TreeRenderer - Handles SVG rendering and interaction
 */

export default class TreeRenderer {
  constructor(svgElement, options = {}) {
    this.svg = svgElement;
    this.config = {
      nodeSize: options.nodeSize || 100,
      genSpacing: options.genSpacing || 150,
      siblingSpacing: options.siblingSpacing || 120,
      ...options,
    };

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

    this.showLoading(true);

    fetch(url.toString())
      .then((response) => {
        if (!response.ok) throw new Error(`HTTP ${response.status}`);
        return response.json();
      })
      .then((graph) => {
        this.currentGraph = graph;
        this.renderGraph(graph);
        this.showLoading(false);
      })
      .catch((error) => {
        // eslint-disable-next-line no-console
        console.error('Error loading graph:', error);
        this.showLoading(false);
        this.showError('Error loading tree');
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
    const { nodeSize } = this.config;

    edges.forEach((edge) => {
      const fromPos = nodePositions[edge.from];
      const toPos = nodePositions[edge.to];

      if (!fromPos || !toPos) return;

      const line = document.createElementNS('http://www.w3.org/2000/svg', 'line');
      line.setAttribute('x1', String(fromPos.x + (nodeSize / 2)));
      line.setAttribute('y1', String(fromPos.y + (nodeSize / 2)));
      line.setAttribute('x2', String(toPos.x + (nodeSize / 2)));
      line.setAttribute('y2', String(toPos.y + (nodeSize / 2)));
      line.setAttribute('class', 'itree-edge');

      this.svg.appendChild(line);
    });
  }

  /**
   * Draw nodes
   */
  drawNodes(nodes, nodePositions) {
    const { nodeSize } = this.config;

    nodes.forEach((node) => {
      const pos = nodePositions[node.id];
      if (!pos) return;

      const g = document.createElementNS('http://www.w3.org/2000/svg', 'g');
      g.setAttribute('class', 'itree-node');
      g.setAttribute('data-xref', node.id);

      // Draw rectangle
      const rect = document.createElementNS('http://www.w3.org/2000/svg', 'rect');
      rect.setAttribute('x', String(pos.x));
      rect.setAttribute('y', String(pos.y));
      rect.setAttribute('width', String(nodeSize));
      rect.setAttribute('height', String(nodeSize));
      rect.setAttribute('fill', node.sex === 'F' ? '#ffcccc' : '#ccccff');
      rect.setAttribute('stroke', '#333');
      rect.setAttribute('stroke-width', '1');
      rect.setAttribute('rx', '4');
      g.appendChild(rect);

      // Draw text
      const text = document.createElementNS('http://www.w3.org/2000/svg', 'text');
      text.setAttribute('x', String(pos.x + (nodeSize / 2)));
      text.setAttribute('y', String(pos.y + (nodeSize / 2)));
      text.setAttribute('text-anchor', 'middle');
      text.setAttribute('dominant-baseline', 'middle');
      text.setAttribute('font-size', '10');
      text.textContent = node.label.substring(0, 20);
      g.appendChild(text);

      // Add click handler
      g.addEventListener('click', () => {
        if (node.url) {
          window.location.href = node.url;
        }
      });

      this.svg.appendChild(g);
    });
  }

  /**
   * Set SVG viewBox
   */
  setViewBox(nodePositions) {
    const { nodeSize } = this.config;
    const positions = Object.values(nodePositions);

    if (positions.length === 0) {
      this.svg.setAttribute('viewBox', '0 0 600 600');
      return;
    }

    const minX = Math.min(...positions.map((p) => p.x), 0);
    const minY = Math.min(...positions.map((p) => p.y), 0);
    const maxX = Math.max(...positions.map((p) => p.x + nodeSize), 600);
    const maxY = Math.max(...positions.map((p) => p.y + nodeSize), 600);

    this.svg.setAttribute('viewBox', `${minX} ${minY} ${maxX - minX} ${maxY - minY}`);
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
