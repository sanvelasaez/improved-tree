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
      genSpacing: options.genSpacing || 272,
      siblingSpacing: options.siblingSpacing || 180,
      cardW: options.cardW || 150,
      cardH: options.cardH || 152,
      ...options,
    };
    this.svgNS = 'http://www.w3.org/2000/svg';

    this.scale = 1;
    this.panX = 0;
    this.panY = 0;
    this.currentGraph = null;
    this.onSelect = options.onSelect || null;
    this.onCopyLink = options.onCopyLink || null;
    this.onCreate = options.onCreate || null;
    this.onAddMedia = options.onAddMedia || null;
    this.onAddRelative = options.onAddRelative || null;
    this.selectedXref = null;
    // Monotonic token so a slow graph fetch can't overwrite a newer one.
    this.loadSeq = 0;
    // Positions from the last render, so the shell can recenter on a node.
    this.lastPositions = null;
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
    this.loadSeq += 1;
    const seq = this.loadSeq;
    return this.fetchGraphData(graphUrl, params).then((graph) => {
      if (seq !== this.loadSeq || !graph) {
        return graph;
      }
      this.currentGraph = graph;
      this.renderGraph(graph);
      return graph;
    });
  }

  /**
   * Fetch a graph (cache-first) WITHOUT rendering it. Returns the raw JSON so the
   * caller can merge it or render it when it chooses. Manages the loading/reload
   * hints. On error resolves to null.
   */
  fetchGraphData(graphUrl, params = {}) {
    const url = new URL(graphUrl, window.location.origin);
    Object.keys(params).forEach((key) => {
      url.searchParams.set(key, params[key]);
    });
    const cacheKey = url.toString();

    if (GRAPH_CACHE.has(cacheKey)) {
      this.showLoading(false);
      return Promise.resolve(GRAPH_CACHE.get(cacheKey));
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
        this.showLoading(false);
        this.setReloading(false);
        return graph;
      })
      .catch((error) => {
        // eslint-disable-next-line no-console
        console.error('Error loading graph:', error);
        this.showLoading(false);
        this.setReloading(false);
        return null;
      });
  }

  /**
   * Warm the cache for one graph in the background (no spinner, no render), so a
   * later click on that person renders instantly. Silently ignores failures.
   */
  // eslint-disable-next-line class-methods-use-this
  prefetchGraph(graphUrl, params = {}) {
    const url = new URL(graphUrl, window.location.origin);
    Object.keys(params).forEach((key) => {
      url.searchParams.set(key, params[key]);
    });
    const cacheKey = url.toString();
    if (GRAPH_CACHE.has(cacheKey)) {
      return Promise.resolve();
    }
    return fetch(cacheKey)
      .then((response) => (response.ok ? response.json() : null))
      .then((graph) => {
        if (graph) {
          cacheGraph(cacheKey, graph);
        }
      })
      .catch(() => {});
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

    const families = (graph.families || []).filter(
      (f) => f.parents.length && f.children.length,
    );

    // Keep each couple's cards adjacent (and phantom spouses beside their known
    // partner) so a family junction spans a tidy, local run.
    this.orderGenerations(nodesByGen, families);

    // Calculate positions (hierarchical: children under their parents' union,
    // parents over their child, subtrees packed without overlap).
    const nodePositions = this.calculatePositions(nodesByGen, families);
    this.lastPositions = nodePositions;

    // Family junctions replace the individual child→parent elbows: note the
    // couple links they subsume so drawEdges doesn't double them up.
    const couplePairs = new Set();
    families.forEach((f) => {
      if (f.parents.length === 2) {
        couplePairs.add(this.pairKey(f.parents[0], f.parents[1]));
      }
    });

    // Draw family junctions first (under the cards), then the remaining edges.
    this.drawFamilies(families, nodePositions);
    this.drawEdges(visibleEdges, nodePositions, couplePairs, families.length > 0);

    // Draw nodes
    this.drawNodes(visibleNodes, nodePositions);

    // Draw collapse/expand toggles on branch nodes
    this.drawToggles(visibleNodes, nodePositions);

    // Set viewBox
    this.setViewBox(nodePositions);

    this.showTruncatedNotice(Boolean(graph.meta && graph.meta.truncated));
    this.renderMinimap();
  }

  /**
   * Stable order key for an unordered pair of xrefs.
   */
  // eslint-disable-next-line class-methods-use-this
  pairKey(a, b) {
    return a < b ? `${a}|${b}` : `${b}|${a}`;
  }

  /**
   * Reorder each generation in place so that the two parents of every family sit
   * next to each other, pulling the partner to immediately flank the anchor.
   *
   * A person can head more than one family (successive partners, or a real
   * spouse plus a phantom for a single-parent family). Both partners must NOT
   * crowd the same side of the shared parent: the far couple's union bar would
   * then span across the near partner's card and stamp its wedding rings on top
   * of it. So each extra partner is placed on the anchor's still-free side,
   * yielding a `partner — sharedParent — partner` run with two clean junctions.
   */
  // eslint-disable-next-line class-methods-use-this
  orderGenerations(nodesByGen, families) {
    const genOf = {};
    Object.keys(nodesByGen).forEach((gen) => {
      nodesByGen[gen].forEach((n) => { genOf[n.id] = gen; });
    });

    // Which side (relative to the anchor card) already holds one of its
    // partners, so the next partner of the same anchor takes the other side.
    const rightTaken = new Set();
    const leftTaken = new Set();

    families.forEach((f) => {
      if (f.parents.length !== 2) {
        return;
      }
      let [anchor, mover] = f.parents;
      const gen = genOf[anchor];
      if (gen === undefined || genOf[mover] !== gen) {
        return;
      }
      // Keep the parent that already anchors another couple in place; flank it
      // with the other. (When neither does yet, the first listed parent leads.)
      const anchored = (id) => rightTaken.has(id) || leftTaken.has(id);
      if (anchored(mover) && !anchored(anchor)) {
        [anchor, mover] = [mover, anchor];
      }

      const row = nodesByGen[gen];
      const ai = row.findIndex((n) => n.id === anchor);
      const bi = row.findIndex((n) => n.id === mover);
      if (ai === -1 || bi === -1) {
        return;
      }

      const side = rightTaken.has(anchor) ? 'left' : 'right';

      if (Math.abs(ai - bi) === 1) {
        // Already adjacent: just remember which side this partner sits on.
        if (bi > ai) {
          rightTaken.add(anchor);
        } else {
          leftTaken.add(anchor);
        }
        return;
      }

      const [moved] = row.splice(bi, 1);
      const target = row.findIndex((n) => n.id === anchor);
      if (side === 'right') {
        row.splice(target + 1, 0, moved);
        rightTaken.add(anchor);
      } else {
        row.splice(target, 0, moved);
        leftTaken.add(anchor);
      }
    });
  }

  /**
   * Draw one junction per family: a couple bar between the two parents, a single
   * stem dropping from the midpoint of their union, and a smooth curve fanning
   * from the foot of that stem to the top of every child. Descendants thus
   * visibly *spring from the union of the couple*, not from either card alone.
   */
  drawFamilies(families, nodePositions) {
    const { nodeSize, cardW, cardH } = this.config;
    const half = nodeSize / 2;

    families.forEach((family) => {
      const parents = family.parents
        .map((id) => nodePositions[id])
        .filter(Boolean);
      const children = family.children
        .map((id) => nodePositions[id])
        .filter(Boolean);
      if (parents.length === 0 || children.length === 0) {
        return;
      }

      const pc = parents.map((p) => ({ cx: p.x + half, cy: p.y + half }));
      const cc = children.map((c) => ({ cx: c.x + half, cy: c.y + half }));

      const g = document.createElementNS(this.svgNS, 'g');
      g.setAttribute('class', 'itree-family');

      // Origin of descent — the point the children's lines are born from.
      let ux;
      let originY;
      const parentsBottom = Math.max(...pc.map((p) => p.cy)) + (cardH / 2);

      const fan = this.fanByFamily ? this.fanByFamily.get(family.id) : null;

      if (fan && pc.length === 2) {
        // Additional marriage of a person with several spouses. A straight line
        // at card height links the person (hub) to this spouse, running BEHIND
        // the cards in between (families are drawn before nodes, so the cards mask
        // it — it shows only in the gaps). The lines stack bottom-to-top by
        // marriage order: the 1st marriage is the adjacent couple bar (at card
        // centre), the 2nd sits just above it, the 3rd higher, and so on, so they
        // never overlap. This union's children descend from the spouse's own card.
        const hubPos = nodePositions[fan.hub];
        const spouseId = family.parents.find((id) => id !== fan.hub);
        const spousePos = spouseId != null ? nodePositions[spouseId] : null;
        const hub = hubPos
          ? { cx: hubPos.x + half, cy: hubPos.y + half }
          : { cx: pc[0].cx, cy: pc[0].cy };
        const sp = spousePos
          ? { cx: spousePos.x + half, cy: spousePos.y + half }
          : { cx: pc[pc.length - 1].cx, cy: pc[pc.length - 1].cy };
        const dir = sp.cx >= hub.cx ? 1 : -1;
        const lineY = hub.cy - fan.level * 9;
        const x1 = hub.cx + dir * (cardW / 2);
        const x2 = sp.cx - dir * (cardW / 2);
        const line = document.createElementNS(this.svgNS, 'path');
        line.setAttribute('class', 'itree-edge itree-edge--spouse');
        line.setAttribute('d', `M ${x1} ${lineY} L ${x2} ${lineY}`);
        g.appendChild(line);
        ux = sp.cx;
        originY = sp.cy + (cardH / 2);
      } else if (pc.length === 2) {
        // Couple: a bar links the two inner card edges at their shared centre.
        // The descent is born at its midpoint.
        const left = pc[0].cx <= pc[1].cx ? pc[0] : pc[1];
        const right = pc[0].cx <= pc[1].cx ? pc[1] : pc[0];
        const barY = (left.cy + right.cy) / 2;
        const bar = document.createElementNS(this.svgNS, 'path');
        bar.setAttribute('class', 'itree-edge itree-edge--spouse');
        bar.setAttribute('d', `M ${left.cx + cardW / 2} ${barY} L ${right.cx - cardW / 2} ${barY}`);
        g.appendChild(bar);
        ux = (left.cx + right.cx) / 2;
        originY = barY;
      } else {
        // Single known parent: descent is born at the card's bottom edge.
        ux = pc[0].cx;
        originY = pc[0].cy + (cardH / 2);
      }

      // Straight orthogonal descent from the union to a shared bus above the
      // children, then a riser to each — corners softly rounded. Reusing the
      // elbow builder means each child's connector shares the same vertical
      // stem (drawn over itself) and the same horizontal bus.
      const childTop = Math.min(...cc.map((c) => c.cy)) - (cardH / 2);
      const busY = (parentsBottom + childTop) / 2;
      cc.forEach((c) => {
        const endY = c.cy - (cardH / 2);
        const r = Math.min(
          12,
          Math.abs(c.cx - ux) / 2 || 12,
          Math.max(1, (endY - busY) / 2),
          Math.max(1, (busY - originY) / 2),
        );
        const path = document.createElementNS(this.svgNS, 'path');
        path.setAttribute('class', 'itree-edge itree-edge--lineage');
        path.setAttribute('d', this.elbowPath(ux, originY, c.cx, endY, busY, r));
        g.appendChild(path);
      });

      this.svg.appendChild(g);
    });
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
   * Calculate node positions.
   *
   * The vertical position is fixed by each node's generation; only the X is
   * solved, as a layered (Sugiyama-style) layout anchored at the root:
   *  A. descendants — leaf-pack the root's subtree so every child sits under the
   *     midpoint of its parents' union, packing sibling subtrees without overlap;
   *  B. ancestors — for each already-placed generation-0 anchor (root and its
   *     spouses), place each parent couple centred over their child, recursing up;
   *  C. a per-row safety sweep that forces a minimum gap (handles implex, the two
   *     ancestor pyramids colliding, and any residual overlap);
   *  D. finalise to the `{x, y, node}` contract, flat-packing any node the
   *     recursion never reached (disconnected individuals).
   *
   * Internally X is tracked as a card CENTRE (cx); the returned `x` is the
   * top-left corner (cx - nodeSize/2), matching what drawNodes/drawFamilies read.
   */
  calculatePositions(nodesByGen, families = []) {
    const { siblingSpacing } = this.config;

    const visibleIds = new Set();
    const genOf = {};
    Object.keys(nodesByGen).forEach((gen) => {
      nodesByGen[gen].forEach((n) => {
        visibleIds.add(n.id);
        genOf[n.id] = parseInt(gen, 10);
      });
    });

    const { unionsByParent, familyByChild } = this.indexFamilies(families, visibleIds);

    const ctx = {
      cx: {},
      placed: new Set(),
      doneFamilies: new Set(),
      cursor: 0,
      U: siblingSpacing,
      unionsByParent,
      familyByChild,
      families,
      visibleIds,
      genOf,
      fan: new Map(),
    };

    // A. Descendants from the root (authoritative over the generation-0 seam).
    const root = this.lastRoot;
    if (root && visibleIds.has(root)) {
      this.layoutPersonDown(root, ctx);
    }

    // B. Ancestors above each placed generation-0 anchor. Snapshot the anchors
    // first, since layoutAncestors adds keys (all in generations above 0).
    const anchors = Object.keys(ctx.cx).filter((id) => genOf[id] === 0);
    anchors.forEach((id) => this.layoutAncestors(id, ctx));

    // C. Guarantee a minimum horizontal gap on every row.
    this.resolveRowOverlaps(ctx, nodesByGen);

    // Fanned unions (drawn as raised marriage brackets) resolved during phase A.
    this.fanByFamily = ctx.fan;

    // D. Emit positions (flat-packing anything the recursion never reached).
    return this.finalizePositions(ctx, nodesByGen);
  }

  /**
   * Index the family list into lookups: every union a person is a parent of
   * (descent), and the single family a person is a child of (ascent).
   */
  // eslint-disable-next-line class-methods-use-this
  indexFamilies(families, visibleIds) {
    const unionsByParent = new Map();
    const familyByChild = new Map();

    families.forEach((f) => {
      f.parents.forEach((p) => {
        if (!visibleIds.has(p)) {
          return;
        }
        if (!unionsByParent.has(p)) {
          unionsByParent.set(p, []);
        }
        unionsByParent.get(p).push(f);
      });
      f.children.forEach((c) => {
        if (visibleIds.has(c) && !familyByChild.has(c)) {
          familyByChild.set(c, f);
        }
      });
    });

    return { unionsByParent, familyByChild };
  }

  /**
   * Place a person and their descendants (leaf-packing). Every visible child is
   * laid out first (recursively) so its subtree occupies a contiguous span; the
   * person and their spouse(s) are then set to straddle the midpoint of each
   * union's children. A person heading several unions is flanked
   * (spouse — person — spouse) and each union's children are recentred under
   * their own couple midpoint. Returns the {left, right} extent placed.
   */
  layoutPersonDown(personId, ctx) {
    if (ctx.placed.has(personId)) {
      const x = ctx.cx[personId];
      return { left: x, right: x };
    }
    ctx.placed.add(personId);

    const { U } = ctx;
    const unions = (ctx.unionsByParent.get(personId) || []).filter(
      (f) => !ctx.doneFamilies.has(f.id) && f.children.some((c) => ctx.visibleIds.has(c)),
    );

    if (unions.length === 0) {
      const x = ctx.cursor;
      ctx.cursor += U;
      ctx.cx[personId] = x;
      return { left: x, right: x };
    }

    // Lay out each union's children, recording that union's child-span/centre.
    const infos = [];
    unions.forEach((f) => {
      ctx.doneFamilies.add(f.id);
      let kl = Infinity;
      let kr = -Infinity;
      f.children.forEach((c) => {
        if (!ctx.visibleIds.has(c)) {
          return;
        }
        const span = this.layoutPersonDown(c, ctx);
        if (span.left < kl) kl = span.left;
        if (span.right > kr) kr = span.right;
      });
      const spouse = f.parents.find((p) => p !== personId && ctx.visibleIds.has(p)) || null;
      infos.push({
        family: f, spouse, kl, kr, center: (kl + kr) / 2,
      });
    });

    infos.sort((a, b) => a.center - b.center);

    let gl = Infinity;
    let gr = -Infinity;
    const acc = (x) => {
      if (x < gl) gl = x;
      if (x > gr) gr = x;
    };

    if (infos.length === 1) {
      const u = infos[0];
      const person = u.center - U / 2;
      ctx.cx[personId] = person;
      acc(person);
      acc(u.kl);
      acc(u.kr);
      if (u.spouse != null && !ctx.placed.has(u.spouse)) {
        ctx.cx[u.spouse] = u.center + U / 2;
        ctx.placed.add(u.spouse);
        acc(ctx.cx[u.spouse]);
      }
      return { left: gl, right: gr };
    }

    // Several unions: the first (leftmost) marriage is an ordinary adjacent
    // couple — person and spouse side by side, children from their midpoint.
    // Every additional spouse sits over the centre of its own children and links
    // back to the person with a straight marriage line at card height that passes
    // BEHIND the cards in between (see drawFamilies); that union's children
    // descend from the spouse. So every spouse reads as married to the person,
    // while each extra spouse's descendants clearly come from that spouse.
    const primary = infos[0];
    const person = primary.spouse != null ? primary.center - U / 2 : primary.center;
    ctx.cx[personId] = person;
    acc(person);
    acc(primary.kl);
    acc(primary.kr);
    if (primary.spouse != null && !ctx.placed.has(primary.spouse)) {
      ctx.cx[primary.spouse] = primary.center + U / 2;
      ctx.placed.add(primary.spouse);
      acc(primary.center + U / 2);
    }

    let level = 1;
    for (let i = 1; i < infos.length; i += 1) {
      const u = infos[i];
      if (u.spouse != null && !ctx.placed.has(u.spouse)) {
        ctx.cx[u.spouse] = u.center;
        ctx.placed.add(u.spouse);
      }
      const spouseCx = u.spouse != null && ctx.cx[u.spouse] != null ? ctx.cx[u.spouse] : u.center;
      ctx.fan.set(u.family.id, { hub: personId, level });
      level += 1;
      acc(spouseCx);
      acc(u.kl);
      acc(u.kr);
    }

    return { left: gl, right: gr };
  }

  /**
   * Place the parent couple of an already-positioned person centred over that
   * person (their union midpoint above the child), then recurse upward.
   */
  layoutAncestors(personId, ctx) {
    const fam = ctx.familyByChild.get(personId);
    const base = ctx.cx[personId];
    if (!fam || base == null) {
      return;
    }
    const { U } = ctx;
    const parents = fam.parents.filter((p) => ctx.visibleIds.has(p));

    if (parents.length === 1) {
      const p = parents[0];
      if (!ctx.placed.has(p)) {
        ctx.cx[p] = base;
        ctx.placed.add(p);
        this.layoutAncestors(p, ctx);
      }
      return;
    }

    const [pa, pb] = parents;
    if (pa != null && !ctx.placed.has(pa)) {
      ctx.cx[pa] = base - U / 2;
      ctx.placed.add(pa);
      this.layoutAncestors(pa, ctx);
    }
    if (pb != null && !ctx.placed.has(pb)) {
      ctx.cx[pb] = base + U / 2;
      ctx.placed.add(pb);
      this.layoutAncestors(pb, ctx);
    }
  }

  /**
   * Translate a placed subtree (a person plus all their descendants) by `dx`,
   * guarding against revisits so implex/cycles terminate.
   */
  shiftSubtree(personId, dx, ctx, seen) {
    if (seen.has(personId) || ctx.cx[personId] == null) {
      return;
    }
    seen.add(personId);
    ctx.cx[personId] += dx;
    (ctx.unionsByParent.get(personId) || []).forEach((f) => {
      f.children.forEach((c) => {
        if (ctx.visibleIds.has(c)) {
          this.shiftSubtree(c, dx, ctx, seen);
        }
      });
    });
  }

  /**
   * Force a minimum gap of one slot between the cards of every row WITHOUT ever
   * splitting a couple. A naive per-card push would shove one parent right while
   * leaving their partner behind, so two ancestor couples that meet (e.g. the
   * paternal and maternal grandparents pressed together above a narrow couple)
   * would interleave and their union bars would stamp across foreign cards.
   *
   * Instead, co-parents sharing a row are welded into a rigid block (union-find
   * over the family list); blocks are ordered left→right by their leftmost card
   * and any that crowd the previous block are shifted whole, preserving each
   * couple's internal offset. Couples therefore stay adjacent; only the gaps
   * between distinct unions grow.
   */
  // eslint-disable-next-line class-methods-use-this
  resolveRowOverlaps(ctx, nodesByGen) {
    const { U, families } = ctx;

    // Union-find over person ids; co-parents of one family on the same row weld.
    const parent = new Map();
    const ensure = (x) => { if (!parent.has(x)) parent.set(x, x); };
    const find = (x) => {
      let r = x;
      while (parent.get(r) !== r) r = parent.get(r);
      let cur = x;
      while (parent.get(cur) !== r) {
        const next = parent.get(cur);
        parent.set(cur, r);
        cur = next;
      }
      return r;
    };
    const union = (a, b) => { ensure(a); ensure(b); parent.set(find(a), find(b)); };

    families.forEach((f) => {
      const ps = f.parents.filter((p) => ctx.cx[p] != null);
      for (let i = 1; i < ps.length; i += 1) {
        if (ctx.genOf[ps[i]] === ctx.genOf[ps[0]]) union(ps[0], ps[i]);
      }
    });

    Object.keys(nodesByGen).forEach((gen) => {
      const ids = nodesByGen[gen].filter((n) => ctx.cx[n.id] != null).map((n) => n.id);
      if (ids.length === 0) return;

      const groups = new Map();
      ids.forEach((id) => {
        ensure(id);
        const root = find(id);
        if (!groups.has(root)) groups.set(root, []);
        groups.get(root).push(id);
      });

      const blocks = [...groups.values()].map((members) => {
        const xs = members.map((id) => ctx.cx[id]);
        return { members, min: Math.min(...xs), max: Math.max(...xs) };
      });
      blocks.sort((a, b) => a.min - b.min);

      for (let i = 1; i < blocks.length; i += 1) {
        const prev = blocks[i - 1];
        const cur = blocks[i];
        const needed = prev.max + U;
        if (cur.min < needed) {
          const dx = needed - cur.min;
          cur.members.forEach((id) => { ctx.cx[id] += dx; });
          cur.min += dx;
          cur.max += dx;
        }
      }
    });
  }

  /**
   * Convert the solved centres into the `{x, y, node}` contract, flat-packing any
   * visible node the recursion never reached (disconnected individuals) at the
   * end of its row.
   */
  finalizePositions(ctx, nodesByGen) {
    const { genSpacing, nodeSize } = this.config;
    const half = nodeSize / 2;
    const positions = {};

    Object.keys(nodesByGen).forEach((gen) => {
      const y = -parseInt(gen, 10) * genSpacing;
      const placed = [];
      const unplaced = [];
      nodesByGen[gen].forEach((n) => {
        if (ctx.cx[n.id] != null) {
          placed.push(n);
        } else {
          unplaced.push(n);
        }
      });

      placed.forEach((n) => {
        positions[n.id] = { x: ctx.cx[n.id] - half, y, node: n };
      });

      if (unplaced.length) {
        let start = 0;
        if (placed.length) {
          start = Math.max(...placed.map((n) => ctx.cx[n.id])) + ctx.U;
        }
        unplaced.forEach((n, i) => {
          const cx = start + i * ctx.U;
          ctx.cx[n.id] = cx;
          positions[n.id] = { x: cx - half, y, node: n };
        });
      }
    });

    return positions;
  }

  /**
   * Draw edges between nodes
   */
  drawEdges(edges, nodePositions, couplePairs, hasFamilies) {
    const { nodeSize, cardW, cardH } = this.config;
    const half = nodeSize / 2;
    const pairs = couplePairs || new Set();

    // Draw parent-child edges first (below), then couple/sibling links on top.
    const kindOrder = { SPOUSE: 2, SIBLING: 2 };
    const sorted = [...edges].sort(
      (a, b) => (kindOrder[a.kind] || 1) - (kindOrder[b.kind] || 1),
    );

    sorted.forEach((edge) => {
      const isLineage = edge.kind === 'CHILD' || edge.kind === 'PARENT';
      // Families draw their own junctions: skip the filiation elbows they cover
      // and the couple bars they already render.
      if (hasFamilies && isLineage) return;
      if (edge.kind === 'SPOUSE' && pairs.has(this.pairKey(edge.from, edge.to))) return;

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
        if (edge.kind === 'SPOUSE') {
          this.svg.appendChild(path);
          return;
        }
      } else {
        // Parent/child: straight orthogonal connector with softly rounded
        // corners, from the upper card's bottom to the lower card's top.
        const upper = a.cy <= b.cy ? a : b;
        const lower = a.cy <= b.cy ? b : a;
        const startY = upper.cy + (cardH / 2);
        const endY = lower.cy - (cardH / 2);
        const midY = (startY + endY) / 2;
        const r = Math.min(12, Math.abs(lower.cx - upper.cx) / 2, (endY - startY) / 2);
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
   * Outline of a card: a rounded rectangle whose bottom edge, when `drop` is
   * given, dips up into the shoulders of a teardrop and bulges out into a bulb
   * below the card — so the add-relative "+" reads as *growing out of* the card
   * rather than floating beside it. `drop` = { cx, r, neck, offset }.
   */
  // eslint-disable-next-line class-methods-use-this
  cardPath(x, y, w, h, rx, drop) {
    const x2 = x + w;
    const y2 = y + h;
    const parts = [
      `M ${x + rx} ${y}`,
      `H ${x2 - rx}`,
      `Q ${x2} ${y} ${x2} ${y + rx}`,
      `V ${y2 - rx}`,
      `Q ${x2} ${y2} ${x2 - rx} ${y2}`,
    ];

    if (drop) {
      const { cx, hw, depth } = drop;
      // A wide, shallow bump that swells gently out of the bottom edge —
      // not a hanging bulb. Two mirrored cubics dip down `depth` px and rise
      // back to the edge, so the card looks like it grows a soft lip.
      const by = y2 + depth;
      parts.push(
        `H ${cx + hw}`,
        `C ${cx + hw * 0.55} ${y2} ${cx + hw * 0.6} ${by} ${cx} ${by}`,
        `C ${cx - hw * 0.6} ${by} ${cx - hw * 0.55} ${y2} ${cx - hw} ${y2}`,
      );
    }

    parts.push(
      `H ${x + rx}`,
      `Q ${x} ${y2} ${x} ${y2 - rx}`,
      `V ${y + rx}`,
      `Q ${x} ${y} ${x + rx} ${y}`,
      'Z',
    );
    return parts.join(' ');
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

      // Every card is the same size (so a couple's link stays visible). The
      // principal is set apart in CSS instead — a slowly breathing glow on the
      // selected node — not by resizing.
      const cw = cardW;
      const ch = cardH;

      const cx = pos.x + half;
      const cy = pos.y + half;
      const x = cx - (cw / 2);
      const y = cy - (ch / 2);
      const sex = this.sexKey(node);

      const g = document.createElementNS(this.svgNS, 'g');
      const classes = ['itree-node', `itree-node--sex-${sex}`];
      if (node.isRoot) classes.push('itree-node--root');
      if (node.isImplex) classes.push('itree-node--implex');
      if (node.limited) classes.push('itree-node--limited');
      if (node.phantom) classes.push('itree-node--phantom');
      g.setAttribute('class', classes.join(' '));
      g.setAttribute('data-xref', node.id);
      // Full name/lifespan kept as an aria-label (no <title>, which the browser
      // renders as an intrusive hover tooltip).
      g.setAttribute('aria-label', node.lifespan ? `${node.label} (${node.lifespan})` : node.label);

      // Does this card carry an add-relative "+"? (editable, real person.)
      const hasAdd = Boolean(!node.phantom && node.add && this.onAddRelative);
      const dropHw = 20; // half-width of the bump along the bottom edge
      const dropDepth = 13; // how far the bump swells below the edge
      const drop = hasAdd ? { cx, hw: dropHw, depth: dropDepth } : null;

      // Card background — a rounded plaque. On editable cards its bottom edge
      // grows a teardrop that holds the "+", so the control belongs to the card.
      const card = document.createElementNS(this.svgNS, 'path');
      card.setAttribute('class', 'itree-card');
      card.setAttribute('d', this.cardPath(x, y, cw, ch, 10, drop));
      card.setAttribute('filter', 'url(#itree-shadow)');
      g.appendChild(card);

      // Sex accent — a coloured cap across the rounded top edge of the card.
      const accent = document.createElementNS(this.svgNS, 'path');
      accent.setAttribute('class', 'itree-accent');
      const capH = 6;
      const capR = 10;
      accent.setAttribute('d', [
        `M ${x} ${y + capR}`,
        `Q ${x} ${y} ${x + capR} ${y}`,
        `L ${x + cw - capR} ${y}`,
        `Q ${x + cw} ${y} ${x + cw} ${y + capR}`,
        `L ${x + cw} ${y + capH}`,
        `L ${x} ${y + capH}`,
        'Z',
      ].join(' '));
      g.appendChild(accent);

      // Portrait slot — a circular photo near the top-centre, overlapping the
      // coloured cap. Shows the photo when present; otherwise a silhouette, plus
      // a camera-to-upload button revealed on hover (when the viewer may edit).
      const rPhoto = 30;
      const pcx = cx;
      const pcy = y + 14 + rPhoto;

      const clipId = `itree-clip-${node.id}`;
      const clip = document.createElementNS(this.svgNS, 'clipPath');
      clip.setAttribute('id', clipId);
      const clipC = document.createElementNS(this.svgNS, 'circle');
      clipC.setAttribute('cx', String(pcx));
      clipC.setAttribute('cy', String(pcy));
      clipC.setAttribute('r', String(rPhoto));
      clip.appendChild(clipC);
      g.appendChild(clip);

      const well = document.createElementNS(this.svgNS, 'circle');
      well.setAttribute('class', 'itree-photo-well');
      well.setAttribute('cx', String(pcx));
      well.setAttribute('cy', String(pcy));
      well.setAttribute('r', String(rPhoto));
      g.appendChild(well);

      if (node.thumbnail) {
        const img = document.createElementNS(this.svgNS, 'image');
        img.setAttribute('href', node.thumbnail);
        img.setAttribute('x', String(pcx - rPhoto));
        img.setAttribute('y', String(pcy - rPhoto));
        img.setAttribute('width', String(rPhoto * 2));
        img.setAttribute('height', String(rPhoto * 2));
        img.setAttribute('preserveAspectRatio', 'xMidYMid slice');
        img.setAttribute('clip-path', `url(#${clipId})`);
        g.appendChild(img);
      } else if (!node.phantom) {
        // Simple avatar silhouette (head + shoulders) clipped to the well.
        const sil = document.createElementNS(this.svgNS, 'g');
        sil.setAttribute('class', 'itree-photo-placeholder');
        sil.setAttribute('clip-path', `url(#${clipId})`);
        const head = document.createElementNS(this.svgNS, 'circle');
        head.setAttribute('cx', String(pcx));
        head.setAttribute('cy', String(pcy - rPhoto * 0.12));
        head.setAttribute('r', String(rPhoto * 0.42));
        sil.appendChild(head);
        const body = document.createElementNS(this.svgNS, 'circle');
        body.setAttribute('cx', String(pcx));
        body.setAttribute('cy', String(pcy + rPhoto * 0.95));
        body.setAttribute('r', String(rPhoto * 0.72));
        sil.appendChild(body);
        g.appendChild(sil);
      }

      const ring = document.createElementNS(this.svgNS, 'circle');
      ring.setAttribute('class', 'itree-photo-ring');
      ring.setAttribute('cx', String(pcx));
      ring.setAttribute('cy', String(pcy));
      ring.setAttribute('r', String(rPhoto));
      g.appendChild(ring);

      // Camera-to-upload affordance, shown on hover over an editable card.
      if (!node.phantom && node.addMediaUrl && this.onAddMedia) {
        const cam = document.createElementNS(this.svgNS, 'g');
        cam.setAttribute('class', 'itree-card-photo');
        cam.setAttribute('data-photo-xref', node.id);
        const camBg = document.createElementNS(this.svgNS, 'circle');
        camBg.setAttribute('class', 'itree-card-photo__bg');
        camBg.setAttribute('cx', String(pcx));
        camBg.setAttribute('cy', String(pcy));
        camBg.setAttribute('r', String(rPhoto));
        cam.appendChild(camBg);
        const camIco = document.createElementNS(this.svgNS, 'path');
        camIco.setAttribute('class', 'itree-card-photo__icon');
        camIco.setAttribute('d', [
          `M ${pcx - 7} ${pcy - 3} h3 l1.3 -2 h3.4 l1.3 2 h3 a1.5 1.5 0 0 1 1.5 1.5 v6.5`,
          'a1.5 1.5 0 0 1 -1.5 1.5 h-13 a1.5 1.5 0 0 1 -1.5 -1.5 v-6.5 a1.5 1.5 0 0 1 1.5 -1.5 z',
          `M ${pcx} ${pcy + 1.5} m -3 0 a3 3 0 1 0 6 0 a3 3 0 1 0 -6 0 z`,
        ].join(' '));
        cam.appendChild(camIco);
        cam.appendChild(this.makeTitle('Añadir imagen'));
        g.appendChild(cam);
      }

      // Name (wrapped up to 2 lines) and lifespan — centred beneath the photo.
      const avgChar = 7.1;
      const maxChars = Math.max(6, Math.floor((cw - 24) / avgChar));
      const lines = this.wrapLabel(node.label, maxChars, 2);
      const hasDates = Boolean(node.lifespan);
      const tx = cx;
      const textAnchor = 'middle';

      const nameLineH = 16;
      let ty = pcy + rPhoto + 20;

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
        dates.setAttribute('y', String(ty + 17));
        dates.setAttribute('text-anchor', textAnchor);
        dates.textContent = node.lifespan.replace('-', '–');
        g.appendChild(dates);
      }

      // (The per-card copy-link button was removed: sharing now lives in the side
      // panel as a dedicated "Compartir enlace" action.)

      // Phantom (unknown spouse): offer to create the missing individual when the
      // viewer may edit, mirroring the panel's pencil.
      if (node.phantom && node.createUrl && this.onCreate) {
        const create = document.createElementNS(this.svgNS, 'g');
        create.setAttribute('class', 'itree-card-create');
        create.setAttribute('data-create-xref', node.id);
        const bg = document.createElementNS(this.svgNS, 'circle');
        bg.setAttribute('class', 'itree-card-create__bg');
        bg.setAttribute('cx', String(cx));
        bg.setAttribute('cy', String(y + ch - 14));
        bg.setAttribute('r', '11');
        create.appendChild(bg);
        const plus = document.createElementNS(this.svgNS, 'text');
        plus.setAttribute('class', 'itree-card-create__sign');
        plus.setAttribute('x', String(cx));
        plus.setAttribute('y', String(y + ch - 14));
        plus.setAttribute('text-anchor', 'middle');
        plus.setAttribute('dominant-baseline', 'central');
        plus.textContent = '+';
        create.appendChild(plus);
        create.appendChild(this.makeTitle('Crear individuo'));
        g.appendChild(create);
      }

      // Implex marker (person also appears elsewhere in the tree)
      if (node.isImplex) {
        const badge = document.createElementNS(this.svgNS, 'text');
        badge.setAttribute('class', 'itree-implex-badge');
        badge.setAttribute('x', String(x + cw - 8));
        badge.setAttribute('y', String(y + 16));
        badge.setAttribute('text-anchor', 'end');
        badge.textContent = '↗';
        badge.appendChild(this.makeTitle('También aparece en otra rama'));
        g.appendChild(badge);
      }

      // Add-relative "+" — lives inside the bump that grows from the card's
      // bottom edge (drawn as part of the card outline above). No separate disc:
      // just a small, crisp plus drawn with two strokes so it seats cleanly in
      // the bump, plus a transparent hit target. Opens a menu.
      if (hasAdd) {
        const addBtn = document.createElementNS(this.svgNS, 'g');
        addBtn.setAttribute('class', 'itree-card-add');
        addBtn.setAttribute('data-add-xref', node.id);
        const aby = y + ch + dropDepth * 0.36; // seated slightly high in the bump
        const hit = document.createElementNS(this.svgNS, 'circle');
        hit.setAttribute('class', 'itree-card-add__hit');
        hit.setAttribute('cx', String(cx));
        hit.setAttribute('cy', String(aby));
        hit.setAttribute('r', String(dropHw * 0.6));
        addBtn.appendChild(hit);
        const arm = 3; // half-length of each plus stroke
        const plus = document.createElementNS(this.svgNS, 'path');
        plus.setAttribute('class', 'itree-card-add__plus');
        plus.setAttribute('d', `M ${cx - arm} ${aby} H ${cx + arm} M ${cx} ${aby - arm} V ${aby + arm}`);
        addBtn.appendChild(plus);
        addBtn.appendChild(this.makeTitle('Añadir familiar'));
        g.appendChild(addBtn);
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
      // The "−" (collapse) control is disabled for now — kept in code but not
      // rendered — because it read as unintuitive. Only the "+" on already
      // collapsed branches is shown.
      if (!collapsed) {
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
    const near = (sel) => (el && el.closest ? el.closest(sel) : null);

    // A branch toggle takes precedence over selecting the node beneath it.
    const toggle = near('.itree-toggle');
    if (toggle) {
      this.toggleCollapse(toggle.getAttribute('data-toggle-xref'));
      return;
    }

    // Per-card create button takes precedence over selection.
    const create = near('.itree-card-create');
    if (create && this.onCreate) {
      const cn = this.nodeById ? this.nodeById[create.getAttribute('data-create-xref')] : null;
      if (cn) this.onCreate(cn);
      return;
    }
    const photo = near('.itree-card-photo');
    if (photo && this.onAddMedia) {
      const cn = this.nodeById ? this.nodeById[photo.getAttribute('data-photo-xref')] : null;
      if (cn) this.onAddMedia(cn);
      return;
    }

    // Add-relative "+" takes precedence over selecting the card beneath it.
    const addBtn = near('.itree-card-add');
    if (addBtn && this.onAddRelative) {
      const cn = this.nodeById ? this.nodeById[addBtn.getAttribute('data-add-xref')] : null;
      if (cn) this.onAddRelative(cn, clientX, clientY);
      return;
    }

    const g = near('.itree-node');
    if (!g) return;
    const xref = g.getAttribute('data-xref');
    const node = this.nodeById ? this.nodeById[xref] : null;
    if (!node || node.phantom) return;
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
   * Pan (keeping the current zoom) so a given node sits in the middle of the
   * stage. Used when an additive selection expands the tree: the newly picked
   * person is brought into view without dropping anyone already visible.
   */
  centerOnNode(xref) {
    const pos = this.lastPositions ? this.lastPositions[xref] : null;
    if (!pos) {
      return;
    }
    const half = this.config.nodeSize / 2;
    this.centerOnContent(pos.x + half, pos.y + half);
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
