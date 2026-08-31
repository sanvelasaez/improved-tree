/**
 * TreeRenderer - Handles SVG rendering and interaction
 */

import t from './i18n';
import buildExportSvgFrom from './svg-export';
import { buildPedigreeTree, layoutPedigree } from './pedigreeLayout';

// Module-level cache of graph responses, keyed by full request URL (params
// included). Shared by every renderer so reopening the overlay — or toggling an
// option back to a previous combo — renders from memory with no network round
// trip. Bounded by a simple FIFO cap; genealogical graphs are small JSON.
const GRAPH_CACHE = new Map();
const GRAPH_CACHE_MAX = 24;

// Shared zoom clamp for wheel, buttons and the two-finger pinch.
const MIN_SCALE = 0.35;
const MAX_SCALE = 3;

function cacheGraph(key, graph) {
  GRAPH_CACHE.set(key, graph);
  if (GRAPH_CACHE.size > GRAPH_CACHE_MAX) {
    GRAPH_CACHE.delete(GRAPH_CACHE.keys().next().value);
  }
}

// Peticiones de grafo en vuelo por URL: un doble clic en «Actualizar» o dos
// llamantes concurrentes comparten la misma promesa en vez de lanzar dos
// builds completos contra el servidor.
const GRAPH_INFLIGHT = new Map();

// Tope de espera de todas las peticiones del módulo: sin él, un servidor
// colgado deja el spinner girando para siempre — indistinguible de «roto».
const FETCH_TIMEOUT_MS = 20000;

export function fetchWithTimeout(url, ms = FETCH_TIMEOUT_MS) {
  if (typeof AbortSignal !== 'undefined' && typeof AbortSignal.timeout === 'function') {
    return fetch(url, { signal: AbortSignal.timeout(ms) });
  }
  if (typeof AbortController === 'undefined') {
    return fetch(url);
  }
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), ms);
  const request = fetch(url, { signal: controller.signal });
  const clear = () => clearTimeout(timer);
  request.then(clear, clear);
  return request;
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
      // Column pitch of the invisible layout grid. Wide enough that every card
      // leaves a clear vertical gutter beside it for orthogonal edge routing.
      colStep: options.colStep
        || Math.max(options.siblingSpacing || 180, (options.cardW || 150) + 60),
      fontScale: options.fontScale || 1,
      ...options,
    };
    this.svgNS = 'http://www.w3.org/2000/svg';
    // Bases para la escala de texto (A/A+/A++): setFontScale recalcula alto
    // de tarjeta y separación de generaciones a partir de estos valores.
    this.baseCardH = this.config.cardH;
    this.baseGenSpacing = this.config.genSpacing;

    this.scale = 1;
    this.panX = 0;
    this.panY = 0;
    this.currentGraph = null;
    this.onSelect = options.onSelect || null;
    this.onCopyLink = options.onCopyLink || null;
    this.onCreate = options.onCreate || null;
    this.onAddMedia = options.onAddMedia || null;
    this.onAddRelative = options.onAddRelative || null;
    this.onEdgeSelect = options.onEdgeSelect || null;
    // Called when an interactive graph fetch fails (never for prefetches), so
    // the shell can surface it (toast); without it a failed load was silent.
    this.onLoadError = options.onLoadError || null;
    this.selectedXref = null;
    // Vista Pedigrí: modo de dibujo, colapsos por alias y callbacks propios
    // (los asigna el shell tras construir, como onSelect/onAddParents).
    this.viewMode = 'tree';
    this.onPedigreeExpand = null;
    this.onPickRootChild = null;
    this.pedCollapsed = new Set();
    this.pedExpanded = new Set();
    this.aliasByXref = new Map();
    // Monotonic token so a slow graph fetch can't overwrite a newer one.
    this.loadSeq = 0;
    // Positions from the last render, so the shell can recenter on a node.
    this.lastPositions = null;
    // Set of xrefs whose outward branch (further from root) is collapsed/hidden.
    this.collapsed = new Set();
    this.lastRoot = null;
    this.loading = svgElement.parentElement?.querySelector('[data-loading]');
    this.truncatedNotice = svgElement.parentElement?.querySelector('[data-truncated]');
    this.errorBox = null;

    const stage = svgElement.parentElement;
    this.minimap = stage ? stage.querySelector('[data-itree-minimap]') : null;
    this.minimapSvg = stage ? stage.querySelector('[data-itree-minimap-svg]') : null;
    this.minimapViewport = null;

    // Re-encuadre al cambiar el tamaño de la ventana o girar el dispositivo:
    // el zoom elegido para el tamaño anterior deja tarjetas gigantes o
    // ilegibles. Se salta mientras se escribe (el teclado virtual de Android
    // dispara resize) y se retira en dispose().
    this.resizeTimer = null;
    this.onWindowResize = () => {
      window.clearTimeout(this.resizeTimer);
      this.resizeTimer = window.setTimeout(() => {
        const ae = document.activeElement;
        if (ae && (ae.tagName === 'INPUT' || ae.tagName === 'TEXTAREA')) {
          return;
        }
        this.refit();
      }, 250);
    };
    window.addEventListener('resize', this.onWindowResize);

    this.setupEventHandlers();
    this.setupMinimap();
  }

  /**
   * Suelta los listeners globales del renderer (el shell lo llama al
   * desmontarse — sin esto cada apertura del overlay filtraba un renderer
   * entero retenido por el listener de resize).
   */
  dispose() {
    window.removeEventListener('resize', this.onWindowResize);
    window.clearTimeout(this.resizeTimer);
    if (this.stopMomentum) {
      this.stopMomentum();
    }
    this.currentGraph = null;
    this.lastPositions = null;
    this.pinnedPositions = null;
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

    // Una petición idéntica ya en vuelo se comparte, no se duplica.
    if (GRAPH_INFLIGHT.has(cacheKey)) {
      return GRAPH_INFLIGHT.get(cacheKey);
    }

    this.clearError();

    // Only block with the spinner on the very first load. On re-navigation the
    // existing tree stays fully interactive and its cards pulse to signal that
    // fresh data is on the way, until the new graph swaps in.
    if (this.currentGraph) {
      this.setReloading(true);
    } else {
      this.showLoading(true);
    }

    const request = fetchWithTimeout(cacheKey)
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
        if (this.onLoadError) {
          this.onLoadError(error);
        }
        if (!this.currentGraph) {
          // Nada en pantalla: estado de error en el propio escenario, con
          // botón grande de reintento (el toast solo no da salida).
          this.showError(t('graphLoadError'), t('retry'), () => {
            this.fetchGraphData(graphUrl, params).then((graph) => {
              if (graph) {
                this.currentGraph = graph;
                this.renderGraph(graph);
              }
            });
          });
        }
        return null;
      });
    GRAPH_INFLIGHT.set(cacheKey, request);
    const release = () => GRAPH_INFLIGHT.delete(cacheKey);
    request.then(release, release);
    return request;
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
    if (GRAPH_CACHE.has(cacheKey) || GRAPH_INFLIGHT.has(cacheKey)) {
      return Promise.resolve();
    }
    return fetchWithTimeout(cacheKey, 15000)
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
  /**
   * Cambia el modo de dibujo (árbol vertical / pedigrí horizontal). NO
   * re-renderiza: el shell recarga el grafo después (los params cambian).
   */
  setViewMode(mode) {
    if (mode === this.viewMode) {
      return;
    }
    this.viewMode = mode;
    this.pedCollapsed.clear();
    this.pedExpanded.clear();
    this.collapsed.clear();
  }

  renderGraph(inputGraph) {
    this.clearError();
    if (!inputGraph.nodes || inputGraph.nodes.length === 0) {
      this.showError(t('noGraphData'));
      return;
    }

    // Vista Pedigrí: layout propio (los huecos de padres del modo árbol no
    // se sintetizan aquí — los dibuja drawPedigreeCreates).
    if (this.viewMode === 'pedigree') {
      this.renderPedigree(inputGraph);
      return;
    }

    // (El «+» de cada tarjeta ya ofrece añadir padres/cónyuges/hijos: el
    // árbol no sintetiza tarjetas hueco de padres — solo el pedigrí las usa.)
    const graph = inputGraph;

    // Nombre accesible del gráfico: sin él, un lector de pantalla ni siquiera
    // anuncia que existe un árbol.
    this.svg.setAttribute('role', 'group');
    this.svg.setAttribute('aria-label', `${t('treeSvgLabel')} (${graph.nodes.length})`);

    // FLIP: fotografía de dónde está cada tarjeta ANTES de redibujar — al
    // final del render, las supervivientes se deslizan de ahí a su sitio.
    const firstRects = this.captureNodeRects();

    // A different root means any collapse state from the previous tree is stale.
    // El cambio de rama SUAVE (píldora: preserveLayoutOnce) cambia el root
    // — la poda pasa a la familia nueva — pero CONSERVA el layout congelado:
    // los supervivientes no se mueven y la rama nueva se concatena.
    const rootChanged = graph.root !== this.lastRoot;
    const softReroot = rootChanged && this.preserveLayoutOnce === true;
    this.preserveLayoutOnce = false;
    if (rootChanged) {
      this.collapsed = new Set();
      this.lastRoot = graph.root;
      if (!softReroot) {
        // Re-root DURO (Refresh, primera carga): aquí sí se reestructura.
        this.pinnedPositions = null;
      }
      // Fade-in del lienzo SOLO en el primer dibujo (lienzo vacío): en un
      // re-root con contenido, el FLIP ya lleva la transición y atenuar las
      // líneas un instante resultaba un parpadeo molesto.
      if (!firstRects.size) {
        this.svg.classList.remove('itree-canvas-in');
        this.svg.getBoundingClientRect(); // reinicia la animación
        this.svg.classList.add('itree-canvas-in');
      }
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

    // Poda MyHeritage: la ascendencia de quien NO es rama principal (suegros,
    // ascendencia de tíos políticos…) queda oculta; su tarjeta luce la
    // píldora desplegable que re-enraíza el árbol en esa persona.
    const collateral = this.computeCollateralAncestors(graph);
    collateral.hidden.forEach((id) => hidden.add(id));
    this.expandPill = collateral.pill;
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

    // Families with children drive the drawn junctions; the full couple list
    // (childless unions included) still matters for the layout, so spouses
    // without offspring stay glued together instead of drifting apart.
    const allFamilies = (graph.families || []).filter((f) => f.parents.length);
    const families = allFamilies.filter((f) => f.children.length);

    // ¿Cuántas familias comparte cada progenitor y en qué orden? El nivel de
    // la barra de cada pareja (recta, apilada de abajo arriba) y el origen de
    // su descendencia salen de aquí. Cuenta TODAS las uniones, con o sin
    // hijos, en el orden cronológico que entrega el backend.
    this.parentUse = new Map();
    this.famRank = new Map();
    this.familyById = new Map(allFamilies.map((f) => [f.id, f]));
    allFamilies.forEach((f) => {
      f.parents.forEach((pid) => {
        const n = this.parentUse.get(pid) || 0;
        this.parentUse.set(pid, n + 1);
        if (!this.famRank.has(f.id)) {
          this.famRank.set(f.id, new Map());
        }
        this.famRank.get(f.id).set(pid, n);
      });
    });

    // Layout. Con el árbol YA generado (mismo principal), el layout está
    // CONGELADO: cada tarjeta visible conserva su posición histórica y los
    // nodos nuevos se CONCATENAN en huecos libres junto a su pariente —
    // nada de lo que el usuario ya ve se mueve ni un píxel. El layout
    // completo (Sugiyama) solo corre en el primer dibujo o tras un re-root.
    const usedConcat = !!this.pinnedPositions;
    let nodePositions;
    if (usedConcat) {
      nodePositions = this.concatLayout(visibleNodes, graph);
    } else {
      nodePositions = this.calculatePositions(nodesByGen, families, allFamilies);
      this.pinnedPositions = {};
    }
    // La memoria congelada conserva también a los que hoy no se ven (un
    // pariente podado recupera exactamente su hueco si vuelve a aparecer).
    Object.assign(this.pinnedPositions, nodePositions);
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
    // Both passes share the anchor/bridge lane counters, so a connector drawn later
    // is offset from the ones already touching the same card edge.
    this.bridgeLanes = new Map();
    this.anchorLanes = new Map();
    this.drawFamilies(families, nodePositions);
    this.drawEdges(visibleEdges, nodePositions, couplePairs, families.length > 0);

    // Draw nodes
    this.drawNodes(visibleNodes, nodePositions);

    // Draw collapse/expand toggles on branch nodes
    this.drawToggles(visibleNodes, nodePositions);

    // Set viewBox. Si se concatenó, el viewBox puede crecer — y eso re-mapea
    // el mundo a la pantalla (s0/offset cambian): compensamos escala y pan
    // para que TODO lo ya visible quede clavado exactamente donde estaba y
    // los nodos nuevos simplemente aparezcan alrededor.
    const gPrev = usedConcat ? this.viewGeometry() : null;
    this.setViewBox(nodePositions);
    if (gPrev) {
      const gNew = this.viewGeometry();
      if (gNew && gNew.s0 > 0) {
        const k = gPrev.s0 / gNew.s0;
        const px0 = gPrev.offsetX - gPrev.minX * gPrev.s0;
        const py0 = gPrev.offsetY - gPrev.minY * gPrev.s0;
        const px1 = gNew.offsetX - gNew.minX * gNew.s0;
        const py1 = gNew.offsetY - gNew.minY * gNew.s0;
        const prevScale = this.scale;
        this.scale *= k;
        this.panX += prevScale * (px0 - gPrev.sw / 2) - this.scale * (px1 - gNew.sw / 2);
        this.panY += prevScale * (py0 - gPrev.sh / 2) - this.scale * (py1 - gNew.sh / 2);
        this.updateTransform();
      }
    }

    this.showTruncatedNotice(Boolean(graph.meta && graph.meta.truncated));
    this.ensureFocusRing();
    this.runFlip(firstRects);
    this.renderMinimap();
  }

  /**
   * FLIP (First-Last-Invert-Play), fase «First»: posición en pantalla de cada
   * tarjeta visible, indexada por xref. Se toma antes de vaciar el lienzo.
   */
  captureNodeRects() {
    const map = new Map();
    this.svg.querySelectorAll('g.itree-node[data-xref]').forEach((el) => {
      map.set(el.getAttribute('data-xref'), el.getBoundingClientRect());
    });
    return map;
  }

  /**
   * FLIP, fases «Last-Invert-Play»: tras el re-render, cada tarjeta que ya
   * existía arranca desde su posición vieja (offset CSS en unidades de
   * usuario) y se desliza a la nueva; las nuevas y las líneas aparecen en
   * fundido. config.flipLimit (panel de control) acota cuántas se mueven a
   * la vez (0 = sin límite).
   */
  runFlip(firstRects) {
    if (!firstRects || !firstRects.size) {
      return;
    }
    if (window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
      return;
    }
    const ctm = this.svg.getScreenCTM();
    if (!ctm || !ctm.a) {
      return;
    }
    const moves = [];
    const fresh = [];
    this.svg.querySelectorAll('g.itree-node[data-xref]').forEach((el) => {
      const first = firstRects.get(el.getAttribute('data-xref'));
      if (!first) {
        fresh.push(el);
        return;
      }
      const last = el.getBoundingClientRect();
      // Delta en píxeles de pantalla → unidades de usuario del svg (el CSS
      // transform de un elemento SVG opera en su sistema local).
      const dx = (first.left - last.left) / ctm.a;
      const dy = (first.top - last.top) / ctm.a;
      if (Math.abs(dx) >= 1 || Math.abs(dy) >= 1) {
        moves.push({ el, dx, dy });
      }
    });
    if (!moves.length) {
      return;
    }
    const limit = Number(this.config.flipLimit) || 0;
    if (limit > 0 && moves.length > limit) {
      return;
    }
    // Invert: colocar cada tarjeta donde estaba (los nodos no llevan
    // transform propio: el estilo inline no pisa nada y gana al :hover).
    moves.forEach((m) => {
      const node = m.el;
      node.style.transform = `translate(${m.dx}px, ${m.dy}px)`;
    });
    fresh.forEach((el) => el.classList.add('itree-flip-in'));
    this.svg.getBoundingClientRect(); // fija el punto de partida
    // Play: transición hasta su posición real.
    moves.forEach((m) => {
      const node = m.el;
      node.classList.add('itree-flip');
      node.style.transform = 'translate(0px, 0px)';
    });
    clearTimeout(this.flipTimer);
    this.flipTimer = setTimeout(() => {
      moves.forEach((m) => {
        const node = m.el;
        node.classList.remove('itree-flip');
        node.style.transform = '';
      });
      fresh.forEach((el) => el.classList.remove('itree-flip-in'));
    }, 600);
  }

  /**
   * Vista Pedigrí: solo ancestros, horizontal izquierda→derecha, raíz en la
   * columna 0, padre arriba/madre abajo. Reutiliza drawNodes (tarjetas,
   * selección, edición) sobre posiciones del tidy layout de pedigreeLayout.
   */
  renderPedigree(graph) {
    this.svg.setAttribute('role', 'group');
    this.svg.setAttribute('aria-label', `${t('treeSvgLabel')} (${graph.nodes.length})`);
    if (graph.root !== this.lastRoot) {
      this.pedCollapsed = new Set();
      this.pedExpanded = new Set();
      this.lastRoot = graph.root;
    }
    this.svg.innerHTML = '';
    this.ensureDefs();

    const tree = buildPedigreeTree(graph, this.pedCollapsed);
    const { positions } = layoutPedigree(tree, this.config);

    // Lista de render: clones alias (implex duplicado). nodeById indexa por
    // xref real (hit-testing) y por aliasKey (minimapa/posiciones).
    const renderNodes = [];
    this.aliasByXref = new Map();
    this.nodeById = {};
    graph.nodes.forEach((n) => {
      this.nodeById[n.id] = n;
    });
    tree.slots.forEach((slot, key) => {
      renderNodes.push({ ...slot.node, renderKey: key });
      this.nodeById[key] = slot.node;
      if (!this.aliasByXref.has(slot.node.id)) {
        this.aliasByXref.set(slot.node.id, []);
      }
      this.aliasByXref.get(slot.node.id).push(key);
    });

    // Posiciones planas por aliasKey + una entrada por xref real (el primer
    // alias) para centerOnNode/holdAnchor/screenPointOf.
    const flat = {};
    positions.forEach((pos, key) => {
      flat[key] = pos;
    });
    this.aliasByXref.forEach((keys, xref) => {
      if (keys.length && positions.has(keys[0])) {
        flat[xref] = positions.get(keys[0]);
      }
    });
    this.lastPositions = flat;

    this.familyById = new Map();
    this.parentUse = new Map();
    this.famRank = new Map();

    this.drawPedigreeEdges(tree, positions);
    this.drawNodes(renderNodes, flat);
    this.drawPedigreeCreates(tree, positions);
    this.drawPedigreeArrows(tree, positions, graph);
    this.setViewBox(flat);
    // Los placeholders «Añadir padre/madre» viven una columna a la derecha
    // de su hijo y ±media fila: sin ampliar el encuadre quedaban cortados
    // por el borde del viewBox.
    let hasCreates = false;
    tree.slots.forEach((slot) => {
      if (slot.node.canEdit && (slot.missingFather || slot.missingMother)) {
        hasCreates = true;
      }
    });
    const vb0 = (this.svg.getAttribute('viewBox') || '').split(/\s+/).map(Number);
    if (hasCreates && this.onAddParents && vb0.length === 4) {
      const colW = this.config.cardW + 110;
      const rowH = this.config.cardH + 28;
      this.svg.setAttribute(
        'viewBox',
        `${vb0[0]} ${vb0[1] - rowH * 0.55} ${vb0[2] + colW} ${vb0[3] + rowH * 1.1}`,
      );
    }
    // Con pocos ancestros el encuadre «meet» agiganta las tarjetas: ancho
    // mínimo de escena DINÁMICO según el lienzo real (tarjetas ~naturales
    // en cualquier pantalla, de móvil a 4K) en vez de un fijo que en
    // pantallas estrechas dejaba la parte derecha fuera.
    const minW = Math.max(900, Math.round((this.svg.clientWidth || 1300) / 1.15));
    const vb = (this.svg.getAttribute('viewBox') || '').split(/\s+/).map(Number);
    if (vb.length === 4 && vb[2] < minW) {
      const grow = (minW - vb[2]) / 2;
      this.svg.setAttribute('viewBox', `${vb[0] - grow} ${vb[1]} ${minW} ${vb[3]}`);
    }
    this.showTruncatedNotice(Boolean(graph.meta && graph.meta.truncated));
    this.ensureFocusRing();
    this.renderMinimap();
  }

  /**
   * Llaves ortogonales hijo→progenitores: del borde derecho de la tarjeta
   * del hijo al borde izquierdo de cada progenitor, con codos redondeados.
   */
  drawPedigreeEdges(tree, positions) {
    const { nodeSize, cardW } = this.config;
    const half = nodeSize / 2;
    const g = document.createElementNS(this.svgNS, 'g');
    g.setAttribute('class', 'itree-pedge');

    tree.slots.forEach((slot, key) => {
      const pos = positions.get(key);
      if (!pos) {
        return;
      }
      const childRight = { x: pos.x + half + cardW / 2, y: pos.y + half };
      [slot.fatherKey, slot.motherKey].forEach((pk) => {
        if (!pk || !positions.has(pk)) {
          return;
        }
        const pPos = positions.get(pk);
        const parentLeft = { x: pPos.x + half - cardW / 2, y: pPos.y + half };
        const gutterX = (childRight.x + parentLeft.x) / 2;
        const r = Math.min(10, Math.abs(parentLeft.y - childRight.y) / 2 || 10);
        let d;
        if (Math.abs(parentLeft.y - childRight.y) < 1) {
          d = `M ${childRight.x} ${childRight.y} L ${parentLeft.x} ${parentLeft.y}`;
        } else {
          const dir = parentLeft.y > childRight.y ? 1 : -1;
          d = [
            `M ${childRight.x} ${childRight.y}`,
            `L ${gutterX - r} ${childRight.y}`,
            `Q ${gutterX} ${childRight.y} ${gutterX} ${childRight.y + dir * r}`,
            `L ${gutterX} ${parentLeft.y - dir * r}`,
            `Q ${gutterX} ${parentLeft.y} ${gutterX + r} ${parentLeft.y}`,
            `L ${parentLeft.x} ${parentLeft.y}`,
          ].join(' ');
        }
        const path = document.createElementNS(this.svgNS, 'path');
        path.setAttribute('class', 'itree-edge itree-edge--lineage');
        path.setAttribute('d', d);
        g.appendChild(path);
      });
    });
    this.svg.appendChild(g);
  }

  /**
   * Flechas de rama en el borde derecho: contraer (‹), revelar (› con
   * contador) o cargar más ancestros (›, hasMore derivado). En la raíz,
   * flecha ‹ a la izquierda para el popover de hijos.
   */
  drawPedigreeArrows(tree, positions, graph) {
    const { nodeSize, cardW } = this.config;
    const half = nodeSize / 2;

    const makeArrow = (cx, cy, action, key, xref, chev, count, titleTxt) => {
      const g = document.createElementNS(this.svgNS, 'g');
      g.setAttribute('class', 'itree-parrow itree-noprint');
      g.setAttribute('data-parrow-action', action);
      g.setAttribute('data-parrow-key', key || '');
      g.setAttribute('data-parrow-xref', xref || '');
      g.setAttribute('role', 'button');
      g.setAttribute('tabindex', '0');
      g.setAttribute('aria-label', titleTxt);
      const hit = document.createElementNS(this.svgNS, 'circle');
      hit.setAttribute('class', 'itree-parrow__hit');
      hit.setAttribute('cx', String(cx));
      hit.setAttribute('cy', String(cy));
      hit.setAttribute('r', '20');
      g.appendChild(hit);
      const bg = document.createElementNS(this.svgNS, 'circle');
      bg.setAttribute('class', 'itree-parrow__bg');
      bg.setAttribute('cx', String(cx));
      bg.setAttribute('cy', String(cy));
      bg.setAttribute('r', '9');
      g.appendChild(bg);
      const path = document.createElementNS(this.svgNS, 'path');
      path.setAttribute('class', 'itree-parrow__chev');
      const dx = chev === '<' ? 1.8 : -1.8;
      path.setAttribute('d', `M ${cx + dx} ${cy - 3.4} L ${cx - dx} ${cy} L ${cx + dx} ${cy + 3.4}`);
      g.appendChild(path);
      if (count > 0) {
        const badge = document.createElementNS(this.svgNS, 'text');
        badge.setAttribute('class', 'itree-toggle__count');
        badge.setAttribute('x', String(cx));
        badge.setAttribute('y', String(cy - 13));
        badge.setAttribute('text-anchor', 'middle');
        badge.textContent = `+${count}`;
        g.appendChild(badge);
      }
      const title = document.createElementNS(this.svgNS, 'title');
      title.textContent = titleTxt;
      g.appendChild(title);
      this.svg.appendChild(g);
    };

    tree.slots.forEach((slot, key) => {
      const pos = positions.get(key);
      if (!pos) {
        return;
      }
      const cx = pos.x + half + cardW / 2;
      const cy = pos.y + half;
      if (slot.collapsed) {
        makeArrow(cx, cy, 'reveal', key, slot.node.id, '>', slot.hiddenCount, t('expandBranch'));
      } else if (slot.fatherKey || slot.motherKey) {
        // Contraíble: solo cuando la rama la expandió el usuario o está en
        // la zona profunda (evita sembrar ‹ por todo el pedigrí).
        if (this.pedExpanded.has(slot.node.id) || slot.depth >= 1) {
          makeArrow(cx, cy, 'collapse', key, slot.node.id, '<', 0, t('collapseBranch'));
        }
      } else if (slot.hasMore) {
        makeArrow(cx, cy, 'fetch', key, slot.node.id, '>', 0, t('expandBranch'));
      }
    });

    // Raíz: flecha de descendencia (popover de hijos).
    const rootChildren = (graph.meta && graph.meta.rootChildren) || [];
    const rootPos = positions.get(tree.rootKey);
    if (rootChildren.length && rootPos) {
      makeArrow(
        rootPos.x + half - cardW / 2,
        rootPos.y + half,
        'children',
        tree.rootKey,
        graph.root,
        '<',
        0,
        t('showChildren'),
      );
    }
  }

  /**
   * Placeholders punteados «Añadir padre / Añadir madre» en los huecos
   * reales del registro (solo editores con la pref de huecos activa).
   */
  drawPedigreeCreates(tree, positions) {
    if (!this.onAddParents || this.config.parentPlaceholders === false) {
      return;
    }
    const { nodeSize, cardW, cardH } = this.config;
    const half = nodeSize / 2;
    const colW = cardW + 110;
    const rowH = cardH + 28;
    const truncated = Boolean(
      this.currentGraph && this.currentGraph.meta && this.currentGraph.meta.truncated,
    );
    if (truncated) {
      return; // el recorte por límite produciría huecos falsos
    }

    tree.slots.forEach((slot, key) => {
      if (!slot.node.canEdit) {
        return;
      }
      const pos = positions.get(key);
      if (!pos) {
        return;
      }
      [['missingFather', 'father', -1], ['missingMother', 'mother', 1]].forEach(([flag, role, dir]) => {
        if (!slot[flag]) {
          return;
        }
        const cx = pos.x + colW + half;
        const cy = pos.y + half + dir * rowH * 0.5;
        const g = document.createElementNS(this.svgNS, 'g');
        g.setAttribute('class', `itree-pcreate itree-pcreate--${role} itree-noprint`);
        g.setAttribute('data-pcreate-for', slot.node.id);
        g.setAttribute('data-pcreate-role', role);
        g.setAttribute('role', 'button');
        g.setAttribute('tabindex', '0');
        const label = role === 'father' ? t('addFather') : t('addMother');
        g.setAttribute('aria-label', `${label} — ${slot.node.label}`);
        const rect = document.createElementNS(this.svgNS, 'rect');
        rect.setAttribute('x', String(cx - cardW / 2));
        rect.setAttribute('y', String(cy - 32));
        rect.setAttribute('width', String(cardW));
        rect.setAttribute('height', '64');
        rect.setAttribute('rx', '10');
        g.appendChild(rect);
        const text = document.createElementNS(this.svgNS, 'text');
        text.setAttribute('x', String(cx));
        text.setAttribute('y', String(cy + 4));
        text.setAttribute('text-anchor', 'middle');
        text.textContent = `+ ${label}`;
        g.appendChild(text);
        g.appendChild(this.makeTitle(label));
        this.svg.appendChild(g);
      });
    });
  }

  /**
   * Anillo de foco que VIAJA de una tarjeta a otra al cambiar la selección
   * (transición CSS sobre transform): la sensación de moverse por el árbol
   * con un solo click. Recreado en cada render (el innerHTML lo borra).
   */
  ensureFocusRing() {
    const g = document.createElementNS(this.svgNS, 'g');
    g.setAttribute('class', 'itree-focusring');
    const rect = document.createElementNS(this.svgNS, 'rect');
    rect.setAttribute('x', '-7');
    rect.setAttribute('y', '-7');
    rect.setAttribute('width', String(this.config.cardW + 14));
    rect.setAttribute('height', String(this.config.cardH + 14));
    rect.setAttribute('rx', '15');
    g.appendChild(rect);
    g.style.display = 'none';
    this.svg.appendChild(g);
    this.focusRing = g;
  }

  ringPointOf(xref) {
    const pos = xref && this.lastPositions ? this.lastPositions[xref] : null;
    if (!pos) {
      return null;
    }
    const half = this.config.nodeSize / 2;
    return {
      x: pos.x + half - this.config.cardW / 2,
      y: pos.y + half - this.config.cardH / 2,
    };
  }

  /**
   * Viaje EFÍMERO del anillo: aparece sobre la tarjeta anterior, se desliza
   * hasta la nueva y se desvanece — el marcador permanente sigue siendo el
   * glow de la tarjeta seleccionada (el anillo fijo tapaba otros elementos).
   */
  travelFocusRing(fromXref, toXref) {
    if (!this.focusRing) {
      return;
    }
    const from = this.ringPointOf(fromXref);
    const to = this.ringPointOf(toXref);
    if (!from || !to) {
      return;
    }
    const ring = this.focusRing;
    window.clearTimeout(this.ringFadeTimer);
    window.clearTimeout(this.ringHideTimer);
    ring.classList.add('itree-focusring--jump');
    ring.classList.remove('itree-focusring--fade');
    ring.style.display = '';
    ring.style.transform = `translate(${from.x}px, ${from.y}px)`;
    window.requestAnimationFrame(() => {
      ring.classList.remove('itree-focusring--jump');
      ring.style.transform = `translate(${to.x}px, ${to.y}px)`;
    });
    this.ringFadeTimer = window.setTimeout(() => {
      ring.classList.add('itree-focusring--fade');
    }, 520);
    this.ringHideTimer = window.setTimeout(() => {
      ring.style.display = 'none';
      ring.classList.remove('itree-focusring--fade');
    }, 820);
  }

  /**
   * Centrado ANIMADO en una persona: el lienzo se desliza hasta ella (una
   * transición temporal sobre el transform; el arrastre la cancela).
   */
  glideCenterOnNode(xref) {
    this.withGlide(() => this.centerOnNode(xref));
  }

  /**
   * Re-encuadre ANIMADO: el plano viaja suavemente (zoom incluido) hasta la
   * vista legible centrada en la persona — el botón «centrar» lo usa.
   */
  glideRefit(xref = null) {
    this.withGlide(() => this.refit(xref));
  }

  /**
   * Ejecuta un cambio de encuadre con la transición del glide (transform del
   * svg animado ~medio segundo; el arrastre la cancela). Con
   * prefers-reduced-motion el cambio es directo.
   */
  withGlide(fn) {
    const reduced = window.matchMedia
      && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    if (reduced) {
      fn();
      return;
    }
    this.svg.classList.add('itree-svg-glide');
    fn();
    window.clearTimeout(this.glideTimer);
    this.glideTimer = window.setTimeout(() => {
      this.svg.classList.remove('itree-svg-glide');
    }, 500);
  }

  /**
   * Poda de ascendencia colateral (paridad MyHeritage): se conservan el
   * principal, sus ancestros directos con cónyuges, y los hijos de esos
   * ancestros (hermanos y tíos) con sus parejas; cualquier otro nodo de
   * generación superior (suegros, ascendencia de políticos…) se oculta.
   * pill = tarjetas visibles con ascendencia oculta o sin cargar: llevan la
   * píldora que re-enraíza el árbol en ellas.
   *
   * @returns {{ hidden: Set, pill: Set }}
   */
  // eslint-disable-next-line class-methods-use-this
  computeCollateralAncestors(graph) {
    const parentsOf = new Map();
    const childrenOf = new Map();
    const partnersOf = new Map();
    const push = (m, k, v) => {
      if (!m.has(k)) {
        m.set(k, []);
      }
      m.get(k).push(v);
    };
    (graph.edges || []).forEach((e) => {
      if (e.kind === 'CHILD') {
        push(parentsOf, e.from, e.to);
        push(childrenOf, e.to, e.from);
      } else if (e.kind === 'PARENT') {
        push(parentsOf, e.to, e.from);
        push(childrenOf, e.from, e.to);
      }
    });
    (graph.families || []).forEach((f) => {
      (f.parents || []).forEach((a) => (f.parents || []).forEach((b) => {
        if (a !== b) {
          push(partnersOf, a, b);
        }
      }));
    });
    (graph.edges || []).forEach((e) => {
      if (e.kind === 'SIBLING' || e.kind === 'SPOUSE') {
        push(partnersOf, e.from, e.to);
        push(partnersOf, e.to, e.from);
      }
    });

    // Ancestros directos del principal.
    const ancestors = new Set();
    let frontier = [graph.root];
    while (frontier.length) {
      const next = [];
      frontier.forEach((id) => (parentsOf.get(id) || []).forEach((p) => {
        if (!ancestors.has(p)) {
          ancestors.add(p);
          next.push(p);
        }
      }));
      frontier = next;
    }

    const keep = new Set([graph.root]);
    ancestors.forEach((a) => {
      keep.add(a);
      (partnersOf.get(a) || []).forEach((p) => keep.add(p));
    });
    // Hijos de ancestros (hermanos/tíos) y sus parejas.
    [...keep].forEach((k) => (childrenOf.get(k) || []).forEach((c) => {
      keep.add(c);
      (partnersOf.get(c) || []).forEach((cp) => keep.add(cp));
    }));

    // Con el cambio de rama suave el root puede vivir en cualquier fila del
    // lienzo acumulado: «ascendencia» es todo lo que queda por encima de SU
    // generación, no de la 0.
    const rootNode = (graph.nodes || []).find((n) => n.id === graph.root);
    const rootGen = rootNode ? (rootNode.generation || 0) : 0;
    const hidden = new Set();
    (graph.nodes || []).forEach((n) => {
      if ((n.generation || 0) > rootGen && !keep.has(n.id)) {
        hidden.add(n.id);
      }
    });

    // Pasada de CONECTIVIDAD: al ocultar la ascendencia colateral, todo lo
    // que solo se conectaba a través de ella (cuñados, sobrinos políticos…)
    // quedaría colgando sin relaciones — se oculta también. Aparece al
    // re-enraizar con la píldora.
    const reach = new Set([graph.root]);
    frontier = [graph.root];
    while (frontier.length) {
      const next = [];
      frontier.forEach((id) => {
        [
          ...(parentsOf.get(id) || []),
          ...(childrenOf.get(id) || []),
          ...(partnersOf.get(id) || []),
        ].forEach((nb) => {
          if (!hidden.has(nb) && !reach.has(nb)) {
            reach.add(nb);
            next.push(nb);
          }
        });
      });
      frontier = next;
    }
    (graph.nodes || []).forEach((n) => {
      if (!reach.has(n.id)) {
        hidden.add(n.id);
      }
    });

    const pill = new Set();
    (graph.nodes || []).forEach((n) => {
      if (n.phantom || n.id === graph.root || hidden.has(n.id)) {
        return;
      }
      const loaded = parentsOf.get(n.id) || [];
      const allHidden = loaded.length > 0 && loaded.every((p) => hidden.has(p));
      const frontierMore = loaded.length === 0 && !!n.hasMore && !n.noParents;
      if (allHidden || frontierMore) {
        pill.add(n.id);
      }
    });

    return { hidden, pill };
  }

  /**
   * Stable order key for an unordered pair of xrefs.
   */
  // eslint-disable-next-line class-methods-use-this
  pairKey(a, b) {
    return a < b ? `${a}|${b}` : `${b}|${a}`;
  }

  /**
   * Card rectangles of every placed node, used to detect what a connector would
   * run over.
   */
  cardRects(nodePositions) {
    const { nodeSize, cardW, cardH } = this.config;
    const half = nodeSize / 2;
    return Object.keys(nodePositions).map((id) => {
      const cx = nodePositions[id].x + half;
      const cy = nodePositions[id].y + half;
      return {
        l: cx - cardW / 2, r: cx + cardW / 2, t: cy - cardH / 2, b: cy + cardH / 2,
      };
    });
  }

  /**
   * Attachment point on one edge of a card, staggered so no two connectors ever
   * meet the same card at the same spot. The level follows the direction the line
   * travels: on a SIDE anchor a line heading up takes a level above and one heading
   * down a level below; on a TOP/BOTTOM anchor a line heading right takes a level
   * to the right and one heading left a level to the left. A straight run (dir 0)
   * keeps the middle of the edge.
   *
   * @param {string} id     xref of the card being attached to
   * @param {string} side   'L' | 'R' | 'T' | 'B'
   * @param {number} dir    where the line goes: <0 up/left, >0 down/right, 0 straight
   * @param {number} x      un-staggered anchor X
   * @param {number} y      un-staggered anchor Y
   */
  anchorAt(id, side, dir, x, y) {
    const { cardW, cardH } = this.config;
    const STEP = 16;
    if (!this.anchorLanes) {
      this.anchorLanes = new Map();
    }
    const sign = Math.sign(dir) || 0;
    const key = `${id}|${side}|${sign}`;
    const used = this.anchorLanes.get(key) || 0;
    this.anchorLanes.set(key, used + 1);

    const onSide = side === 'L' || side === 'R';
    const limit = (onSide ? cardH / 2 : cardW / 2) - 14;
    let off = 0;
    if (sign === 0) {
      // Keep the middle for the first straight run, then alternate outwards.
      if (used > 0) {
        off = Math.ceil(used / 2) * STEP * (used % 2 === 1 ? 1 : -1);
      }
    } else {
      off = sign * (used + 1) * STEP;
    }
    off = Math.max(-limit, Math.min(limit, off));
    if (onSide) {
      return { x, y: y + off };
    }
    return { x: x + off, y };
  }

  /**
   * Couple connector between two cards. It always leaves and enters by the card
   * SIDES: a straight horizontal link when the partners are neighbours on the same
   * row; a rounded **bridge** lifted just over the row when other cards sit in
   * between (someone with several spouses whose columns aren't contiguous); an
   * orthogonal side→side path when the partners are on different rows (a person
   * paired with their own ancestor). Bridges get one lane each per row so two of
   * them never share a Y, and both ends are staggered by `anchorAt`.
   *
   * Returns { d, crossRow, blocked, junction }: `junction` is where the
   * filiation trunk should hang from so descent visibly leaves the couple
   * line — the middle of a straight bar, or the corner where a cross-row bar
   * reaches the lower partner's row. A cross-row bar rides `laneXs` (the
   * dummy columns the layout reserved for the parent→hub riser) when given,
   * so it descends through guaranteed-empty space instead of the midpoint.
   */
  spouseBarPathInfo(left, right, rects, laneXs, level = 0) {
    const { cardW, cardH } = this.config;
    const hw = cardW / 2;
    const hh = cardH / 2;
    const x1 = left.cx + hw;
    const x2 = right.cx - hw;
    const crossRow = left.cy !== right.cy;

    // Cross-row: the bar rides the reserved riser lane (midpoint as fallback)
    // and each end leaves its card by the side FACING that column — or by its
    // bottom/top edge when the column runs right under/over the card (a
    // couple re-oriented toward this union can end up almost aligned).
    if (crossRow) {
      const midX = laneXs && laneXs.length ? laneXs[laneXs.length - 1] : (x1 + x2) / 2;
      const aEnd = (p, dirV) => {
        if (midX > p.cx + hw + 4) {
          return { a: this.anchorAt(p.id, 'R', dirV, p.cx + hw, p.cy), side: true };
        }
        if (midX < p.cx - hw - 4) {
          return { a: this.anchorAt(p.id, 'L', dirV, p.cx - hw, p.cy), side: true };
        }
        const edgeY = dirV > 0 ? p.cy + hh : p.cy - hh;
        return { a: this.anchorAt(p.id, dirV > 0 ? 'B' : 'T', 0, midX, edgeY), side: false };
      };
      const up = left.cy <= right.cy ? left : right;
      const lo = up === left ? right : left;
      const upEnd = aEnd(up, 1);
      const loEnd = aEnd(lo, -1);
      const segs = [`M ${upEnd.a.x} ${upEnd.a.y}`];
      const hSegs = [];
      if (upEnd.side) {
        segs.push(`L ${midX} ${upEnd.a.y}`);
        hSegs.push(this.hSeg(upEnd.a.y, upEnd.a.x, midX));
      }
      segs.push(`L ${midX} ${loEnd.a.y}`);
      if (loEnd.side) {
        segs.push(`L ${loEnd.a.x} ${loEnd.a.y}`);
        hSegs.push(this.hSeg(loEnd.a.y, midX, loEnd.a.x));
      }
      return {
        d: segs.join(' '),
        crossRow: true,
        blocked: false,
        junction: { x: midX, y: loEnd.a.y },
        hSegs,
      };
    }

    // Misma fila: línea RECTA de lado a lado en su nivel de apilado — la
    // 1ª unión del pivote (nivel 0) por abajo y las siguientes en paralelo
    // por encima (orden cronológico de abajo arriba), pasando por detrás de
    // cualquier tarjeta intermedia. Sin quiebros: los giros quedan para las
    // líneas que cambian de generación (descendencia y uniones cross-row).
    const y = left.cy - (level || 0) * 9;
    const blockedAtY = (rects || []).some(
      (rc) => rc.t < y && rc.b > y && rc.r > x1 + 1 && rc.l < x2 - 1,
    );
    return {
      d: `M ${x1} ${y} L ${x2} ${y}`,
      crossRow: false,
      blocked: blockedAtY,
      junction: { x: (x1 + x2) / 2, y },
      hSegs: [this.hSeg(y, x1, x2)],
    };
  }

  /**
   * Nivel de apilado de la barra de una familia: 0 para la 1ª unión de su
   * progenitor compartido (la más cercana, por abajo), 1 para la 2ª (encima),
   * etc. Familias sin progenitor repetido van al nivel 0.
   */
  barLevelOf(famId, parentIds) {
    const ranks = this.famRank ? this.famRank.get(famId) : null;
    if (!ranks) {
      return 0;
    }
    let level = 0;
    (parentIds || []).forEach((pid) => {
      if ((this.parentUse.get(pid) || 0) > 1) {
        level = Math.max(level, ranks.get(pid) || 0);
      }
    });
    return level;
  }

  /**
   * Normalised horizontal segment ({ y, x1 ≤ x2 }) of a couple bar — the
   * pieces trunk routing checks descent columns against.
   */
  // eslint-disable-next-line class-methods-use-this
  hSeg(y, xa, xb) {
    return { y, x1: Math.min(xa, xb), x2: Math.max(xa, xb) };
  }

  /**
   * String-only convenience over spouseBarPathInfo (drawEdges needs just `d`).
   */
  spouseBarPath(left, right, rects, laneXs, level = 0) {
    return this.spouseBarPathInfo(left, right, rects, laneXs, level).d;
  }

  /**
   * Draw one junction per family, honouring the connector convention: the couple
   * link is a *spouse* segment that leaves and enters the partner cards by their
   * SIDES (horizontal for a same-row couple, an orthogonal side-to-side path when
   * the parents sit on different rows — a person paired with their own ancestor),
   * while filiation is a *lineage* trunk that drops from the couple down to a
   * shared sibling bus and rises into each child by its TOP edge. Buses that share
   * a gutter are staggered so several unions never stack on the same Y.
   */
  drawFamilies(families, nodePositions) {
    const { nodeSize, cardH } = this.config;
    const half = nodeSize / 2;
    const hh = cardH / 2;
    const rects = this.cardRects(nodePositions);

    // Give each family a distinct sibling-bus lane within its gutter. Group by hub
    // row, then spread lanes left→right around the hub Y.
    const LANE_GAP = 26;
    const laneY = new Map();
    const buckets = new Map();
    families.forEach((f) => {
      const hub = this.hubPositions ? this.hubPositions.get(f.id) : null;
      if (!hub) {
        return;
      }
      const key = Math.round(hub.cy);
      if (!buckets.has(key)) {
        buckets.set(key, []);
      }
      buckets.get(key).push(f.id);
    });
    buckets.forEach((ids, key) => {
      const ordered = ids.slice().sort(
        (a, b) => this.hubPositions.get(a).cx - this.hubPositions.get(b).cx,
      );
      const n = ordered.length;
      ordered.forEach((id, i) => laneY.set(id, key + (i - (n - 1) / 2) * LANE_GAP));
    });

    // Columns already carrying a vertical connector this render — the riser
    // lanes first. Descent trunks may CROSS other lines, but two families
    // must never ride the same column: a trunk whose natural spot clashes
    // (e.g. a couple bar's midpoint landing exactly on another union's
    // riser lane) slides sideways in 14px steps until its column is free.
    const claimedX = [];
    if (this.routeX) {
      this.routeX.forEach((bucket) => {
        Object.keys(bucket.parentPaths).forEach((k) => {
          bucket.parentPaths[k].forEach((x) => claimedX.push(x));
        });
      });
    }
    const claimColumn = (want) => {
      const clash = (x) => claimedX.some((c) => Math.abs(c - x) < 12);
      let x = want;
      for (let k = 1; clash(x) && k <= 8; k += 1) {
        x = want + (k % 2 === 1 ? 1 : -1) * Math.ceil(k / 2) * 14;
      }
      claimedX.push(x);
      return x;
    };

    // Pass 1 — geometry only: every family's couple bar and its horizontal
    // segments, so the trunk routing below can see every relation line
    // before choosing where to descend. spouseBarPathInfo also allocates
    // anchor staggers and bridge lanes, so it runs exactly once per family.
    const plans = [];
    const barSegs = [];
    families.forEach((family) => {
      const pc = family.parents
        .filter((id) => nodePositions[id])
        .map((id) => ({
          id, cx: nodePositions[id].x + half, cy: nodePositions[id].y + half,
        }))
        .sort((a, b) => a.cx - b.cx);
      const cc = family.children
        .filter((id) => nodePositions[id])
        .map((id) => ({
          id, cx: nodePositions[id].x + half, cy: nodePositions[id].y + half,
        }));
      if (pc.length === 0 || cc.length === 0) {
        return;
      }

      const left = pc[0];
      const right = pc[pc.length - 1];

      // Couple bar — attaches to the SIDES of the partner cards, bridging
      // over any card that sits between the partners. A cross-row bar rides
      // the dummy lane the layout reserved for the parent→hub riser:
      // guaranteed-empty columns, so it stops cutting across cards on
      // intermediate rows.
      const routes = this.routeX ? this.routeX.get(family.id) : null;
      const upperP = pc.reduce((a, b) => (b.cy < a.cy ? b : a));
      const barLanes = routes && routes.parentPaths ? routes.parentPaths[upperP.id] : null;
      let barInfo = null;
      if (pc.length >= 2) {
        const level = this.barLevelOf(family.id, family.parents);
        barInfo = this.spouseBarPathInfo(left, right, rects, barLanes, level);
        (barInfo.hSegs || []).forEach((s) => barSegs.push(s));
      }
      plans.push({
        family, pc, cc, left, right, barInfo,
      });
    });

    // Pass 2 — trunks and children.
    plans.forEach(({
      family, pc, cc, left, right, barInfo,
    }) => {
      // Lowest parent — the in-generation one for a cross-row union.
      const lower = pc.reduce((a, b) => (b.cy > a.cy ? b : a));

      const g = document.createElementNS(this.svgNS, 'g');
      g.setAttribute('class', 'itree-family');

      // Drawn before the trunk so the couple bar owns the un-staggered side
      // anchors.
      let barG = null;
      if (barInfo) {
        // Divorcio registrado: la línea de la unión pasa a trazo discontinuo.
        const div = family.marriage && family.marriage.status === 'DIV';
        barG = this.appendEdge(g, barInfo.d, `itree-edge--spouse${div ? ' itree-edge--divorced' : ''}`, {
          kind: 'SPOUSE', fam: family.id, from: left.id, to: right.id,
        });
      }

      // Sibling-bus height — needed as the descent span for the crossing
      // checks; the originY-based fallback for hubless families is applied
      // after the trunk origin is known.
      const hub = this.hubPositions ? this.hubPositions.get(family.id) : null;
      let ly = laneY.get(family.id);
      if (ly == null && hub) {
        ly = hub.cy;
      }
      // Where the filiation trunk starts: ALWAYS hanging off the couple line
      // itself — its middle for a clean same-row pair, the corner where a
      // cross-row bar reaches the lower row, or a bridge corner / top-span
      // T-drop when cards sit between the partners — so whose children these
      // are reads at a glance no matter how many unions a person
      // accumulates. Only true single parents (no partner card drawn) drop
      // from their own card.
      const meanChildX = cc.reduce((s, c) => s + c.cx, 0) / cc.length;
      // Regla MyHeritage: los hijos de la PRIMERA familia de una persona
      // cuelgan de la línea de pareja; los de la 2ª en adelante cuelgan
      // DIRECTAMENTE de la tarjeta del cónyuge, se lea de quién son.
      const ranks = this.famRank ? this.famRank.get(family.id) : null;
      const secondary = !!(ranks && pc.some((p) => (ranks.get(p.id) || 0) > 0));
      const spouse = pc.find((p) => (this.parentUse.get(p.id) || 0) === 1)
        || pc[pc.length - 1];
      let ux;
      let originY;
      if (barInfo && (secondary || barInfo.blocked)) {
        // Descendencia de familia secundaria (o con tarjetas entre medias):
        // tronco desde el cónyuge no compartido.
        const at = this.anchorAt(spouse.id, 'B', meanChildX - spouse.cx, spouse.cx, spouse.cy + hh);
        ux = claimColumn(at.x);
        originY = at.y;
      } else if (barInfo && !barInfo.blocked) {
        // A cross-row junction IS its own riser lane (already claimed): the
        // trunk continues that same column on purpose. Same-row bar mids get
        // deconflicted so they never ride another family's lane.
        ux = barInfo.crossRow ? barInfo.junction.x : claimColumn(barInfo.junction.x);
        originY = barInfo.junction.y;
      } else {
        const at = this.anchorAt(lower.id, 'B', meanChildX - lower.cx, lower.cx, lower.cy + hh);
        ux = claimColumn(at.x);
        originY = at.y;
      }

      // Filiation — trunk down to a staggered sibling bus, then up into each child's
      // TOP edge, itself staggered by the side the line arrives from.
      if (ly == null) {
        ly = originY + hh + 40;
      }
      cc.forEach((c) => {
        // A trunk that runs over the child's own card enters straight down
        // at its column, with no arrival stagger — the jog only makes sense
        // when the child genuinely sits off to one side.
        const under = Math.abs(ux - c.cx) <= this.config.cardW / 2 - 10;
        const at = under
          ? this.anchorAt(c.id, 'T', 0, ux, c.cy - hh)
          : this.anchorAt(c.id, 'T', ux - c.cx, c.cx, c.cy - hh);
        const busY = Math.min(Math.max(ly, originY + 12), at.y - 6);
        const r = Math.min(
          10,
          (Math.abs(at.x - ux) / 2) || 10,
          Math.max(1, (at.y - busY) / 2),
          Math.max(1, (busY - originY) / 2),
        );
        this.appendEdge(g, this.elbowPath(ux, originY, at.x, at.y, busY, r), 'itree-edge--lineage', {
          kind: 'CHILD', fam: family.id, child: c.id,
        });
      });

      // The trunk springs from the middle of the couple bar, so the elbows'
      // wide hit twins would otherwise sit on top of the bar's right at its
      // natural click target. Re-appending the bar keeps its hit on top.
      if (barG) {
        g.appendChild(barG);
      }

      // Insignia de matrimonio sobre la línea de pareja (año + estado), como
      // los rectangulitos clicables de MyHeritage.
      if (barG && barInfo && family.marriage && !barInfo.crossRow) {
        const span = [left.id, right.id];
        this.drawMarriageBadge(g, barInfo.junction, family.id, family.marriage, span);
      }

      this.svg.appendChild(g);
    });
  }

  /**
   * Píldora clicable en el punto medio de una línea de pareja con el año de
   * boda (y anillo si el aniversario cae esta semana). Divorcios en trazo
   * tachado. El tap se resuelve por la clase itree-marr en handleTap y abre
   * el mismo menú que la propia línea.
   */
  drawMarriageBadge(parent, at, famId, info, ids) {
    if (!at) {
      return;
    }
    const year = info.year ? String(info.year) : '';
    const label = info.soon ? `${year} 💍`.trim() : year;
    const g = document.createElementNS(this.svgNS, 'g');
    const cls = ['itree-marr'];
    if (info.status === 'DIV') {
      cls.push('itree-marr--div');
    }
    if (info.soon) {
      cls.push('itree-marr--soon');
    }
    g.setAttribute('class', cls.join(' '));
    g.setAttribute('data-marr-fam', famId);
    g.setAttribute('data-marr-from', ids[0] || '');
    g.setAttribute('data-marr-to', ids[1] || ids[0] || '');

    const h = 15;
    const w = label ? Math.max(30, label.length * 6.6 + 12) : 20;
    const bg = document.createElementNS(this.svgNS, 'rect');
    bg.setAttribute('class', 'itree-marr__bg');
    bg.setAttribute('x', String(at.x - w / 2));
    bg.setAttribute('y', String(at.y - h / 2));
    bg.setAttribute('width', String(w));
    bg.setAttribute('height', String(h));
    bg.setAttribute('rx', String(h / 2));
    g.appendChild(bg);

    if (label) {
      const txt = document.createElementNS(this.svgNS, 'text');
      txt.setAttribute('class', 'itree-marr__text');
      txt.setAttribute('x', String(at.x));
      txt.setAttribute('y', String(at.y + 3.4));
      txt.setAttribute('text-anchor', 'middle');
      txt.textContent = label;
      g.appendChild(txt);
    } else {
      // Sin año: dos anillos entrelazados diminutos.
      ['-3', '3'].forEach((dx) => {
        const ringC = document.createElementNS(this.svgNS, 'circle');
        ringC.setAttribute('class', 'itree-marr__ring');
        ringC.setAttribute('cx', String(at.x + Number(dx)));
        ringC.setAttribute('cy', String(at.y));
        ringC.setAttribute('r', '3.6');
        g.appendChild(ringC);
      });
    }

    if (info.status === 'DIV') {
      const slash = document.createElementNS(this.svgNS, 'line');
      slash.setAttribute('class', 'itree-marr__slash');
      slash.setAttribute('x1', String(at.x - w / 2 + 3));
      slash.setAttribute('y1', String(at.y + h / 2 - 2));
      slash.setAttribute('x2', String(at.x + w / 2 - 3));
      slash.setAttribute('y2', String(at.y - h / 2 + 2));
      g.appendChild(slash);
    }

    g.appendChild(this.makeTitle(info.status === 'DIV' ? t('divorced') : t('married')));
    parent.appendChild(g);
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

    // Los cónyuges FANTASMA no tienen arista SPOUSE (solo figuran en
    // families.parents): sin esto, colapsar una rama escondía a la persona
    // pero dejaba a su «Desconocido» descolgado y visible.
    (graph.families || []).forEach((f) => {
      (f.parents || []).forEach((a) => (f.parents || []).forEach((b) => {
        if (a !== b && spouses[a] !== undefined && spouses[b] !== undefined) {
          spouses[a].push(b);
        }
      }));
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
  /**
   * Layout CONGELADO (concatenación): las tarjetas ya dibujadas conservan su
   * posición histórica exacta y solo los nodos nuevos reciben sitio — en la
   * fila de su generación, en el hueco libre más cercano a su pariente ya
   * colocado (cónyuge/padre/hijo/hermano). Los huecos históricos de nodos
   * hoy ocultos quedan reservados: si vuelven, vuelven a su sitio. También
   * sintetiza el hub de las uniones nuevas (drawFamilies lo necesita para
   * barra y tronco); los de las uniones ya dibujadas se conservan.
   */
  concatLayout(visibleNodes, graph) {
    const { genSpacing, nodeSize } = this.config;
    const half = nodeSize / 2;
    const slotW = (this.config.colStep || this.config.cardW + 40);
    const pos = {};
    const pending = [];
    visibleNodes.forEach((n) => {
      const p = this.pinnedPositions[n.id];
      if (p) {
        pos[n.id] = p;
      } else {
        pending.push(n);
      }
    });

    // Fila (Y) de cada generación: la moda entre las tarjetas ya fijadas;
    // para generaciones vírgenes se extrapola desde la fila conocida más
    // cercana (ascendencia hacia arriba: y decrece al crecer la generación).
    const votes = new Map();
    visibleNodes.forEach((n) => {
      if (!pos[n.id]) {
        return;
      }
      if (!votes.has(n.generation)) {
        votes.set(n.generation, new Map());
      }
      const m = votes.get(n.generation);
      m.set(pos[n.id].y, (m.get(pos[n.id].y) || 0) + 1);
    });
    const rowY = new Map();
    votes.forEach((m, gen) => {
      let best = 0;
      let bestCount = -1;
      m.forEach((count, y) => {
        if (count > bestCount) {
          bestCount = count;
          best = y;
        }
      });
      rowY.set(gen, best);
    });
    const yFor = (gen) => {
      if (rowY.has(gen)) {
        return rowY.get(gen);
      }
      let refGen = null;
      rowY.forEach((y, g) => {
        if (refGen === null || Math.abs(g - gen) < Math.abs(refGen - gen)) {
          refGen = g;
        }
      });
      const y = refGen === null ? 0 : rowY.get(refGen) - (gen - refGen) * genSpacing;
      rowY.set(gen, y);
      return y;
    };

    // Ocupación horizontal por fila: cuentan TODAS las posiciones históricas
    // (las de nodos hoy ocultos incluidas — su hueco queda reservado).
    const occ = new Map();
    const claim = (y, x) => {
      const key = Math.round(y);
      if (!occ.has(key)) {
        occ.set(key, []);
      }
      occ.get(key).push(x);
    };
    const isFree = (y, x) => {
      const row = occ.get(Math.round(y));
      return !row || row.every((ox) => Math.abs(ox - x) >= slotW - 1);
    };
    Object.keys(this.pinnedPositions).forEach((id) => {
      const p = this.pinnedPositions[id];
      claim(p.y, p.x);
    });
    const findSlot = (y, targetX) => {
      if (isFree(y, targetX)) {
        return targetX;
      }
      for (let i = 1; i < 400; i += 1) {
        const right = targetX + i * slotW;
        if (isFree(y, right)) {
          return right;
        }
        const left = targetX - i * slotW;
        if (isFree(y, left)) {
          return left;
        }
      }
      return targetX + 400 * slotW;
    };

    // Anclas: cada nuevo se coloca junto a un pariente directo ya puesto.
    const anchorsOf = new Map();
    const link = (a, b) => {
      if (!a || !b) {
        return;
      }
      if (!anchorsOf.has(a)) {
        anchorsOf.set(a, []);
      }
      if (!anchorsOf.has(b)) {
        anchorsOf.set(b, []);
      }
      anchorsOf.get(a).push(b);
      anchorsOf.get(b).push(a);
    };
    (graph.families || []).forEach((f) => {
      if (f.parents.length === 2) {
        link(f.parents[0], f.parents[1]);
      }
      f.parents.forEach((p) => f.children.forEach((c) => link(p, c)));
    });
    (graph.edges || []).forEach((e) => link(e.from, e.to));

    // Colocación por oleadas: primero quien ya tiene un ancla posicionada,
    // para que cada familia nueva crezca pegada a su punto de contacto.
    const queue = pending.slice();
    let guard = (queue.length + 1) * (queue.length + 1);
    while (queue.length && guard > 0) {
      guard -= 1;
      const n = queue.shift();
      const anchors = (anchorsOf.get(n.id) || []).filter((id) => pos[id]);
      const someoneReady = queue.some(
        (q) => (anchorsOf.get(q.id) || []).some((id) => pos[id]),
      );
      if (!anchors.length && someoneReady) {
        // Aún hay candidatos mejor conectados: este espera su turno.
        queue.push(n);
      } else {
        const y = yFor(n.generation);
        let targetX;
        if (anchors.length) {
          targetX = anchors.reduce((a, id) => a + pos[id].x, 0) / anchors.length;
        } else {
          const row = occ.get(Math.round(y)) || [];
          targetX = row.length ? Math.max(...row) + slotW : 0;
        }
        const x = findSlot(y, targetX);
        pos[n.id] = { x, y };
        claim(y, x);
      }
    }

    // Hubs de las uniones nuevas (media fila bajo el padre más bajo, centrado
    // entre los padres); los ya publicados por el layout completo se conservan.
    if (!this.hubPositions) {
      this.hubPositions = new Map();
    }
    (graph.families || []).forEach((f) => {
      if (this.hubPositions.has(f.id) || !f.children.length) {
        return;
      }
      const ps = f.parents.filter((p) => pos[p]);
      if (!ps.length) {
        return;
      }
      const cx = ps.reduce((a, p) => a + pos[p].x + half, 0) / ps.length;
      const cy = Math.max(...ps.map((p) => pos[p].y + half)) + genSpacing / 2;
      this.hubPositions.set(f.id, { cx, cy });
    });

    return pos;
  }

  calculatePositions(nodesByGen, families = [], allFamilies = null) {
    const { colStep, genSpacing, nodeSize } = this.config;

    const visibleIds = new Set();
    const genOf = {};
    Object.keys(nodesByGen).forEach((gen) => {
      nodesByGen[gen].forEach((n) => {
        visibleIds.add(n.id);
        genOf[n.id] = parseInt(gen, 10);
      });
    });

    const ctx = {
      cx: {}, U: colStep, genOf, visibleIds,
    };

    // Layered (Sugiyama-style) layout over a GENERAL genealogical DAG. We build a
    // graph of individuals + one union hub per family + dummy nodes for edges
    // spanning several rows, order each layer to minimise crossings, then solve
    // X by iterative neighbour-median averaging. Unlike the old tree packer this
    // makes no assumption that ancestry is a tree: it handles multiple spouses,
    // multiple parent-families (adoption) and cyclic/cross-generation unions (a
    // person paired with their own ancestor) — every case degrades to "keep
    // related nodes close, minimise crossings".
    const couples = allFamilies || families;
    const graph = this.buildLayoutGraph(nodesByGen, couples, ctx);
    this.orderLayers(graph);
    this.groupFamilyBlocks(graph, couples);
    this.assignX(graph, ctx);

    // Publish union-hub centres so drawFamilies can draw each junction from the
    // real union point — correct even when the two parents sit on different rows.
    const half = nodeSize / 2;
    this.hubPositions = new Map();
    graph.nodes.forEach((nd) => {
      if (nd.kind === 'hub' && nd.famId != null) {
        this.hubPositions.set(nd.famId, { cx: nd.x, cy: nd.rank * genSpacing + half });
      }
    });

    // Publish the dummy-column waypoints of every long edge so drawFamilies can
    // route a multi-row riser through its reserved lanes instead of cutting
    // straight across intervening rows. Keyed by family → per parent/child id.
    this.routeX = new Map();
    (graph.chains || []).forEach((ch) => {
      if (ch.fam == null) {
        return;
      }
      if (!this.routeX.has(ch.fam)) {
        this.routeX.set(ch.fam, { parentPaths: {}, childPaths: {} });
      }
      const bucket = this.routeX.get(ch.fam);
      const xs = ch.dummies.map((id) => graph.byId.get(id).x);
      (ch.role === 'parent' ? bucket.parentPaths : bucket.childPaths)[ch.end] = xs;
    });

    // Emit the {x, y, node} contract for individuals (hubs/dummies are internal).
    return this.finalizePositions(ctx, nodesByGen);
  }

  /**
   * Build the layered layout graph: individual nodes (rank = -generation), one
   * union HUB per family placed on a half-row just below its lowest parent, and
   * DUMMY nodes splitting any edge that spans more than one adjacent layer. Each
   * node carries `up`/`down` neighbour ids (all edges point downward) plus an
   * `order`/`x` slot filled by the ordering and X-assignment passes. A child may
   * belong to several families (adoption) — it simply gains several hub→child
   * edges. Returns `{ nodes, byId, ranks, layers }` where `layers[i]` is the
   * ordered id list at `ranks[i]`.
   */
  // eslint-disable-next-line class-methods-use-this
  buildLayoutGraph(nodesByGen, families, ctx) {
    const { visibleIds } = ctx;
    const nodes = [];
    const byId = new Map();
    const add = (nd) => {
      nodes.push(nd);
      byId.set(nd.id, nd);
      return nd;
    };

    // Individuals: rank = -generation (ancestors up, descendants down).
    Object.keys(nodesByGen).forEach((gen) => {
      const rank = -parseInt(gen, 10);
      nodesByGen[gen].forEach((n) => add({
        id: n.id, kind: 'ind', rank, up: [], down: [], x: 0, order: 0, prio: 1, famId: null,
      }));
    });

    // Promote parents strictly above their children by longest-path relaxation
    // over the filiation DAG (seeded by -generation). Someone who is a parent of a
    // person in their own row — e.g. paired with their own ancestor, so both are
    // the root's spouse at gen 0 — is lifted a row, so every parent→child link
    // reads top→down instead of sideways. Filiation is acyclic (nobody descends
    // from themselves), so relaxing "parent must sit ≥1 row above each child"
    // converges; we only ever move parents up, never push children down.
    const filEdges = [];
    families.forEach((f) => {
      const ps = f.parents.filter((p) => visibleIds.has(p) && byId.has(p));
      const cs = f.children.filter((c) => visibleIds.has(c) && byId.has(c));
      ps.forEach((p) => cs.forEach((c) => filEdges.push([p, c])));
    });
    let moved = true;
    let guard = 0;
    while (moved && guard <= nodes.length) {
      moved = false;
      guard += 1;
      for (let e = 0; e < filEdges.length; e += 1) {
        const pn = byId.get(filEdges[e][0]);
        const cn = byId.get(filEdges[e][1]);
        if (pn.rank >= cn.rank) {
          pn.rank = cn.rank - 1;
          moved = true;
        }
      }
    }
    ctx.rankOf = {};
    nodes.forEach((nd) => {
      if (nd.kind === 'ind') {
        ctx.rankOf[nd.id] = nd.rank;
      }
    });

    // One union hub per family, on a half-row just below its lowest parent. A
    // childless couple gets one too: with no shared child to converge on, the
    // hub is the only tie that keeps the pair together through the ordering
    // and X-assignment passes (SPOUSE edges never enter the layout graph).
    const rawEdges = [];
    families.forEach((f) => {
      const parents = f.parents.filter((p) => visibleIds.has(p) && byId.has(p));
      const kids = f.children.filter((c) => visibleIds.has(c) && byId.has(c));
      if (parents.length === 0 || (kids.length === 0 && parents.length < 2)) {
        return;
      }
      const hubRank = Math.max(...parents.map((p) => byId.get(p).rank)) + 0.5;
      const hubId = `__hub_${f.id}`;
      add({
        id: hubId, kind: 'hub', rank: hubRank, up: [], down: [], x: 0, order: 0, prio: 3, famId: f.id,
      });
      parents.forEach((p) => rawEdges.push({
        a: p, b: hubId, fam: f.id, role: 'parent', end: p,
      }));
      kids.forEach((c) => rawEdges.push({
        a: hubId, b: c, fam: f.id, role: 'child', end: c,
      }));
    });

    // Discrete layers = the sorted set of ranks actually used.
    const ranks = [...new Set(nodes.map((nd) => nd.rank))].sort((a, b) => a - b);
    const rankIndex = new Map(ranks.map((r, i) => [r, i]));

    // Chain every edge across adjacent layers, inserting dummies for long spans.
    const link = (aId, bId) => {
      byId.get(aId).down.push(bId);
      byId.get(bId).up.push(aId);
    };
    let dseq = 0;
    const chains = [];
    rawEdges.forEach(({
      a: aId, b: bId, fam, role, end,
    }) => {
      const upId = byId.get(aId).rank <= byId.get(bId).rank ? aId : bId;
      const lowId = upId === aId ? bId : aId;
      const iTop = rankIndex.get(byId.get(upId).rank);
      const iBot = rankIndex.get(byId.get(lowId).rank);
      const dummies = [];
      if (iBot - iTop <= 1) {
        link(upId, lowId);
      } else {
        let prev = upId;
        for (let i = iTop + 1; i < iBot; i += 1) {
          const dId = `__d${dseq}`;
          dseq += 1;
          add({
            id: dId, kind: 'dummy', rank: ranks[i], up: [], down: [], x: 0, order: 0, prio: 2, famId: null,
          });
          link(prev, dId);
          prev = dId;
          dummies.push(dId);
        }
        link(prev, lowId);
      }
      // Dummy ids ordered top→bottom; store nearest-the-endpoint-first so the
      // renderer can walk from the parent/child toward the hub.
      const ordered = end === upId ? dummies : [...dummies].reverse();
      chains.push({
        fam, role, end, dummies: ordered,
      });
    });

    // Bucket ids into ordered layer arrays (seed order = insertion order).
    const layers = ranks.map(() => []);
    nodes.forEach((nd) => layers[rankIndex.get(nd.rank)].push(nd.id));

    return {
      nodes, byId, ranks, layers, chains,
    };
  }

  /**
   * Median of a numeric array (average of the two middle values for an even
   * count). Returns null for an empty array so callers can fall back to the
   * node's current position. Used by both the ordering and X-assignment passes.
   */
  // eslint-disable-next-line class-methods-use-this
  medianOf(values) {
    if (values.length === 0) {
      return null;
    }
    const s = [...values].sort((a, b) => a - b);
    const m = Math.floor(s.length / 2);
    return s.length % 2 === 1 ? s[m] : (s[m - 1] + s[m]) / 2;
  }

  /**
   * Order nodes within every layer to minimise edge crossings (Sugiyama median
   * heuristic). Repeated down/up sweeps sort each layer by the median order of
   * each node's neighbours in the already-processed adjacent layer; dummy nodes
   * flow in the stream so long edges stay straight. Mutates `graph.layers` and
   * each node's `order`.
   */
  orderLayers(graph) {
    const { layers, byId } = graph;
    layers.forEach((layer) => layer.forEach((id, i) => { byId.get(id).order = i; }));

    const SWEEPS = 6;
    for (let s = 0; s < SWEEPS; s += 1) {
      const downward = s % 2 === 0;
      for (let k = 0; k < layers.length; k += 1) {
        const li = downward ? k : layers.length - 1 - k;
        const layer = layers[li];
        const key = new Map();
        layer.forEach((id) => {
          const nd = byId.get(id);
          const neigh = downward ? nd.up : nd.down;
          const m = this.medianOf(neigh.map((nid) => byId.get(nid).order));
          key.set(id, m == null ? nd.order : m);
        });
        const decorated = layer.map((id, i) => [id, i]);
        decorated.sort((p, q) => (key.get(p[0]) - key.get(q[0])) || (p[1] - q[1]));
        layers[li] = decorated.map((p) => p[0]);
        layers[li].forEach((id, i) => { byId.get(id).order = i; });
      }
    }
  }

  /**
   * Regroup every layer into contiguous FAMILY BLOCKS after the crossing pass:
   * spouses of the same union become one rigid run (multi-marriage chains keep
   * the shared partner in the middle, flanked by their consorts) and blocks
   * whose "child" member descends from the same family cluster side by side —
   * so siblings and in-law spouses never interleave. Runs between orderLayers
   * and assignX; every later pass preserves in-layer order, so this is final.
   */
  groupFamilyBlocks(graph, families) {
    const { layers, byId } = graph;

    // child xref → famId of its (first) parent family present in the layout.
    const parentFamOf = new Map();
    families.forEach((f) => {
      if (!f.parents.some((p) => byId.has(p))) {
        return;
      }
      f.children.forEach((c) => {
        if (!parentFamOf.has(c)) {
          parentFamOf.set(c, f.id);
        }
      });
    });

    // Cross-row unions: glue the riser's dummy (the reserved column the
    // promoted partner descends through) to the on-layer partner, so the
    // riser lands right beside them and the couple bar arrives at their side
    // without crossing anyone in between.
    const glue = new Map();
    (graph.chains || []).forEach((ch) => {
      if (ch.role !== 'parent' || ch.fam == null || ch.dummies.length === 0) {
        return;
      }
      const fam = families.find((f) => f.id === ch.fam);
      if (!fam) {
        return;
      }
      const partner = fam.parents.find((p) => p !== ch.end && byId.has(p));
      if (!partner) {
        return;
      }
      const pRank = byId.get(partner).rank;
      ch.dummies.forEach((dId) => {
        if (byId.get(dId).rank === pRank) {
          glue.set(dId, partner);
        }
      });
    });

    // Orden de pareja: el miembro «de sangre» (con padres visibles, o el
    // root) va a la IZQUIERDA y sus cónyuges a su derecha en orden
    // cronológico (el orden de familias que entrega el backend).
    const famSeq = new Map();
    const famsOf = new Map();
    families.forEach((f, i) => {
      famSeq.set(f.id, i);
      f.parents.forEach((pid) => {
        if (!famsOf.has(pid)) {
          famsOf.set(pid, []);
        }
        famsOf.get(pid).push(f.id);
      });
    });
    const bloodSet = new Set(parentFamOf.keys());
    if (this.lastRoot) {
      bloodSet.add(this.lastRoot);
    }
    const coupleMeta = {
      byId, bloodSet, famSeq, famsOf,
    };

    // Normalized 0..1 position of every node within its own layer, snapshot
    // before any regrouping: lets orientation compare neighbours that live on
    // layers of different sizes (raw orders are incomparable across layers).
    const posOf = new Map();
    layers.forEach((ly) => ly.forEach((id, i) => {
      posOf.set(id, ly.length > 1 ? i / (ly.length - 1) : 0.5);
    }));

    layers.forEach((layer, li) => {
      if (layer.length < 2) {
        return;
      }
      const orderOf = new Map(layer.map((id, i) => [id, i]));
      const inLayer = new Set(layer);

      // Spouse links restricted to co-parents sitting on this same layer (a
      // cross-row union — partner promoted to another rank — stays unlinked,
      // but its riser dummy joins the block through the glue below).
      const links = new Map();
      const link2 = (a, b) => {
        if (!links.has(a)) {
          links.set(a, new Set());
        }
        if (!links.has(b)) {
          links.set(b, new Set());
        }
        links.get(a).add(b);
        links.get(b).add(a);
      };
      families.forEach((f) => {
        const here = f.parents.filter((p) => inLayer.has(p));
        for (let i = 0; i < here.length; i += 1) {
          for (let j = i + 1; j < here.length; j += 1) {
            link2(here[i], here[j]);
          }
        }
      });
      glue.forEach((partner, dId) => {
        if (inLayer.has(dId) && inLayer.has(partner)) {
          link2(dId, partner);
        }
      });

      // Mean normalized position of a node's layout neighbours (hubs
      // above/below): which side its outside attachments pull it toward.
      // Lets a couple flip so e.g. a partner who is also in a cross-row
      // union sits on the side that union hangs on, shortening its riser.
      const orientOf = (id) => {
        const nd = byId.get(id);
        const neigh = [...nd.up, ...nd.down];
        if (!neigh.length) {
          return null;
        }
        return neigh.reduce((s, n) => s + posOf.get(n), 0) / neigh.length;
      };
      const pullOf = (nid) => {
        const o = orientOf(nid);
        return o != null ? o : posOf.get(nid);
      };

      // Connected components over the spouse links become blocks; everything
      // else (dummies, hubs, singles) rides along as a one-member block.
      const seen = new Set();
      const blocks = [];
      layer.forEach((id) => {
        if (seen.has(id)) {
          return;
        }
        seen.add(id);
        if (!links.has(id)) {
          blocks.push([id]);
          return;
        }
        const comp = [id];
        const stack = [id];
        while (stack.length) {
          const cur = stack.pop();
          links.get(cur).forEach((nb) => {
            if (!seen.has(nb)) {
              seen.add(nb);
              comp.push(nb);
              stack.push(nb);
            }
          });
        }
        blocks.push(this.chainBlock(comp, links, orderOf, pullOf, coupleMeta));
      });

      // Sort keys: blocks descending from the same family share the mean of
      // their barycenters (keeps siblings together), ties fall back to each
      // block's own barycenter (stays close to the crossing-minimised order).
      const baryOf = blocks.map(
        (blk) => blk.reduce((s, id) => s + orderOf.get(id), 0) / blk.length,
      );
      const famOf = blocks.map((blk) => {
        const child = blk.find(
          (id) => parentFamOf.has(id) && byId.get(id).kind === 'ind',
        );
        return child ? parentFamOf.get(child) : null;
      });
      const groupSum = new Map();
      const groupN = new Map();
      blocks.forEach((blk, bi) => {
        const f = famOf[bi];
        if (f == null) {
          return;
        }
        groupSum.set(f, (groupSum.get(f) || 0) + baryOf[bi]);
        groupN.set(f, (groupN.get(f) || 0) + 1);
      });
      const keyOf = (bi) => (
        famOf[bi] != null ? groupSum.get(famOf[bi]) / groupN.get(famOf[bi]) : baryOf[bi]
      );

      const idx = blocks.map((blk, bi) => bi);
      idx.sort((p, q) => (keyOf(p) - keyOf(q)) || (baryOf[p] - baryOf[q]) || (p - q));
      layers[li] = idx.reduce((acc, bi) => acc.concat(blocks[bi]), []);
      layers[li].forEach((id, i) => {
        byId.get(id).order = i;
      });
    });
  }

  /**
   * Lay one spouse component out as a chain: walk partner-to-partner from an
   * end (someone with a single partner on the row), so a person married more
   * than once ends up in the middle with their consorts on either side — the
   * flanked convention the junction drawing already assumes.
   */
  // eslint-disable-next-line class-methods-use-this
  chainBlock(comp, links, orderOf, keyOf, meta = null) {
    // Regla «sangre a la izquierda»: si el bloque tiene un único miembro
    // de sangre (o un pivote claro con varias parejas), él abre el bloque y
    // sus cónyuges se ordenan a su derecha cronológicamente. Las dummies
    // (risers) se recolocan junto a su pareja enlazada.
    if (meta) {
      const inds = comp.filter((id) => {
        const nd = meta.byId.get(id);
        return nd && nd.kind === 'ind';
      });
      if (inds.length >= 2) {
        let pivot = null;
        const bloods = inds.filter((id) => meta.bloodSet.has(id));
        if (bloods.length === 1) {
          [pivot] = bloods;
        } else if (inds.length > 2) {
          const degOf = (id) => [...(links.get(id) || [])]
            .filter((x) => inds.indexOf(x) !== -1).length;
          const byDeg = [...inds].sort((a, b) => degOf(b) - degOf(a));
          if (degOf(byDeg[0]) > degOf(byDeg[1])) {
            [pivot] = byDeg;
          }
        }
        if (pivot) {
          const famKey = (sp) => {
            const mine = meta.famsOf.get(pivot) || [];
            const theirs = meta.famsOf.get(sp) || [];
            const shared = mine.filter((fid) => theirs.indexOf(fid) !== -1);
            return shared.length ? meta.famSeq.get(shared[0]) : 9999;
          };
          const spouses = inds.filter((id) => id !== pivot)
            .sort((a, b) => famKey(a) - famKey(b));
          const out = [pivot, ...spouses];
          comp.forEach((id) => {
            if (out.indexOf(id) !== -1) {
              return;
            }
            const partner = [...(links.get(id) || [])].find((x) => out.indexOf(x) !== -1);
            const at = partner ? out.indexOf(partner) + 1 : out.length;
            out.splice(at, 0, id);
          });
          return out;
        }
      }
    }
    if (comp.length === 2) {
      // Orient the pair toward its outside attachments: the partner whose
      // neighbours (their hubs) sit further right goes on the right.
      const [p, q] = comp;
      const kp = keyOf ? keyOf(p) : null;
      const kq = keyOf ? keyOf(q) : null;
      if (kp != null && kq != null && kp !== kq) {
        return kp < kq ? [p, q] : [q, p];
      }
      return [...comp].sort((a, b) => orderOf.get(a) - orderOf.get(b));
    }
    if (comp.length < 2) {
      return [...comp];
    }
    const compSet = new Set(comp);
    const degOf = (id) => [...links.get(id)].filter((s) => compSet.has(s)).length;

    // Star (one shared pivot with several attachments — multi-marriage, or a
    // couple plus riser dummies): flank the pivot, each spoke on the side its
    // own attachments pull toward, so bars and risers stay short and clear.
    // Riser dummies are pinned right against the pivot: their lane MUST land
    // beside the partner or the cross-row bar would cross the outer spokes.
    const maxDeg = Math.max(...comp.map(degOf));
    if (maxDeg === comp.length - 1 && comp.length > 2) {
      const pivot = comp.find((id) => degOf(id) === comp.length - 1);
      const key = keyOf || ((id) => orderOf.get(id));
      const pk = key(pivot);
      const spokes = comp.filter((id) => id !== pivot);
      const isDummy = (id) => id.indexOf('__d') === 0;
      const byKey = (a, b) => key(a) - key(b);
      const leftS = spokes.filter((id) => !isDummy(id) && key(id) <= pk).sort(byKey);
      const rightS = spokes.filter((id) => !isDummy(id) && key(id) > pk).sort(byKey);
      const leftD = spokes.filter((id) => isDummy(id) && key(id) <= pk).sort(byKey);
      const rightD = spokes.filter((id) => isDummy(id) && key(id) > pk).sort(byKey);
      return [...leftS, ...leftD, pivot, ...rightD, ...rightS];
    }

    const ends = comp.filter((id) => degOf(id) <= 1);
    const start = (ends.length ? ends : comp)
      .slice()
      .sort((a, b) => orderOf.get(a) - orderOf.get(b))[0];

    const out = [];
    const used = new Set();
    let cur = start;
    while (cur != null) {
      out.push(cur);
      used.add(cur);
      const next = [...links.get(cur)]
        .filter((s) => compSet.has(s) && !used.has(s))
        .sort((a, b) => orderOf.get(a) - orderOf.get(b));
      cur = next.length ? next[0] : null;
    }
    // Star-shaped unions (3+ partners on one row) can leave stragglers.
    comp.forEach((id) => {
      if (!used.has(id)) {
        out.push(id);
      }
    });
    return out;
  }

  /**
   * Assign an X centre to every node given the crossing-minimised order. We seed
   * each layer at `order * U`, then run alternating up/down sweeps of iterative
   * neighbour-median averaging: on each sweep a node is pulled toward the median
   * X of its neighbours in the reference layer, clamped by its left/right
   * neighbours so the row order and minimum gap `U` are never violated. This
   * converges to parents centred over children, couples straddling their hub and
   * long (dummy) edges kept straight. A final compaction guarantees the gap.
   * Individual centres are written into `ctx.cx` for finalizePositions; hub and
   * dummy X live on the graph nodes for the renderer.
   */
  assignX(graph, ctx) {
    const { layers, byId } = graph;
    const { U } = ctx;

    layers.forEach((layer) => layer.forEach((id, i) => { byId.get(id).x = i * U; }));

    const ITER = 8;
    for (let it = 0; it < ITER; it += 1) {
      const useUp = it % 2 === 0;
      for (let k = 0; k < layers.length; k += 1) {
        const li = useUp ? k : layers.length - 1 - k;
        const order = layers[li];
        // Left→right: pull toward the neighbour median without crossing the left.
        for (let i = 0; i < order.length; i += 1) {
          const nd = byId.get(order[i]);
          const neigh = useUp ? nd.up : nd.down;
          const want = this.medianOf(neigh.map((nid) => byId.get(nid).x));
          const minX = i === 0 ? -Infinity : byId.get(order[i - 1]).x + U;
          nd.x = Math.max(minX, want == null ? nd.x : want);
        }
        // Right→left: same, bounded by the right node, keeping the row ordered.
        for (let i = order.length - 1; i >= 0; i -= 1) {
          const nd = byId.get(order[i]);
          const neigh = useUp ? nd.up : nd.down;
          const want = this.medianOf(neigh.map((nid) => byId.get(nid).x));
          const maxX = i === order.length - 1 ? Infinity : byId.get(order[i + 1]).x - U;
          const minX = i === 0 ? -Infinity : byId.get(order[i - 1]).x + U;
          nd.x = Math.max(minX, Math.min(maxX, want == null ? nd.x : want));
        }
      }
    }

    // Snap every node onto an integer column of the shared grid: one node per
    // (row, col) cell, columns strictly increasing within a row. This turns the
    // continuous solve into a clean lattice so risers are exact vertical lanes
    // and no two cards share a column in the same row.
    layers.forEach((layer) => {
      let prevCol = -Infinity;
      layer.forEach((id) => {
        const nd = byId.get(id);
        let col = Math.round(nd.x / U);
        if (col <= prevCol) {
          col = prevCol + 1;
        }
        prevCol = col;
        nd.col = col;
        nd.x = col * U;
      });
    });

    this.compactLayers(graph, U);

    layers.forEach((layer) => layer.forEach((id) => {
      const nd = byId.get(id);
      if (nd.kind === 'ind') {
        ctx.cx[nd.id] = nd.x;
      }
    }));
  }

  /**
   * Final safety pass: sweep each layer left→right and push any node that sits
   * closer than `U` to its left neighbour, so no two cards ever overlap while the
   * solved order is preserved.
   */
  // eslint-disable-next-line class-methods-use-this
  compactLayers(graph, U) {
    const { layers, byId } = graph;
    layers.forEach((layer) => {
      for (let i = 1; i < layer.length; i += 1) {
        const a = byId.get(layer[i - 1]);
        const b = byId.get(layer[i]);
        if (b.x < a.x + U) {
          b.x = a.x + U;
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
    const rankOf = ctx.rankOf || {};

    // Group visible nodes by their filiation RANK (promoted), not the raw backend
    // generation: a parent lifted above a same-generation partner now sits on its
    // own row. y is derived from that rank so the promotion is what the eye sees.
    const byRow = new Map();
    Object.keys(nodesByGen).forEach((gen) => {
      nodesByGen[gen].forEach((n) => {
        const r = rankOf[n.id] != null ? rankOf[n.id] : -parseInt(gen, 10);
        if (!byRow.has(r)) {
          byRow.set(r, []);
        }
        byRow.get(r).push(n);
      });
    });

    byRow.forEach((rowNodes, r) => {
      const y = r * genSpacing;
      const placed = rowNodes.filter((n) => ctx.cx[n.id] != null);
      const unplaced = rowNodes.filter((n) => ctx.cx[n.id] == null);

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
    const { nodeSize, cardH } = this.config;
    const half = nodeSize / 2;
    const pairs = couplePairs || new Set();
    const rects = this.cardRects(nodePositions);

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

      const a = { id: edge.from, cx: fromPos.x + half, cy: fromPos.y + half };
      const b = { id: edge.to, cx: toPos.x + half, cy: toPos.y + half };
      const data = {
        kind: edge.kind, fam: edge.famId, from: edge.from, to: edge.to,
      };

      if (edge.kind === 'SPOUSE' || edge.kind === 'SIBLING') {
        // Same convention as a family couple bar: leave and enter by the card
        // SIDES, bridging over any card that sits in between. A cross-row
        // childless union rides its reserved hub-riser lane too.
        const left = a.cx <= b.cx ? a : b;
        const right = a.cx <= b.cx ? b : a;
        let lanes = null;
        if (edge.kind === 'SPOUSE' && edge.famId && this.routeX) {
          const routes = this.routeX.get(edge.famId);
          const upperId = a.cy <= b.cy ? a.id : b.id;
          lanes = routes && routes.parentPaths ? routes.parentPaths[upperId] : null;
        }
        let cls = edge.kind === 'SPOUSE' ? 'itree-edge--spouse' : 'itree-edge--sibling';
        const edgeFam = edge.kind === 'SPOUSE' && edge.famId && this.familyById
          ? this.familyById.get(edge.famId)
          : null;
        if (edgeFam && edgeFam.marriage && edgeFam.marriage.status === 'DIV') {
          cls += ' itree-edge--divorced';
        }
        const lvl = edge.kind === 'SPOUSE' && edge.famId
          ? this.barLevelOf(edge.famId, [left.id, right.id])
          : 0;
        const info = this.spouseBarPathInfo(left, right, rects, lanes, lvl);
        this.appendEdge(this.svg, info.d, cls, data);
        // Las uniones sin hijos también lucen su insignia de matrimonio.
        if (edge.kind === 'SPOUSE' && edge.famId && this.familyById) {
          const fam = this.familyById.get(edge.famId);
          if (fam && fam.marriage && !info.crossRow) {
            const span = [left.id, right.id];
            this.drawMarriageBadge(this.svg, info.junction, edge.famId, fam.marriage, span);
          }
        }
        return;
      }

      // Parent/child: orthogonal connector with softly rounded corners, from the
      // upper card's BOTTOM to the lower card's TOP, both anchors staggered by the
      // side the line runs off to.
      const upper = a.cy <= b.cy ? a : b;
      const lower = a.cy <= b.cy ? b : a;
      const from = this.anchorAt(upper.id, 'B', lower.cx - upper.cx, upper.cx, upper.cy + cardH / 2);
      const to = this.anchorAt(lower.id, 'T', upper.cx - lower.cx, lower.cx, lower.cy - cardH / 2);
      const midY = (from.y + to.y) / 2;
      const r = Math.min(12, Math.abs(to.x - from.x) / 2, (to.y - from.y) / 2);
      this.appendEdge(
        this.svg,
        this.elbowPath(from.x, from.y, to.x, to.y, midY, r),
        'itree-edge--lineage',
        data,
      );
    });
  }

  /**
   * Append an edge as a <g> wrapping the visible path plus an invisible wide
   * "hit" twin, so the line is easy to click without looking any thicker. The
   * relation's identity (kind/family/endpoints) travels on the group as
   * data-edge-* attributes for the delegated tap handler — per-path listeners
   * would not survive the innerHTML wipe done on every render.
   */
  appendEdge(parent, d, visClass, data) {
    const g = document.createElementNS(this.svgNS, 'g');
    g.setAttribute('class', 'itree-edgeg');
    Object.keys(data || {}).forEach((k) => {
      if (data[k] != null && data[k] !== '') {
        g.setAttribute(`data-edge-${k}`, data[k]);
      }
    });
    const path = document.createElementNS(this.svgNS, 'path');
    path.setAttribute('class', `itree-edge ${visClass}`);
    path.setAttribute('d', d);
    if (data && data.kind === 'CHILD') {
      path.setAttribute('marker-end', 'url(#itree-arrow)');
    }
    g.appendChild(path);
    const hit = document.createElementNS(this.svgNS, 'path');
    hit.setAttribute('class', 'itree-edge__hit');
    hit.setAttribute('d', d);
    g.appendChild(hit);
    parent.appendChild(g);
    return g;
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
      const pos = nodePositions[node.renderKey || node.id];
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
      const band = this.zoomBand || 0;

      const g = document.createElementNS(this.svgNS, 'g');
      const classes = ['itree-node', `itree-node--sex-${sex}`];
      if (node.isRoot) classes.push('itree-node--root');
      if (node.isImplex) classes.push('itree-node--implex');
      if (node.limited) classes.push('itree-node--limited');
      if (node.phantom) classes.push('itree-node--phantom');
      if (node.pending) classes.push('itree-node--pending');
      g.setAttribute('class', classes.join(' '));
      g.setAttribute('data-xref', node.id);
      if (node.renderKey) {
        g.setAttribute('data-render-key', node.renderKey);
      }
      // role=button + tabindex: sin ellos el aria-label de un <g> se ignora y
      // la tarjeta no puede recibir foco de teclado (Enter/Espacio selecciona,
      // ver setupEventHandlers). Estado en el propio label.
      g.setAttribute('role', 'button');
      g.setAttribute('tabindex', '0');
      const ariaBits = [node.lifespan ? `${node.label} (${node.lifespan})` : node.label];
      if (node.phantom) {
        ariaBits.push(t('unknown'));
      }
      if (node.limited) {
        ariaBits.push(t('privateInfo'));
      }
      g.setAttribute('aria-label', ariaBits.join(' — '));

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

      // Cumpleaños en los próximos 7 días: tarta en la esquina superior
      // derecha de la tarjeta (guiño festivo, como MyHeritage).
      if (node.celebration === 'birthday') {
        const fest = document.createElementNS(this.svgNS, 'g');
        fest.setAttribute('class', 'itree-fest');
        const festBg = document.createElementNS(this.svgNS, 'circle');
        festBg.setAttribute('class', 'itree-fest__bg');
        festBg.setAttribute('cx', String(x + cw - 13));
        festBg.setAttribute('cy', String(y + 15));
        festBg.setAttribute('r', '11');
        fest.appendChild(festBg);
        const festIco = document.createElementNS(this.svgNS, 'text');
        festIco.setAttribute('class', 'itree-fest__icon');
        festIco.setAttribute('x', String(x + cw - 13));
        festIco.setAttribute('y', String(y + 19.5));
        festIco.setAttribute('text-anchor', 'middle');
        festIco.textContent = '🎂';
        fest.appendChild(festIco);
        fest.appendChild(this.makeTitle(t('birthdaySoon')));
        g.appendChild(fest);
      }

      // Refuerzo no cromático del sexo (daltonismo, WCAG 1.4.1): un ♂/♀
      // pequeño bajo el cap — el azul/rosa solos se confunden con protanopia.
      if (node.sex === 'M' || node.sex === 'F') {
        const sexGlyph = document.createElementNS(this.svgNS, 'text');
        sexGlyph.setAttribute('class', `itree-sex-glyph itree-sex-glyph--${node.sex}`);
        sexGlyph.setAttribute('x', String(x + 9));
        sexGlyph.setAttribute('y', String(y + 20));
        sexGlyph.textContent = node.sex === 'M' ? '♂' : '♀';
        g.appendChild(sexGlyph);
      }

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

      // Camera-to-upload affordance. Antes era un disco INVISIBLE que cubría
      // todo el retrato y en táctil robaba el toque de selección; ahora es un
      // botón pequeño en la esquina del retrato (visible siempre en táctil
      // vía CSS, revelado con hover en escritorio).
      if (!node.phantom && node.canAddMedia && this.onAddMedia) {
        const cam = document.createElementNS(this.svgNS, 'g');
        cam.setAttribute('class', 'itree-card-photo');
        cam.setAttribute('data-photo-xref', node.id);
        cam.setAttribute('transform', `translate(${rPhoto * 0.85} ${rPhoto * 0.85})`);
        const camHit = document.createElementNS(this.svgNS, 'circle');
        camHit.setAttribute('class', 'itree-card-photo__hit');
        camHit.setAttribute('cx', String(pcx));
        camHit.setAttribute('cy', String(pcy));
        camHit.setAttribute('r', '20');
        cam.appendChild(camHit);
        const camBg = document.createElementNS(this.svgNS, 'circle');
        camBg.setAttribute('class', 'itree-card-photo__bg');
        camBg.setAttribute('cx', String(pcx));
        camBg.setAttribute('cy', String(pcy));
        camBg.setAttribute('r', '13');
        cam.appendChild(camBg);
        const camIco = document.createElementNS(this.svgNS, 'path');
        camIco.setAttribute('class', 'itree-card-photo__icon');
        camIco.setAttribute('d', [
          `M ${pcx - 7} ${pcy - 3} h3 l1.3 -2 h3.4 l1.3 2 h3 a1.5 1.5 0 0 1 1.5 1.5 v6.5`,
          'a1.5 1.5 0 0 1 -1.5 1.5 h-13 a1.5 1.5 0 0 1 -1.5 -1.5 v-6.5 a1.5 1.5 0 0 1 1.5 -1.5 z',
          `M ${pcx} ${pcy + 1.5} m -3 0 a3 3 0 1 0 6 0 a3 3 0 1 0 -6 0 z`,
        ].join(' '));
        cam.appendChild(camIco);
        cam.appendChild(this.makeTitle(t('addImage')));
        g.appendChild(cam);
      }

      // Píldora «desplegar ascendencia» (MyHeritage): centrada sobre el
      // borde superior de la tarjeta cuando sus antepasados están ocultos
      // (poda colateral) o sin cargar. Pulsar re-enraiza el árbol en la
      // persona y la selecciona.
      if (!node.phantom && node.id !== this.lastRoot && this.onExpandFamily
        && this.expandPill && this.expandPill.has(node.id)) {
        const pillG = document.createElementNS(this.svgNS, 'g');
        pillG.setAttribute('class', 'itree-card-morepill');
        pillG.setAttribute('data-expand-xref', node.id);
        pillG.setAttribute('role', 'button');
        pillG.setAttribute('tabindex', '0');
        pillG.setAttribute('aria-label', `${t('expandFamily')} — ${node.label}`);
        const pw = 38;
        const ph = 17;
        const hitP = document.createElementNS(this.svgNS, 'rect');
        hitP.setAttribute('class', 'itree-card-morepill__hit');
        hitP.setAttribute('x', String(cx - 26));
        hitP.setAttribute('y', String(y - 20));
        hitP.setAttribute('width', '52');
        hitP.setAttribute('height', '40');
        pillG.appendChild(hitP);
        const bgP = document.createElementNS(this.svgNS, 'rect');
        bgP.setAttribute('class', 'itree-card-morepill__bg');
        bgP.setAttribute('x', String(cx - pw / 2));
        bgP.setAttribute('y', String(y - ph / 2));
        bgP.setAttribute('width', String(pw));
        bgP.setAttribute('height', String(ph));
        bgP.setAttribute('rx', String(ph / 2));
        pillG.appendChild(bgP);
        // Mini-esquema de PADRES → hijo: dos nodos arriba unidos y una
        // línea vertical que baja hacia la tarjeta.
        [cx - 9, cx + 3].forEach((sx) => {
          const sq = document.createElementNS(this.svgNS, 'rect');
          sq.setAttribute('class', 'itree-card-morepill__node');
          sq.setAttribute('x', String(sx));
          sq.setAttribute('y', String(y - 5));
          sq.setAttribute('width', '6');
          sq.setAttribute('height', '6');
          sq.setAttribute('rx', '1.6');
          pillG.appendChild(sq);
        });
        const link = document.createElementNS(this.svgNS, 'path');
        link.setAttribute('class', 'itree-card-morepill__link');
        link.setAttribute('d', `M ${cx - 3} ${y - 2} H ${cx + 3} M ${cx} ${y - 2} V ${y + 5}`);
        pillG.appendChild(link);
        pillG.appendChild(this.makeTitle(t('expandFamily')));
        g.appendChild(pillG);
      }

      // Name (wrapped) and lifespan — centred beneath the photo. ZOOM
      // SEMÁNTICO: al alejarse se RETIRAN datos (primero fechas, el nombre
      // gana su línea) y la letra crece PROGRESIVAMENTE con el zoom
      // (zoomTextScale, continuo) para que se siga leyendo; el nombre
      // aguanta hasta que la tarjeta ya casi no se ve. wrapLabel recorta
      // con «…» lo que no quepa.
      const zoomFont = this.zoomTextScale || 1;
      const fscale = (this.config.fontScale || 1) * zoomFont;
      const avgChar = 7.1 * fscale;
      const maxChars = Math.max(4, Math.floor((cw - 24) / avgChar));
      const hasDates = Boolean(node.lifespan) && band <= 1;
      // Con la letra muy crecida, una 3ª línea ya no cabe en vertical.
      const maxNameLines = hasDates || zoomFont >= 1.6 ? 2 : 3;
      let lines = this.wrapLabel(node.label, maxChars, maxNameLines);
      let namePx = 13.5 * fscale;
      let nameLineH = 16 * fscale;
      // Antes de truncar con «…», probar cuerpo 12px: «María del Carmen
      // Fer…» no identifica a nadie y en el lienzo no había forma de leer
      // el nombre completo.
      if (lines.some((l) => l.endsWith('…'))) {
        const smallChars = Math.max(6, Math.floor((cw - 20) / (6.2 * fscale)));
        const smallLines = this.wrapLabel(node.label, smallChars, maxNameLines);
        if (!smallLines.some((l) => l.endsWith('…'))) {
          lines = smallLines;
          namePx = 12 * fscale;
          nameLineH = 14 * fscale;
        }
      }
      const tx = cx;
      const textAnchor = 'middle';

      let ty = pcy + rPhoto + 20;

      if (band <= 2) {
        const name = document.createElementNS(this.svgNS, 'text');
        name.setAttribute('class', 'itree-name');
        name.setAttribute('x', String(tx));
        name.setAttribute('y', String(ty));
        name.setAttribute('text-anchor', textAnchor);
        if (namePx !== 13.5) {
          // Estilo inline: un atributo font-size perdería contra el 13.5px de
          // la hoja de estilos (.itree-name).
          name.style.fontSize = `${namePx}px`;
        }
        lines.forEach((line, i) => {
          const tspan = document.createElementNS(this.svgNS, 'tspan');
          tspan.setAttribute('x', String(tx));
          if (i > 0) tspan.setAttribute('dy', String(nameLineH));
          tspan.textContent = line;
          name.appendChild(tspan);
        });
        g.appendChild(name);
        ty += (lines.length - 1) * nameLineH;
      }

      if (hasDates) {
        const dates = document.createElementNS(this.svgNS, 'text');
        dates.setAttribute('class', 'itree-dates');
        dates.setAttribute('x', String(tx));
        dates.setAttribute('y', String(ty + 17 * fscale));
        dates.setAttribute('text-anchor', textAnchor);
        if (fscale !== 1) {
          dates.style.fontSize = `${12 * fscale}px`;
        }
        dates.textContent = node.lifespan.replace('-', '–');
        g.appendChild(dates);
      }

      // (The per-card copy-link button was removed: sharing now lives in the side
      // panel as a dedicated "Compartir enlace" action.)

      // Phantom (unknown spouse): offer to create the missing individual when
      // the viewer may edit. De cerca, píldora con texto; cuando el texto ya
      // no cabe, un «+» que OCUPA la tarjeta entera (el fantasma no tiene
      // foto que respetar) para poder seguir añadiendo desde lejos.
      if (node.phantom && node.canComplete && this.onCreate) {
        const create = document.createElementNS(this.svgNS, 'g');
        create.setAttribute('class', 'itree-card-create');
        create.setAttribute('data-create-xref', node.id);
        if (band <= 1) {
          const pillW = Math.min(cw - 16, 118);
          const pillY = y + ch - 32;
          const bg = document.createElementNS(this.svgNS, 'rect');
          bg.setAttribute('class', 'itree-card-create__bg');
          bg.setAttribute('x', String(cx - pillW / 2));
          bg.setAttribute('y', String(pillY));
          bg.setAttribute('width', String(pillW));
          bg.setAttribute('height', '22');
          bg.setAttribute('rx', '11');
          create.appendChild(bg);
          const pillText = document.createElementNS(this.svgNS, 'text');
          pillText.setAttribute('class', 'itree-card-create__sign');
          pillText.setAttribute('x', String(cx));
          pillText.setAttribute('y', String(pillY + 11));
          pillText.setAttribute('text-anchor', 'middle');
          pillText.setAttribute('dominant-baseline', 'central');
          pillText.textContent = t('addIndividual');
          create.appendChild(pillText);
        } else {
          // «+» pequeño y elegante en la parte BAJA de la tarjeta (el aro
          // del retrato queda arriba): blanco roto con borde y cruz dorados.
          const r = 15;
          const plusY = y + ch - 30;
          const hit = document.createElementNS(this.svgNS, 'circle');
          hit.setAttribute('class', 'itree-card-create__hit');
          hit.setAttribute('cx', String(cx));
          hit.setAttribute('cy', String(plusY));
          hit.setAttribute('r', '26');
          create.appendChild(hit);
          const ringC = document.createElementNS(this.svgNS, 'circle');
          ringC.setAttribute('class', 'itree-card-create__ring');
          ringC.setAttribute('cx', String(cx));
          ringC.setAttribute('cy', String(plusY));
          ringC.setAttribute('r', String(r));
          create.appendChild(ringC);
          const plus = document.createElementNS(this.svgNS, 'path');
          plus.setAttribute('class', 'itree-card-create__plus');
          const arm = 6;
          plus.setAttribute('d', `M ${cx - arm} ${plusY} H ${cx + arm} M ${cx} ${plusY - arm} V ${plusY + arm}`);
          create.appendChild(plus);
        }
        create.appendChild(this.makeTitle(t('createIndividual')));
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
        badge.appendChild(this.makeTitle(t('implexNote')));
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
        // Área de toque ≥44px: el glifo sigue igual de discreto, pero un dedo
        // impreciso ya no selecciona la tarjeta al fallar por 3px.
        hit.setAttribute('r', String(Math.max(22, dropHw * 0.6)));
        addBtn.appendChild(hit);
        const arm = 3; // half-length of each plus stroke
        const plus = document.createElementNS(this.svgNS, 'path');
        plus.setAttribute('class', 'itree-card-add__plus');
        plus.setAttribute('d', `M ${cx - arm} ${aby} H ${cx + arm} M ${cx} ${aby - arm} V ${aby + arm}`);
        addBtn.appendChild(plus);
        addBtn.appendChild(this.makeTitle(t('addRelative')));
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

      const toggleHit = document.createElementNS(this.svgNS, 'circle');
      toggleHit.setAttribute('class', 'itree-toggle__hit');
      toggleHit.setAttribute('cx', String(cx));
      toggleHit.setAttribute('cy', String(ty));
      toggleHit.setAttribute('r', '20');
      g.appendChild(toggleHit);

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
  /**
   * Pliega por defecto las ramas colaterales cuando el grafo recién cargado
   * supera `threshold` nodos (estilo MyHeritage): fase 1, descendencias de
   * tíos y colaterales por encima del root; fase 2 (si sigue grande), las de
   * los hermanos del root. Idempotente por root — desplegar una rama a mano
   * sobrevive a cambios de opciones. Devuelve true si plegó algo.
   */
  autoPruneCollateral(threshold) {
    const g = this.currentGraph;
    if (!g || !g.nodes || g.root === this.lastPrunedRoot) {
      return false;
    }
    this.lastPrunedRoot = g.root;
    if (g.nodes.length <= threshold) {
      return false;
    }

    // Línea ascendente directa del root (con sus cónyuges: la pareja viaja
    // junta). CHILD: from=hijo→to=padre; PARENT (modo profundidad): invertir.
    const parentsOf = new Map();
    const push = (m, k, v) => {
      if (!m.has(k)) {
        m.set(k, []);
      }
      m.get(k).push(v);
    };
    g.edges.forEach((e) => {
      if (e.kind === 'CHILD') {
        push(parentsOf, e.from, e.to);
      } else if (e.kind === 'PARENT') {
        push(parentsOf, e.to, e.from);
      }
    });
    const lineage = new Set([g.root]);
    let queue = [g.root];
    while (queue.length) {
      const next = [];
      queue.forEach((id) => (parentsOf.get(id) || []).forEach((p) => {
        if (!lineage.has(p)) {
          lineage.add(p);
          next.push(p);
        }
      }));
      queue = next;
    }
    g.edges.forEach((e) => {
      if (e.kind !== 'SPOUSE') {
        return;
      }
      if (lineage.has(e.from)) {
        lineage.add(e.to);
      }
      if (lineage.has(e.to)) {
        lineage.add(e.from);
      }
    });

    const kidsOf = (id) => (this.hierarchy && this.hierarchy.children[id]) || [];
    const collectPhase = (minGen) => {
      const found = [];
      lineage.forEach((anc) => kidsOf(anc).forEach((kid) => {
        if (lineage.has(kid) || this.collapsed.has(kid)) {
          return;
        }
        const node = this.nodeById[kid];
        if (!node || node.phantom || node.generation < minGen) {
          return;
        }
        if (kidsOf(kid).length === 0) {
          return;
        }
        found.push(kid);
      }));
      return found;
    };
    const visibleCount = () => {
      const hidden = new Set();
      this.collapsed.forEach((x) => this.collectSubtree(x, hidden));
      return g.nodes.length - hidden.size;
    };

    collectPhase(1).forEach((x) => this.collapsed.add(x));
    if (visibleCount() > threshold) {
      collectPhase(0).forEach((x) => {
        if (this.nodeById[x] && this.nodeById[x].generation === 0) {
          this.collapsed.add(x);
        }
      });
    }

    if (this.collapsed.size === 0) {
      return false;
    }
    this.renderGraph(g);
    return true;
  }

  setSelectedXref(xref) {
    const prev = this.selectedXref;
    this.selectedXref = xref;
    this.svg.querySelectorAll('.itree-node--selected').forEach((el) => {
      el.classList.remove('itree-node--selected');
    });
    if (!xref) {
      return;
    }
    // (El viaje del anillo lo lanza el shell TRAS el re-render — aquí solo
    // se re-aplica el glow; prev queda para quien lo necesite.)
    this.lastSelectedBefore = prev;
    // querySelectorAll: en pedigrí un implex se dibuja en varios slots y la
    // selección debe resaltar todas sus copias.
    this.svg.querySelectorAll(`.itree-node[data-xref="${CSS.escape(xref)}"]`)
      .forEach((g) => g.classList.add('itree-node--selected'));
  }

  makeTitle(text) {
    const titleEl = document.createElementNS(this.svgNS, 'title');
    titleEl.textContent = text;
    return titleEl;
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
      + '</filter>'
      // Flecha de descendencia: apunta hacia el hijo en el extremo de cada
      // línea de filiación, para que la dirección se lea de un vistazo.
      + '<marker id="itree-arrow" viewBox="0 0 10 10" refX="7.5" refY="5"'
      + ' markerWidth="7" markerHeight="7" orient="auto-start-reverse">'
      + '<path d="M 1 1.5 L 8.5 5 L 1 8.5 Z" class="itree-arrowhead"></path>'
      + '</marker>';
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
    // Pan/zoom/tap se escuchan en el ESCENARIO completo, no solo en el box
    // del <svg>: arrastrar desde el «vacío» fuera de los límites del dibujo
    // también debe mover el árbol. Las zonas de UI reales se excluyen.
    const surface = this.svg.parentElement || this.svg;
    const UI_GUARD = '.itree-panel, .itree-panel__open, .itree-fs__zoom, .itree-minimap,'
      + ' .itree-menu, .itree-onboard, .itree-stage-error, .itree-fs__toast,'
      + ' .itree-fs__loading, .itree-lightbox, .itree-form-popup, button, input, select, textarea, a';
    const onUi = (e) => !!(e.target && e.target.closest && e.target.closest(UI_GUARD));

    // Un arrastre nunca debe seleccionar los textos del SVG ni convertirse en
    // un drag nativo de HTML5 (si algo quedó seleccionado, el navegador
    // «arrastra la selección» y los pointermove dejan de llegar — el pan
    // parecía romperse al azar, p. ej. tras cerrar un popup).
    surface.addEventListener('dragstart', (e) => {
      if (!onUi(e)) {
        e.preventDefault();
      }
    });
    // The CSS transform scales the SVG around the centre of its layout box
    // (its parent's rect, untouched by the transform itself): every anchored
    // zoom needs that centre to keep the content under the cursor/fingers.
    const stageCenter = () => {
      const host = this.svg.parentElement || this.svg;
      const r = host.getBoundingClientRect();
      return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
    };

    // Re-scale so the content point under the screen point (px, py) stays put.
    const zoomAt = (px, py, nextScale) => {
      const c = stageCenter();
      const s0 = this.scale;
      const s1 = Math.max(MIN_SCALE, Math.min(this.maxZoom(), nextScale));
      this.panX = (px - c.x) - (s1 / s0) * (px - c.x - this.panX);
      this.panY = (py - c.y) - (s1 / s0) * (py - c.y - this.panY);
      this.scale = s1;
      this.updateTransform();
    };

    // Zoom with mouse wheel, anchored at the cursor.
    surface.addEventListener('wheel', (e) => {
      if (onUi(e)) {
        return;
      }
      e.preventDefault();
      zoomAt(e.clientX, e.clientY, this.scale * (e.deltaY > 0 ? 0.9 : 1.1));
    }, { passive: false });

    // Pan by dragging. We capture the pointer for smooth panning, which means
    // the browser's synthetic `click` is delivered to the SVG (the capturing
    // element) and never reaches the node <g>. So we detect a tap ourselves —
    // pointer down + up with negligible movement — and hit-test the node under
    // the cursor to trigger selection.
    // A second touch point switches to pinch-zoom (anchored at the fingers'
    // midpoint); lifting back to one finger re-bases the drag with no jump.
    let dragging = false;
    let moved = false;
    let startX = 0;
    let startY = 0;
    let originPanX = 0;
    let originPanY = 0;
    const pointers = new Map();
    let pinch = null;
    // Gestos táctiles: tipo del último puntero (el slop de tap es mayor con
    // dedo que con ratón), doble-toque para acercar y muestras de velocidad
    // para la inercia al soltar.
    let lastPointerType = 'mouse';
    let lastTap = null;
    let velSamples = [];

    const stopMomentum = () => {
      if (this.momentumId) {
        window.cancelAnimationFrame(this.momentumId);
        this.momentumId = null;
      }
    };
    this.stopMomentum = stopMomentum;

    const beginDrag = (x, y) => {
      startX = x;
      startY = y;
      originPanX = this.panX;
      originPanY = this.panY;
    };

    // El menú contextual del navegador puede tragarse el pointerup y dejar el
    // arrastre «pegado»: resetear el estado al abrirse.
    surface.addEventListener('contextmenu', () => {
      dragging = false;
      pinch = null;
      pointers.clear();
      this.svg.classList.remove('itree-dragging');
    });

    surface.addEventListener('pointerdown', (e) => {
      // Con el árbol oculto (modo abanico) el gesto pertenece al otro
      // renderer: capturar aquí el puntero le robaría el pointerup.
      if (!this.svg.clientWidth) {
        return;
      }
      // Botón derecho o central del ratón: ni panea ni selecciona (pulsarlos
      // por error seleccionaba personas y dejaba el cursor de arrastre fijo).
      if (e.pointerType === 'mouse' && e.button !== 0) {
        return;
      }
      if (onUi(e)) {
        return;
      }
      // Bloquea el inicio de selección de texto bajo el arrastre.
      e.preventDefault();
      // Un arrastre cancela el deslizamiento de centrado en curso.
      this.svg.classList.remove('itree-svg-glide');
      stopMomentum();
      lastPointerType = e.pointerType || 'mouse';
      velSamples = [];
      pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
      try {
        surface.setPointerCapture(e.pointerId);
      } catch (err) {
        // InvalidPointerId (already-lifted or synthetic pointer): pan still
        // works, only capture-outside-the-svg is lost.
      }
      this.svg.classList.add('itree-dragging');

      if (pointers.size === 2) {
        const [a, b] = [...pointers.values()];
        pinch = {
          dist: Math.hypot(a.x - b.x, a.y - b.y) || 1,
          scale: this.scale,
          midX: (a.x + b.x) / 2,
          midY: (a.y + b.y) / 2,
        };
        dragging = false;
        moved = true; // a pinch is never a tap
        return;
      }
      if (pointers.size > 2) return; // ignore extra fingers

      dragging = true;
      moved = false;
      beginDrag(e.clientX, e.clientY);
    });

    surface.addEventListener('pointermove', (e) => {
      if (pointers.has(e.pointerId)) {
        pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
      }

      if (pinch && pointers.size >= 2) {
        const [a, b] = [...pointers.values()];
        const midX = (a.x + b.x) / 2;
        const midY = (a.y + b.y) / 2;
        // Two-finger pan first (midpoint drift), then scale about the midpoint.
        this.panX += midX - pinch.midX;
        this.panY += midY - pinch.midY;
        pinch.midX = midX;
        pinch.midY = midY;
        zoomAt(midX, midY, pinch.scale * (Math.hypot(a.x - b.x, a.y - b.y) / pinch.dist));
        return;
      }

      if (!dragging) return;
      const dx = e.clientX - startX;
      const dy = e.clientY - startY;
      // Slop según puntero: 4px castiga el pulso tembloroso — el estándar
      // táctil de los navegadores ronda los 10px.
      const slop = lastPointerType === 'touch' ? 11 : 4;
      if (Math.abs(dx) > slop || Math.abs(dy) > slop) {
        moved = true;
      }
      if (moved) {
        velSamples.push({ t: e.timeStamp, x: e.clientX, y: e.clientY });
        if (velSamples.length > 5) {
          velSamples.shift();
        }
      }
      this.panX = originPanX + dx;
      this.panY = originPanY + dy;
      this.updateTransform();
    });

    const endPointer = (e) => {
      if (e && pointers.has(e.pointerId)) {
        pointers.delete(e.pointerId);
        if (surface.hasPointerCapture && surface.hasPointerCapture(e.pointerId)) {
          surface.releasePointerCapture(e.pointerId);
        }
      }

      if (pinch) {
        if (pointers.size < 2) {
          pinch = null;
          if (pointers.size === 1) {
            const rest = [...pointers.values()][0];
            dragging = true;
            beginDrag(rest.x, rest.y);
          } else {
            this.svg.classList.remove('itree-dragging');
          }
        }
        return;
      }

      if (!dragging) return;
      dragging = false;
      this.svg.classList.remove('itree-dragging');
      if (!moved && e) {
        // Doble toque (solo dedo): acercar anclado al punto tocado — el pinch
        // es un gesto difícil para manos mayores.
        const now = e.timeStamp;
        if (lastPointerType === 'touch' && lastTap
            && now - lastTap.t < 320
            && Math.hypot(e.clientX - lastTap.x, e.clientY - lastTap.y) < 28) {
          lastTap = null;
          zoomAt(e.clientX, e.clientY, this.scale * 1.6);
          return;
        }
        lastTap = { t: now, x: e.clientX, y: e.clientY };
        this.handleTap(e.clientX, e.clientY);
        return;
      }
      // Inercia al soltar un arrastre con dedo: recorrer un árbol grande sin
      // ella exige encadenar muchos arrastres cortos. Fricción por frame,
      // cancelable con cualquier pointerdown; respeta prefers-reduced-motion.
      const reduceMotion = window.matchMedia
        && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
      if (moved && e && lastPointerType === 'touch' && velSamples.length >= 2 && !reduceMotion) {
        const newest = velSamples[velSamples.length - 1];
        const oldest = velSamples[0];
        const dt = newest.t - oldest.t;
        if (dt > 0 && dt < 250) {
          let vx = (newest.x - oldest.x) / dt;
          let vy = (newest.y - oldest.y) / dt;
          if (Math.hypot(vx, vy) > 0.25) {
            const step = () => {
              vx *= 0.92;
              vy *= 0.92;
              this.panX += vx * 16;
              this.panY += vy * 16;
              this.updateTransform();
              this.momentumId = Math.hypot(vx, vy) > 0.02
                ? window.requestAnimationFrame(step)
                : null;
            };
            this.momentumId = window.requestAnimationFrame(step);
          }
        }
      }
      velSamples = [];
    };

    surface.addEventListener('pointerup', endPointer);
    surface.addEventListener('pointercancel', endPointer);

    // Teclado: las tarjetas son focusables (tabindex en drawNodes) y
    // Enter/Espacio selecciona — antes el lienzo era solo-puntero.
    this.svg.addEventListener('keydown', (e) => {
      if (e.key !== 'Enter' && e.key !== ' ') {
        return;
      }
      // La píldora «desplegar ascendencia» es focusable: Enter re-enraiza.
      const expEl = e.target && e.target.closest ? e.target.closest('.itree-card-morepill') : null;
      if (expEl) {
        e.preventDefault();
        const en = this.nodeById ? this.nodeById[expEl.getAttribute('data-expand-xref')] : null;
        if (en && this.onExpandFamily) {
          this.onExpandFamily(en);
        }
        return;
      }
      const g = e.target && e.target.closest ? e.target.closest('g.itree-node') : null;
      if (!g) {
        return;
      }
      e.preventDefault();
      const node = this.nodeById ? this.nodeById[g.getAttribute('data-xref')] : null;
      if (node && this.onSelect) {
        this.onSelect(node);
      }
    });
  }

  /**
   * Resolve the node under a screen point and trigger selection (falling back to
   * the legacy URL navigation when no onSelect handler is set).
   */
  handleTap(clientX, clientY) {
    const el = document.elementFromPoint(clientX, clientY);
    const near = (sel) => (el && el.closest ? el.closest(sel) : null);

    // Flechas de rama del pedigrí (contraer/revelar/cargar más/hijos).
    const parrow = near('.itree-parrow');
    if (parrow) {
      const action = parrow.getAttribute('data-parrow-action');
      const key = parrow.getAttribute('data-parrow-key');
      const xref = parrow.getAttribute('data-parrow-xref');
      if (action === 'collapse') {
        this.pedCollapsed.add(key);
        this.renderGraph(this.currentGraph);
      } else if (action === 'reveal') {
        this.pedCollapsed.delete(key);
        this.renderGraph(this.currentGraph);
      } else if (action === 'fetch' && this.onPedigreeExpand) {
        this.onPedigreeExpand(xref);
      } else if (action === 'children' && this.onPickRootChild) {
        const meta = (this.currentGraph && this.currentGraph.meta) || {};
        this.onPickRootChild(clientX, clientY, meta.rootChildren || []);
      }
      return;
    }

    // Placeholder «Añadir padre/madre» del pedigrí: alta directa con rol.
    const pcreate = near('.itree-pcreate');
    if (pcreate && this.onAddParents) {
      this.onAddParents({
        childId: pcreate.getAttribute('data-pcreate-for'),
        role: pcreate.getAttribute('data-pcreate-role'),
        phantomParents: true,
      }, clientX, clientY);
      return;
    }

    // A branch toggle takes precedence over selecting the node beneath it.
    const toggle = near('.itree-toggle');
    if (toggle) {
      this.toggleCollapse(toggle.getAttribute('data-toggle-xref'));
      return;
    }

    // Píldora «desplegar ascendencia»: re-enraizar el árbol en esa persona.
    const expand = near('.itree-card-morepill');
    if (expand && this.onExpandFamily) {
      const en = this.nodeById ? this.nodeById[expand.getAttribute('data-expand-xref')] : null;
      if (en) this.onExpandFamily(en);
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

    // La insignia de matrimonio equivale a tocar su línea de pareja.
    const marr = near('.itree-marr');
    if (marr && this.onEdgeSelect) {
      this.onEdgeSelect({
        kind: 'SPOUSE',
        famId: marr.getAttribute('data-marr-fam'),
        from: marr.getAttribute('data-marr-from'),
        to: marr.getAttribute('data-marr-to'),
      }, clientX, clientY);
      return;
    }

    // A relation line (its wide invisible hit twin, really). Cards are drawn
    // after the edges, so elementFromPoint never hands us an edge while the
    // pointer is over a card — no priority conflict to resolve.
    const eg = near('.itree-edgeg');
    if (eg && this.onEdgeSelect) {
      this.onEdgeSelect({
        kind: eg.getAttribute('data-edge-kind'),
        famId: eg.getAttribute('data-edge-fam'),
        from: eg.getAttribute('data-edge-from'),
        to: eg.getAttribute('data-edge-to'),
        childId: eg.getAttribute('data-edge-child'),
      }, clientX, clientY);
      return;
    }

    const g = near('.itree-node');
    if (!g) return;
    const xref = g.getAttribute('data-xref');
    const node = this.nodeById ? this.nodeById[xref] : null;
    if (!node) return;
    if (node.phantom) {
      // La tarjeta «Desconocido» entera abre el alta del individuo.
      if (node.canComplete && this.onCreate) {
        this.onCreate(node);
      }
      return;
    }
    // Persona SIN foto y ya seleccionada: tocar el círculo del retrato abre
    // «Añadir imagen» (sin seleccionar, solo el icono de cámara).
    const well = near('.itree-photo-well, .itree-photo-placeholder, .itree-photo-ring');
    if (well && node.id === this.selectedXref && !node.thumbnail
      && node.canAddMedia && this.onAddMedia) {
      this.onAddMedia(node);
      return;
    }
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
    // Zoom semántico (MyHeritage) por BANDAS según el tamaño en pantalla de
    // una tarjeta: 0 todo · 1 sin glifos/insignias · 2 sin fechas, nombre
    // grande · 3 solo nombre gigante · 4 solo tarjeta+retrato (fantasmas: un
    // «+»). Cambiar de banda re-renderiza los textos con su nuevo cuerpo
    // (mismo layout: solo cambia la tipografía). Se recalcula al cambiar la
    // escala (viewGeometry fuerza layout).
    if (this.scale !== this.lastGlyphScale) {
      this.lastGlyphScale = this.scale;
      const g = this.viewGeometry();
      if (g) {
        const cardPx = this.config.cardW * g.s0 * this.scale;
        // La letra es de tamaño FIJO: las bandas solo retiran datos.
        // 0: todo · 1 (<220): sin glifos/insignias · 2 (<120): sin fechas
        // (el nombre aprovecha el hueco) · 3 (<30): solo tarjeta+retrato.
        let band = 3;
        if (cardPx >= 220) {
          band = 0;
        } else if (cardPx >= 120) {
          band = 1;
        } else if (cardPx >= 30) {
          band = 2;
        }
        this.svg.classList.toggle('itree-svg--far', band >= 1);
        this.svg.classList.toggle('itree-svg--tiny', band >= 3);
        // Agrandado PROGRESIVO y continuo del texto: garantiza ~10px de
        // pantalla hasta un tope que aún cabe en la tarjeta. Cuantizado en
        // pasos de 0.1 para no re-renderizar en cada tick de rueda.
        const textPx = 13.5 * (this.config.fontScale || 1) * g.s0 * this.scale;
        let zf = 1;
        if (textPx > 0 && textPx < 10) {
          zf = Math.min(2, 10 / textPx);
        }
        zf = Math.round(zf * 10) / 10;
        if (band !== (this.zoomBand || 0) || zf !== (this.zoomTextScale || 1)) {
          this.zoomBand = band;
          this.zoomTextScale = zf;
          this.scheduleZoomRender();
        }
      }
    }
    this.updateMinimapViewport();
  }

  /**
   * Re-render diferido al cambiar de banda de zoom (throttle con rAF: una
   * rueda rápida cruza varias bandas y solo debe pintar la última).
   */
  scheduleZoomRender() {
    if (this.zoomRenderPending) {
      return;
    }
    this.zoomRenderPending = true;
    window.requestAnimationFrame(() => {
      this.zoomRenderPending = false;
      if (this.currentGraph) {
        this.renderGraph(this.currentGraph);
      }
    });
  }

  /**
   * Snapshot the current pan/zoom so it can be re-imposed after a re-render
   * (edit refresh): the user keeps looking at the same spot.
   */
  captureView() {
    return { scale: this.scale, panX: this.panX, panY: this.panY };
  }

  restoreView(view) {
    if (!view) {
      return;
    }
    this.scale = view.scale;
    this.panX = view.panX;
    this.panY = view.panY;
    this.updateTransform();
  }

  /**
   * Drop every cached graph. Called after an accepted edit: any cached
   * neighbourhood may now be stale.
   */
  static clearGraphCache() {
    GRAPH_CACHE.clear();
  }

  /**
   * Upper zoom bound. The fixed cap works on large stages, but on a phone a
   * big tree's "meet" fit is so small that 3× still leaves cards unreadable:
   * allow zooming until a card spans ~300 screen px, whichever is larger.
   */
  maxZoom() {
    const g = this.viewGeometry();
    if (!g) {
      return MAX_SCALE;
    }
    // Techo por tamaño de tarjeta (~340px en pantalla, como MyHeritage): en
    // móvil un fit diminuto sigue pudiendo ampliarse mucho, pero en
    // escritorio una tarjeta ya grande no crece hasta ocupar media pantalla.
    return Math.max(1.1, 340 / (this.config.cardW * g.s0));
  }

  /**
   * Compact stages (config.isCompact): when the whole-tree fit renders cards
   * below legibility, raise the zoom so a card spans a readable share of the
   * screen. A no-op on large stages or already-readable fits — callers then
   * keep the plain fit view.
   */
  ensureReadableZoom() {
    const compact = typeof this.config.isCompact === 'function' && this.config.isCompact();
    const g = this.viewGeometry();
    if (!g) {
      return;
    }
    const cardPx = this.config.cardW * g.s0 * this.scale;
    if (compact) {
      if (cardPx >= 90) {
        return;
      }
      const target = Math.min(Math.max(g.sw * 0.36, 120), 170);
      this.scale = Math.min(target / (this.config.cardW * g.s0), this.maxZoom());
      this.updateTransform();
      return;
    }
    // Escritorio: el fit de un árbol grande puede caer al modo «tiny»
    // (tarjetas mudas). El primer encuadre garantiza al menos el modo
    // «far» (nombre legible); el usuario aleja después si quiere el mapa.
    if (cardPx >= 112) {
      return;
    }
    this.scale = Math.min(130 / (this.config.cardW * g.s0), this.maxZoom());
    this.updateTransform();
  }

  /**
   * Center on root
   */
  centerOnRoot() {
    this.scale = 1;
    this.panX = 0;
    this.panY = 0;
    // On compact stages re-focus legibly over the root instead of the
    // unreadable whole-tree fit (print is unaffected: its CSS forces
    // transform: none and frames by viewBox).
    this.ensureReadableZoom();
    // El protagonista SIEMPRE acaba en el centro real del área visible: el
    // fit «neutro» (scale 1) dejaba al root donde cayera en el layout — con
    // ascendencia dominante, abajo del todo y su descendencia fuera de vista.
    let target = this.currentGraph ? this.currentGraph.root : null;
    if (this.selectedXref && this.lastPositions && this.lastPositions[this.selectedXref]) {
      target = this.selectedXref;
    }
    const pos = target && this.lastPositions ? this.lastPositions[target] : null;
    if (pos) {
      const half = this.config.nodeSize / 2;
      this.centerOnContent(pos.x + half, pos.y + half);
      return;
    }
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
  /**
   * Interruptores de Opciones: colores por rama y huecos de padres. Ambos
   * re-renderizan el grafo actual en el sitio (la vista no se mueve).
   */
  setParentPlaceholders(on) {
    this.config.parentPlaceholders = !!on;
    if (this.currentGraph) {
      this.renderGraph(this.currentGraph);
    }
  }

  /**
   * Desplaza la vista una cantidad fija en píxeles de pantalla — el pan con
   * las flechas del teclado (paridad MyHeritage / accesibilidad).
   */
  panBy(dx, dy) {
    this.panX += dx;
    this.panY += dy;
    this.updateTransform();
  }

  zoomIn() {
    this.scale = Math.min(this.maxZoom(), this.scale * 1.2);
    this.updateTransform();
  }

  /**
   * Step the zoom out, clamped to the same range as wheel zoom.
   */
  zoomOut() {
    this.scale = Math.max(MIN_SCALE, this.scale / 1.2);
    this.updateTransform();
  }

  /**
   * Serialize the current tree as a standalone SVG string, framed by its
   * viewBox (independent of the live pan/zoom) with `cssText` embedded so it
   * keeps its styling and a solid background so a rasterized PNG is not
   * transparent. Returns { svg, width, height } or null when nothing rendered.
   */
  buildExportSvg(cssText) {
    // La imagen que la familia imprime o comparte no debe llevar la interfaz:
    // fuera los «+» de añadir, la cámara, los toggles y el brillo de selección.
    return buildExportSvgFrom(this.svg, cssText, {
      strip: [
        '.itree-card-add', '.itree-card-create', '.itree-card-photo', '.itree-toggle',
        '.itree-card-morepill', '.itree-parrow', '.itree-pcreate', '.itree-focusring',
      ],
      unselect: ['itree-node--selected'],
    });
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

    // Rectángulos simplificados, no un clon del DOM completo: el clon
    // duplicaba los <clipPath id=…> (HTML inválido) y re-rasterizaba OTRO
    // feDropShadow por tarjeta — doble coste justo en móvil.
    const { nodeSize, cardW, cardH } = this.config;
    const half = nodeSize / 2;
    const positions = this.lastPositions || {};
    const byId = this.nodeById || {};

    Object.keys(positions).forEach((id) => {
      const node = byId[id];
      const rect = document.createElementNS(this.svgNS, 'rect');
      const cx = positions[id].x + half;
      const cy = positions[id].y + half;
      rect.setAttribute('x', String(cx - cardW / 2));
      rect.setAttribute('y', String(cy - cardH / 2));
      rect.setAttribute('width', String(cardW));
      rect.setAttribute('height', String(cardH));
      rect.setAttribute('rx', '14');
      let cls = 'itree-minimap__card';
      if (node) {
        if (node.phantom) {
          cls += ' itree-minimap__card--phantom';
        } else if (node.sex === 'M' || node.sex === 'F') {
          cls += ` itree-minimap__card--${node.sex}`;
        }
        if (node.id === this.lastRoot) {
          cls += ' itree-minimap__card--root';
        }
      }
      rect.setAttribute('class', cls);
      this.minimapSvg.appendChild(rect);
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
    // bottomInset (móvil, bottom sheet abierto): centra en el área VISIBLE —
    // sin esto, tocar a un pariente en el panel lo centraba detrás del sheet.
    const inset = typeof this.config.bottomInset === 'function'
      ? Math.min(this.config.bottomInset() || 0, g.sh * 0.7)
      : 0;
    this.panX = this.scale * (g.sw / 2 - px);
    this.panY = this.scale * ((g.sh - inset) / 2 - py);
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
   * Estado de error sobre el escenario: overlay HTML legible (≥16px) con
   * botón de reintento opcional — un <text> SVG suelto no daba salida.
   */
  showError(message, retryLabel = null, onRetry = null) {
    const stage = this.svg.parentElement;
    if (!stage) {
      return;
    }
    this.clearError();
    const box = document.createElement('div');
    box.className = 'itree-stage-error';
    box.setAttribute('role', 'alert');
    const p = document.createElement('p');
    p.className = 'itree-stage-error__msg';
    p.textContent = message;
    box.appendChild(p);
    if (onRetry) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'itree-stage-error__btn';
      btn.textContent = retryLabel || t('retry');
      btn.addEventListener('click', () => {
        this.clearError();
        onRetry();
      });
      box.appendChild(btn);
    }
    stage.appendChild(box);
    this.errorBox = box;
  }

  clearError() {
    if (this.errorBox) {
      this.errorBox.remove();
      this.errorBox = null;
    }
  }

  /**
   * Posición (en el sistema del box sin transformar) del centro de una
   * tarjeta — con holdAnchor mantiene a la persona pulsada quieta en
   * pantalla tras un re-render que añade parientes.
   */
  screenPointOf(xref) {
    const g = this.viewGeometry();
    const pos = this.lastPositions ? this.lastPositions[xref] : null;
    if (!g || !pos) {
      return null;
    }
    const half = this.config.nodeSize / 2;
    return {
      px: g.offsetX + (pos.x + half - g.minX) * g.s0,
      py: g.offsetY + (pos.y + half - g.minY) * g.s0,
    };
  }

  holdAnchor(xref, before) {
    const after = this.screenPointOf(xref);
    if (!before || !after) {
      return;
    }
    this.panX += (before.px - after.px) * this.scale;
    this.panY += (before.py - after.py) * this.scale;
    this.updateTransform();
  }

  /**
   * Escala de texto (control A/A+/A++ del panel de opciones): agranda la
   * tipografía de las tarjetas SIN perder contexto (a diferencia del zoom).
   * La tarjeta y la separación de generaciones crecen lo justo para que la
   * 2ª línea y las fechas sigan cabiendo.
   */
  setFontScale(factor) {
    const f = Math.max(1, Math.min(1.6, factor || 1));
    this.config.fontScale = f;
    this.config.cardH = Math.round(this.baseCardH + (f - 1) * 46);
    this.config.genSpacing = Math.round(this.baseGenSpacing + (f - 1) * 46);
    // Los espaciados cambian: las posiciones congeladas quedan obsoletas y
    // el próximo render recalcula el layout completo.
    this.pinnedPositions = null;
    if (this.currentGraph) {
      const view = this.captureView();
      this.renderGraph(this.currentGraph);
      this.restoreView(view);
    }
  }

  /**
   * Re-encuadre completo: ajuste de todo el árbol + zoom legible en pantallas
   * compactas + centrado en la persona indicada (o la seleccionada/raíz).
   * Se usa al redimensionar la ventana o girar el dispositivo — sin esto la
   * vista hereda un zoom pensado para el tamaño anterior.
   */
  refit(xref = null) {
    // Oculto por el modo abanico: reencuadrar un lienzo de 0×0 descoloca todo.
    if (!this.svg.clientWidth) {
      return;
    }
    this.scale = 1;
    this.panX = 0;
    this.panY = 0;
    this.ensureReadableZoom();
    const target = xref
      || this.selectedXref
      || (this.currentGraph ? this.currentGraph.root : null);
    if (target && this.lastPositions && this.lastPositions[target]) {
      this.centerOnNode(target);
      return;
    }
    this.updateTransform();
  }
}
