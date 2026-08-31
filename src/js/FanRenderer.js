/**
 * FanRenderer — vista Abanico (fan chart) estilo MyHeritage.
 *
 * Persona principal en un disco central y sus ancestros en anillos
 * semicirculares (180°, abiertos hacia arriba; línea paterna a la izquierda).
 * Solo lectura + huecos «Añadir» que delegan en el flujo de alta existente.
 * Renderer independiente del árbol: svg hermano, pan/zoom propios.
 */

import t from './i18n';
import buildExportSvgFrom from './svg-export';

const SVG_NS = 'http://www.w3.org/2000/svg';
const MIN_SCALE = 0.35;
const MAX_SCALE = 3;

const R0 = 85; // radio del disco central
const RING_W = [0, 110, 108, 100, 88, 76, 66, 58, 52, 47, 43]; // anchuras g=1..10
const LEG_H = 120; // alto reservado a la leyenda bajo el centro
const MARGIN = 24;

// Tamaño de fuente base por anillo (unidades de usuario del svg).
const FS = {
  center: 17, 1: 15.5, 2: 14, 3: 12.5, 4: 11.5, 5: 11, 6: 10.5, 7: 10, 8: 9.5, 9: 9, 10: 8.5,
};

// Colores base por linaje (espejo de los tokens del scss). El tono se
// OSCURECE con la distancia generacional, como en MyHeritage — por eso el
// fill va inline calculado aquí y no por clase.
const BASE_COLORS = {
  pat: '#cfd9ec',
  mat: '#f2ddc9',
  l4: '#6f9bd1',
  l5: '#74bd8b',
  l6: '#e5a45e',
  l7: '#d0797f',
};

function shadeHex(hex, factor) {
  const n = parseInt(hex.slice(1), 16);
  // eslint-disable-next-line no-bitwise
  const r = Math.round(((n >> 16) & 255) * factor);
  // eslint-disable-next-line no-bitwise
  const g = Math.round(((n >> 8) & 255) * factor);
  // eslint-disable-next-line no-bitwise
  const b = Math.round((n & 255) * factor);
  return `#${((r << 16) | (g << 8) | b).toString(16).padStart(6, '0')}`; // eslint-disable-line no-bitwise
}

const rad = (deg) => (deg * Math.PI) / 180;
const P = (theta, r) => [
  Number((r * Math.cos(rad(theta))).toFixed(2)),
  Number((-r * Math.sin(rad(theta))).toFixed(2)),
];

function rIn(g) {
  let r = R0;
  for (let i = 1; i < g; i += 1) {
    r += RING_W[i];
  }
  return r;
}

function rOut(g) {
  return rIn(g) + RING_W[g];
}

// Rama de abuelo a la que pertenece un ahnentafel (colorea el sector).
function lineageOf(ahn) {
  if (ahn === 1) {
    return 'root';
  }
  if (ahn === 2) {
    return 'pat';
  }
  if (ahn === 3) {
    return 'mat';
  }
  let a = ahn;
  while (a >= 8) {
    a >>= 1; // eslint-disable-line no-bitwise
  }
  return `l${a}`;
}

/**
 * Modelo ahnentafel a partir del JSON del endpoint Graph pedido en modo
 * profundidades (solo ancestros, sin cónyuges): slot 1 = root, 2a = padre,
 * 2a+1 = madre. Los huecos inmediatos de un hijo editable con noParents (o
 * grafo sin truncar) son «Añadir»; más allá del primer hueco no se dibuja.
 */
export function buildFanModel(graph, maxGen) {
  const byId = new Map((graph.nodes || []).map((n) => [n.id, n]));
  const parents = new Map();
  (graph.edges || []).forEach((e) => {
    let child = null;
    let parent = null;
    if (e.kind === 'CHILD') {
      child = e.from;
      parent = e.to;
    } else if (e.kind === 'PARENT') {
      child = e.to;
      parent = e.from;
    }
    if (!child || !parent || !byId.has(parent)) {
      return;
    }
    const p = byId.get(parent);
    if (!parents.has(child)) {
      parents.set(child, {});
    }
    const slot = parents.get(child);
    if (p.sex === 'M' && !slot.father) {
      slot.father = p.id;
    } else if (p.sex === 'F' && !slot.mother) {
      slot.mother = p.id;
    } else if (!slot.father) {
      slot.father = p.id;
    } else if (!slot.mother) {
      slot.mother = p.id;
    }
  });

  const nodeRef = (n) => ({
    xref: n.id,
    label: n.label,
    surname: n.surname || '',
    lifespan: n.lifespan || null,
    sex: n.sex,
    isImplex: !!n.isImplex,
    limited: !!n.limited || n.label === '?',
    noParents: !!n.noParents,
    // Como MyHeritage: solo la raíz muestra foto (el resto la ignora).
    thumbnail: n.thumbnail || null,
  });

  const truncated = !!(graph.meta && graph.meta.truncated);
  const slots = new Map();
  const addable = new Map();
  const rootNode = byId.get(graph.root);
  if (!rootNode) {
    return {
      rootXref: graph.root, maxGen, truncated, slots, addable, legend: [],
    };
  }
  slots.set(1, nodeRef(rootNode));

  const maxAhn = 2 ** (maxGen + 1) - 1;
  for (let a = 1; 2 * a + 1 <= maxAhn; a += 1) {
    if (!slots.has(a)) {
      continue; // eslint-disable-line no-continue
    }
    const child = slots.get(a);
    const childNode = byId.get(child.xref) || {};
    const pr = parents.get(child.xref) || {};
    // «+Añadir» solo cuando el hueco es del REGISTRO: sin familia de origen
    // (noParents) o con la familia ya materializada y un slot vacío. Un
    // hueco por datos aún no cargados es una flecha de expansión, no un alta.
    const anyLoaded = Boolean(pr.father || pr.mother);
    [['father', 2 * a], ['mother', 2 * a + 1]].forEach(([kind, ahn]) => {
      if (pr[kind]) {
        slots.set(ahn, nodeRef(byId.get(pr[kind])));
      } else if (childNode.add && (childNode.noParents || anyLoaded)) {
        addable.set(ahn, { childXref: child.xref, childLabel: child.label, kind });
      }
    });
  }

  // Flechas de expansión parcial (MyHeritage): personas del borde con
  // ascendencia registrada pero no cargada — click = +3 generaciones SOLO
  // en esa línea.
  const expandable = new Set();
  slots.forEach((ref, ahn) => {
    if (ahn === 1) {
      return;
    }
    const parentsShown = slots.has(2 * ahn) || slots.has(2 * ahn + 1)
      || addable.has(2 * ahn) || addable.has(2 * ahn + 1);
    if (!parentsShown && !ref.noParents) {
      expandable.add(ahn);
    }
  });

  const ROLE_KEYS = {
    4: 'fanPatGf', 5: 'fanPatGm', 6: 'fanMatGf', 7: 'fanMatGm',
  };
  const legend = [4, 5, 6, 7].map((a) => ({
    ahn: a,
    label: slots.has(a) ? slots.get(a).label : t(ROLE_KEYS[a]),
    present: slots.has(a),
  }));

  return {
    rootXref: graph.root, maxGen, truncated, slots, addable, expandable, legend,
  };
}

export default class FanRenderer {
  constructor(svgElement, options = {}) {
    this.svg = svgElement;
    this.config = { fontScale: options.fontScale || 1 };
    this.onSelect = options.onSelect || null;
    this.onAddParent = options.onAddParent || null;
    this.onCenterTap = options.onCenterTap || null;
    this.onReroot = options.onReroot || null;
    this.onExpandLine = options.onExpandLine || null;
    this.scale = 1;
    this.panX = 0;
    this.panY = 0;
    this.model = null;
    this.selectedXref = null;

    this.defs = document.createElementNS(SVG_NS, 'defs');
    this.svg.appendChild(this.defs);
    this.viewport = document.createElementNS(SVG_NS, 'g');
    this.viewport.setAttribute('class', 'itree-fan-viewport');
    this.svg.appendChild(this.viewport);

    this.setupEvents();

    this.onResize = () => {
      window.clearTimeout(this.resizeTimer);
      this.resizeTimer = window.setTimeout(() => {
        if (this.svg.clientWidth) {
          this.refit();
        }
      }, 250);
    };
    window.addEventListener('resize', this.onResize);
  }

  dispose() {
    window.removeEventListener('resize', this.onResize);
    window.clearTimeout(this.resizeTimer);
  }

  // ── Interacción: pan (umbral 6px), pinch, rueda, doble click, taps ──
  setupEvents() {
    const pointers = new Map();
    let moved = false;
    let start = null;
    let origin = null;
    let pinch = null;

    this.svg.addEventListener('pointerdown', (e) => {
      if (e.pointerType === 'mouse' && e.button !== 0) {
        return;
      }
      e.preventDefault();
      pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
      try {
        this.svg.setPointerCapture(e.pointerId);
      } catch (err) {
        // puntero sintético: el pan funciona igual, solo sin captura.
      }
      if (pointers.size === 2) {
        const [a, b] = [...pointers.values()];
        pinch = { dist: Math.hypot(a.x - b.x, a.y - b.y) || 1, scale: this.scale };
        moved = true;
        return;
      }
      moved = false;
      start = { x: e.clientX, y: e.clientY };
      origin = { x: this.panX, y: this.panY };
    });

    this.svg.addEventListener('pointermove', (e) => {
      if (!pointers.has(e.pointerId)) {
        return;
      }
      pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
      if (pinch && pointers.size === 2) {
        const [a, b] = [...pointers.values()];
        const dist = Math.hypot(a.x - b.x, a.y - b.y) || 1;
        this.scale = Math.min(MAX_SCALE, Math.max(MIN_SCALE, pinch.scale * (dist / pinch.dist)));
        this.updateTransform();
        return;
      }
      if (!start) {
        return;
      }
      const dx = e.clientX - start.x;
      const dy = e.clientY - start.y;
      if (!moved && Math.hypot(dx, dy) < 6) {
        return;
      }
      moved = true;
      // El pan vive en unidades de usuario del viewBox, no en píxeles.
      const upp = this.userPerPixel();
      this.panX = origin.x + dx * upp;
      this.panY = origin.y + dy * upp;
      this.updateTransform();
    });

    const endPointer = (e) => {
      const wasTap = pointers.has(e.pointerId) && !moved && pointers.size === 1;
      pointers.delete(e.pointerId);
      if (pointers.size < 2) {
        pinch = null;
      }
      if (pointers.size === 0) {
        start = null;
      }
      if (wasTap) {
        this.handleTap(e.clientX, e.clientY);
      }
    };
    this.svg.addEventListener('pointerup', endPointer);
    this.svg.addEventListener('pointercancel', (e) => {
      pointers.delete(e.pointerId);
      pinch = null;
      start = null;
    });

    this.svg.addEventListener('wheel', (e) => {
      e.preventDefault();
      const factor = e.deltaY < 0 ? 1.15 : 1 / 1.15;
      this.zoomAt(e.clientX, e.clientY, factor);
    }, { passive: false });

    this.svg.addEventListener('dblclick', (e) => {
      e.preventDefault();
      this.zoomAt(e.clientX, e.clientY, 1.5);
    });

    this.svg.addEventListener('dragstart', (e) => e.preventDefault());
  }

  handleTap(clientX, clientY) {
    const el = document.elementFromPoint(clientX, clientY);
    const near = (sel) => (el && el.closest ? el.closest(sel) : null);
    // Flecha de expansión parcial: cargar más ascendencia de esta línea.
    const expand = near('[data-fan-expand]');
    if (expand && this.onExpandLine) {
      this.onExpandLine(expand.getAttribute('data-fan-expand'));
      return;
    }
    // El icono de re-enraizar tiene prioridad sobre seleccionar el sector.
    const reroot = near('[data-fan-reroot]');
    if (reroot && this.onReroot) {
      this.onReroot(
        reroot.getAttribute('data-fan-reroot'),
        reroot.getAttribute('data-fan-label') || '',
      );
      return;
    }
    const add = near('[data-fan-add]');
    if (add && this.onAddParent) {
      this.onAddParent(
        add.getAttribute('data-fan-child'),
        add.getAttribute('data-fan-kind'),
        add.getAttribute('data-fan-child-label') || '',
      );
      return;
    }
    const sector = near('[data-fan-xref]');
    if (sector && this.onSelect) {
      this.onSelect(sector.getAttribute('data-fan-xref'), sector.getAttribute('data-fan-label') || '');
      return;
    }
    if (near('.itree-fan-center-group') && this.onCenterTap) {
      this.onCenterTap();
    }
  }

  /**
   * Punto de pantalla → coordenadas de USUARIO del svg (el sistema del
   * viewBox, sin el transform del viewport). El pan/zoom vive en esas
   * unidades: operar con píxeles de pantalla hacía saltar el plano.
   */
  screenToUser(clientX, clientY) {
    const ctm = this.svg.getScreenCTM();
    if (!ctm) {
      return { x: clientX, y: clientY };
    }
    const pt = new DOMPoint(clientX, clientY).matrixTransform(ctm.inverse());
    return { x: pt.x, y: pt.y };
  }

  /** Factor px de pantalla → unidades de usuario (escala del viewBox). */
  userPerPixel() {
    const ctm = this.svg.getScreenCTM();
    return ctm && ctm.a ? 1 / ctm.a : 1;
  }

  zoomAt(clientX, clientY, factor) {
    const u = this.screenToUser(clientX, clientY);
    const s1 = this.scale;
    const s2 = Math.min(MAX_SCALE, Math.max(MIN_SCALE, s1 * factor));
    this.panX = u.x - (u.x - this.panX) * (s2 / s1);
    this.panY = u.y - (u.y - this.panY) * (s2 / s1);
    this.scale = s2;
    this.updateTransform();
  }

  zoomIn() {
    const rect = this.svg.getBoundingClientRect();
    this.zoomAt(rect.left + rect.width / 2, rect.top + rect.height / 2, 1.25);
  }

  zoomOut() {
    const rect = this.svg.getBoundingClientRect();
    this.zoomAt(rect.left + rect.width / 2, rect.top + rect.height / 2, 1 / 1.25);
  }

  panBy(dx, dy) {
    const upp = this.userPerPixel();
    this.panX += dx * upp;
    this.panY += dy * upp;
    this.updateTransform();
  }

  refit() {
    this.scale = 1;
    this.panX = 0;
    this.panY = 0;
    this.updateTransform();
  }

  updateTransform() {
    this.viewport.setAttribute(
      'transform',
      `translate(${this.panX} ${this.panY}) scale(${this.scale})`,
    );
  }

  setFontScale(f) {
    this.config.fontScale = f || 1;
    if (this.model) {
      this.render(this.model);
    }
  }

  setSelectedXref(xref) {
    this.selectedXref = xref;
    this.svg.querySelectorAll('.itree-fan-sector--selected')
      .forEach((s) => s.classList.remove('itree-fan-sector--selected'));
    if (xref) {
      this.svg.querySelectorAll(`[data-fan-xref="${CSS.escape(xref)}"]`)
        .forEach((s) => s.classList.add('itree-fan-sector--selected'));
    }
  }

  buildExportSvg(cssText) {
    return buildExportSvgFrom(this.svg, cssText, {
      unselect: ['itree-fan-sector--selected'],
    });
  }

  // eslint-disable-next-line class-methods-use-this
  makeTitleText(text) {
    const titleEl = document.createElementNS(SVG_NS, 'title');
    titleEl.textContent = text;
    return titleEl;
  }

  // ── Geometría ────────────────────────────────────────────────────
  // eslint-disable-next-line class-methods-use-this
  sectorAngles(ahn) {
    const g = Math.floor(Math.log2(ahn));
    const i = ahn - 2 ** g;
    const delta = 180 / 2 ** g;
    return { g, a0: 180 - (i + 1) * delta, a1: 180 - i * delta };
  }

  // eslint-disable-next-line class-methods-use-this
  sectorPath(a0, a1, ri, ro) {
    const p1 = P(a0, ro);
    const p2 = P(a1, ro);
    const p3 = P(a1, ri);
    const p4 = P(a0, ri);
    return [
      `M ${p1[0]} ${p1[1]}`,
      `A ${ro} ${ro} 0 0 0 ${p2[0]} ${p2[1]}`,
      `L ${p3[0]} ${p3[1]}`,
      `A ${ri} ${ri} 0 0 1 ${p4[0]} ${p4[1]}`,
      'Z',
    ].join(' ');
  }

  // Path para texto curvado: recorrido de a1 a a0 (izquierda→derecha en
  // pantalla) para que el texto quede de pie en el semicírculo superior.
  // eslint-disable-next-line class-methods-use-this
  textArcPath(a0, a1, r) {
    const q1 = P(a1, r);
    const q2 = P(a0, r);
    return `M ${q1[0]} ${q1[1]} A ${r} ${r} 0 0 1 ${q2[0]} ${q2[1]}`;
  }

  // Recorte estimado sin medición DOM (los anillos exteriores suman miles de
  // textos; getComputedTextLength ahí provocaría reflows masivos).
  // eslint-disable-next-line class-methods-use-this
  fitLabel(label, maxLen, fs) {
    const maxChars = Math.max(3, Math.floor(maxLen / (0.58 * fs)));
    if ((label || '').length <= maxChars) {
      return label || '';
    }
    return `${label.slice(0, maxChars - 1)}…`;
  }

  render(model) {
    this.model = model;
    this.defs.innerHTML = '';
    this.viewport.innerHTML = '';
    const fscale = this.config.fontScale || 1;

    // Generación efectiva más profunda con contenido (slot o hueco).
    let deepest = 1;
    model.slots.forEach((_, ahn) => {
      deepest = Math.max(deepest, Math.floor(Math.log2(ahn)));
    });
    model.addable.forEach((_, ahn) => {
      deepest = Math.max(deepest, Math.floor(Math.log2(ahn)));
    });
    const G = Math.max(1, Math.min(model.maxGen, deepest));
    const rMax = rOut(G);

    this.svg.setAttribute('viewBox', [
      -(rMax + MARGIN),
      -(rMax + MARGIN),
      2 * (rMax + MARGIN),
      rMax + MARGIN + R0 + LEG_H + MARGIN,
    ].join(' '));
    this.svg.setAttribute('preserveAspectRatio', 'xMidYMid meet');
    this.svg.setAttribute('role', 'group');
    this.svg.setAttribute('aria-label', t('fanView'));

    // Sectores por generación ascendente (los interiores debajo).
    const ahns = [...model.slots.keys()].filter((a) => a > 1).sort((x, y) => x - y);
    ahns.forEach((ahn) => this.drawSector(ahn, model.slots.get(ahn), fscale));
    [...model.addable.keys()].sort((x, y) => x - y)
      .forEach((ahn) => this.drawAddSector(ahn, model.addable.get(ahn), fscale));

    this.drawCenter(model.slots.get(1), fscale);
    this.drawLegend(model.legend, rMax, fscale);

    if (this.selectedXref) {
      this.setSelectedXref(this.selectedXref);
    }
  }

  drawSector(ahn, ref, fscale) {
    const { g, a0, a1 } = this.sectorAngles(ahn);
    const ri = rIn(g);
    const ro = rOut(g);
    const sec = document.createElementNS(SVG_NS, 'g');

    const path = document.createElementNS(SVG_NS, 'path');
    const lineage = lineageOf(ahn);
    const cls = ['itree-fan-sector', `itree-fan-sector--${lineage}`];
    if (ref.limited) {
      cls.push('itree-fan-sector--limited');
    }
    path.setAttribute('class', cls.join(' '));
    path.setAttribute('d', this.sectorPath(a0, a1, ri, ro));
    // MyHeritage oscurece el color del linaje al alejarse de la raíz.
    const base = BASE_COLORS[lineage];
    if (base) {
      const factor = g >= 2 ? Math.max(0.55, 1 - (g - 2) * 0.07) : 1;
      path.style.fill = shadeHex(base, factor);
    }
    sec.appendChild(path);
    sec.setAttribute('data-fan-xref', ref.xref);
    sec.setAttribute('data-fan-ahn', String(ahn));
    sec.setAttribute('data-fan-label', ref.label || '');

    const title = document.createElementNS(SVG_NS, 'title');
    title.textContent = ref.lifespan ? `${ref.label} (${ref.lifespan})` : ref.label;
    sec.appendChild(title);

    const fs = (FS[g] || 9) * fscale;
    // MyHeritage curva solo padres/abuelos/bisabuelos; después, radial. El
    // nombre completo (con apellidos) va siempre y se recorta si no cabe.
    if (g <= 3) {
      this.drawTangentialText(sec, ahn, a0, a1, ri, g, ref, fs);
    } else {
      this.drawRadialText(sec, a0, a1, ri, ro, g, ref, fs);
    }

    // Flecha de expansión parcial en el borde exterior: esta línea tiene más
    // ascendencia registrada — click = cargar 3 generaciones solo aquí.
    if (this.model && this.model.expandable && this.model.expandable.has(ahn)
      && this.onExpandLine) {
      const mid = (a0 + a1) / 2;
      const pos = P(mid, ro + 13);
      const ex = document.createElementNS(SVG_NS, 'g');
      ex.setAttribute('class', 'itree-fan-expand');
      ex.setAttribute('data-fan-expand', ref.xref);
      const bgc = document.createElementNS(SVG_NS, 'circle');
      bgc.setAttribute('class', 'itree-fan-expand__bg');
      bgc.setAttribute('cx', String(pos[0]));
      bgc.setAttribute('cy', String(pos[1]));
      bgc.setAttribute('r', '10');
      ex.appendChild(bgc);
      // Chevron apuntando hacia fuera (en el ángulo del sector).
      const ico = document.createElementNS(SVG_NS, 'path');
      ico.setAttribute('class', 'itree-fan-expand__icon');
      ico.setAttribute('d', `M ${pos[0] - 3.4} ${pos[1] + 1.8} L ${pos[0]} ${pos[1] - 2.6} L ${pos[0] + 3.4} ${pos[1] + 1.8}`);
      const outAngle = 90 - mid;
      ico.setAttribute('transform', `rotate(${outAngle} ${pos[0]} ${pos[1]})`);
      ex.appendChild(ico);
      ex.appendChild(this.makeTitleText(t('expandBranch')));
      sec.appendChild(ex);
    }

    // Icono de re-enraizado por sector (aparece al pasar el ratón, como en
    // MyHeritage); en anillos finos no cabe.
    if (g <= 6 && this.onReroot) {
      const mid = (a0 + a1) / 2;
      const pos = P(mid, ro - 16);
      const re = document.createElementNS(SVG_NS, 'g');
      re.setAttribute('class', 'itree-fan-reroot');
      re.setAttribute('data-fan-reroot', ref.xref);
      re.setAttribute('data-fan-label', ref.label || '');
      const bgc = document.createElementNS(SVG_NS, 'circle');
      bgc.setAttribute('class', 'itree-fan-reroot__bg');
      bgc.setAttribute('cx', String(pos[0]));
      bgc.setAttribute('cy', String(pos[1]));
      bgc.setAttribute('r', '11');
      re.appendChild(bgc);
      const ico = document.createElementNS(SVG_NS, 'path');
      ico.setAttribute('class', 'itree-fan-reroot__icon');
      ico.setAttribute('d', [
        `M ${pos[0] - 6} ${pos[1] + 3.5} A 6 6 0 0 1 ${pos[0] + 6} ${pos[1] + 3.5}`,
        `M ${pos[0]} ${pos[1] + 3.5} L ${pos[0]} ${pos[1] - 4}`,
        `M ${pos[0]} ${pos[1] + 3.5} L ${pos[0] - 4.6} ${pos[1] - 2.4}`,
        `M ${pos[0]} ${pos[1] + 3.5} L ${pos[0] + 4.6} ${pos[1] - 2.4}`,
      ].join(' '));
      re.appendChild(ico);
      const reTitle = document.createElementNS(SVG_NS, 'title');
      reTitle.textContent = t('fanRerootHere');
      re.appendChild(reTitle);
      sec.appendChild(re);
    }
    this.viewport.appendChild(sec);
  }

  drawTangentialText(sec, ahn, a0, a1, ri, g, ref, fs) {
    const arcLen = ((a1 - a0) * Math.PI) / 180;
    const lines = [
      {
        key: 'n', r: ri + 0.6 * RING_W[g], text: ref.label, cls: 'itree-fan-name',
      },
    ];
    if (ref.lifespan) {
      lines.push({
        key: 'd', r: ri + 0.3 * RING_W[g], text: ref.lifespan, cls: 'itree-fan-dates',
      });
    }
    lines.forEach((ln) => {
      const id = `itree-fanarc-${ahn}-${ln.key}`;
      const arc = document.createElementNS(SVG_NS, 'path');
      arc.setAttribute('id', id);
      arc.setAttribute('d', this.textArcPath(a0, a1, ln.r));
      arc.setAttribute('fill', 'none');
      this.defs.appendChild(arc);

      const size = ln.key === 'd' ? fs * 0.85 : fs;
      const text = document.createElementNS(SVG_NS, 'text');
      text.setAttribute('class', ln.cls);
      text.style.fontSize = `${size}px`;
      const tp = document.createElementNS(SVG_NS, 'textPath');
      tp.setAttribute('href', `#${id}`);
      tp.setAttribute('startOffset', '50%');
      tp.setAttribute('text-anchor', 'middle');
      tp.textContent = this.fitLabel(ln.text, arcLen * ln.r - 10, size);
      text.appendChild(tp);
      sec.appendChild(text);
    });
  }

  drawRadialText(sec, a0, a1, ri, ro, g, ref, fs) {
    const mid = (a0 + a1) / 2;
    const maxLen = RING_W[g] - 10;
    const twoLines = g <= 6 && ref.lifespan;
    // desplazamiento angular perpendicular al radio para separar 2 líneas
    const deltaDeg = ((0.75 * fs) / ri) * (180 / Math.PI);

    const lineDefs = twoLines
      ? [
        { ang: mid + deltaDeg / 2, text: ref.label, cls: 'itree-fan-name' },
        {
          ang: mid - deltaDeg / 2, text: ref.lifespan, cls: 'itree-fan-dates', small: true,
        },
      ]
      : [{ ang: mid, text: ref.label, cls: 'itree-fan-name' }];

    lineDefs.forEach((ln) => {
      const size = ln.small ? fs * 0.85 : fs;
      let pos;
      let rot;
      if (ln.ang <= 90) {
        pos = P(ln.ang, ri + 5);
        rot = -ln.ang;
      } else {
        pos = P(ln.ang, ro - 5);
        rot = 180 - ln.ang;
      }
      const text = document.createElementNS(SVG_NS, 'text');
      text.setAttribute('class', ln.cls);
      text.setAttribute('x', String(pos[0]));
      text.setAttribute('y', String(pos[1]));
      text.setAttribute('transform', `rotate(${rot} ${pos[0]} ${pos[1]})`);
      text.setAttribute('text-anchor', 'start');
      text.setAttribute('dominant-baseline', 'middle');
      text.style.fontSize = `${size}px`;
      text.textContent = this.fitLabel(ln.text, maxLen, size);
      sec.appendChild(text);
    });
  }

  drawAddSector(ahn, ref, fscale) {
    const { g, a0, a1 } = this.sectorAngles(ahn);
    const ri = rIn(g);
    const ro = rOut(g);
    const sec = document.createElementNS(SVG_NS, 'g');
    const clickable = !!this.onAddParent;

    const path = document.createElementNS(SVG_NS, 'path');
    path.setAttribute('class', clickable ? 'itree-fan-sector itree-fan-sector--add' : 'itree-fan-sector itree-fan-sector--empty');
    path.setAttribute('d', this.sectorPath(a0, a1, ri, ro));
    sec.appendChild(path);

    if (clickable) {
      sec.setAttribute('data-fan-add', '1');
      sec.setAttribute('data-fan-child', ref.childXref);
      sec.setAttribute('data-fan-kind', ref.kind);
      sec.setAttribute('data-fan-child-label', ref.childLabel || '');
      const title = document.createElementNS(SVG_NS, 'title');
      const roleTxt = ref.kind === 'father' ? t('addFather') : t('addMother');
      title.textContent = `${roleTxt} — ${ref.childLabel || ''}`;
      sec.appendChild(title);

      const mid = (a0 + a1) / 2;
      const rc = (ri + ro) / 2;
      const pos = P(mid, rc);
      const fs = (FS[g] || 9) * fscale;
      const plus = document.createElementNS(SVG_NS, 'text');
      plus.setAttribute('class', 'itree-fan-add-plus');
      plus.setAttribute('x', String(pos[0]));
      plus.setAttribute('y', String(pos[1]));
      plus.setAttribute('text-anchor', 'middle');
      plus.setAttribute('dominant-baseline', 'middle');
      plus.style.fontSize = `${fs + 4}px`;
      plus.textContent = g >= 7 ? '+' : `+ ${t('addMissing')}`;
      sec.appendChild(plus);
    }
    this.viewport.appendChild(sec);
  }

  drawCenter(ref, fscale) {
    if (!ref) {
      return;
    }
    const g = document.createElementNS(SVG_NS, 'g');
    g.setAttribute('class', 'itree-fan-center-group');
    const disc = document.createElementNS(SVG_NS, 'circle');
    disc.setAttribute('class', 'itree-fan-center');
    disc.setAttribute('r', String(R0));
    g.appendChild(disc);

    // Solo la raíz lleva retrato (como MyHeritage): círculo arriba del disco.
    const rPhoto = 26;
    let textTop = -10;
    if (ref.thumbnail) {
      const clip = document.createElementNS(SVG_NS, 'clipPath');
      clip.setAttribute('id', 'itree-fan-rootclip');
      const cc = document.createElementNS(SVG_NS, 'circle');
      cc.setAttribute('cx', '0');
      cc.setAttribute('cy', String(-R0 + rPhoto + 10));
      cc.setAttribute('r', String(rPhoto));
      clip.appendChild(cc);
      this.defs.appendChild(clip);
      const img = document.createElementNS(SVG_NS, 'image');
      img.setAttribute('href', ref.thumbnail);
      img.setAttribute('x', String(-rPhoto));
      img.setAttribute('y', String(-R0 + 10));
      img.setAttribute('width', String(rPhoto * 2));
      img.setAttribute('height', String(rPhoto * 2));
      img.setAttribute('preserveAspectRatio', 'xMidYMid slice');
      img.setAttribute('clip-path', 'url(#itree-fan-rootclip)');
      g.appendChild(img);
      const ring = document.createElementNS(SVG_NS, 'circle');
      ring.setAttribute('class', 'itree-fan-center-ring');
      ring.setAttribute('cx', '0');
      ring.setAttribute('cy', String(-R0 + rPhoto + 10));
      ring.setAttribute('r', String(rPhoto));
      g.appendChild(ring);
      textTop = 14;
    }

    // nombre envuelto a máx. 2 líneas (~14 chars/línea)
    const words = (ref.label || '').split(' ');
    const lines = [''];
    words.forEach((w) => {
      if (`${lines[lines.length - 1]} ${w}`.trim().length > 14 && lines.length < 2) {
        lines.push('');
      }
      lines[lines.length - 1] = `${lines[lines.length - 1]} ${w}`.trim();
    });
    const fs = FS.center * fscale;
    lines.forEach((ln, i) => {
      const text = document.createElementNS(SVG_NS, 'text');
      text.setAttribute('class', 'itree-fan-name');
      text.setAttribute('x', '0');
      text.setAttribute('y', String(textTop + i * (fs + 3)));
      text.setAttribute('text-anchor', 'middle');
      text.style.fontSize = `${fs}px`;
      text.textContent = this.fitLabel(ln, R0 * 1.8, fs);
      g.appendChild(text);
    });
    if (ref.lifespan) {
      const dates = document.createElementNS(SVG_NS, 'text');
      dates.setAttribute('class', 'itree-fan-dates');
      dates.setAttribute('x', '0');
      dates.setAttribute('y', String(textTop + lines.length * (fs + 3) + 4));
      dates.setAttribute('text-anchor', 'middle');
      dates.style.fontSize = `${fs * 0.8}px`;
      dates.textContent = ref.lifespan;
      g.appendChild(dates);
    }
    this.viewport.appendChild(g);
  }

  drawLegend(legend, rMax, fscale) {
    if (!legend || !legend.length) {
      return;
    }
    const g = document.createElementNS(SVG_NS, 'g');
    g.setAttribute('class', 'itree-fan-legend');
    const fs = 13 * fscale;
    const itemW = Math.min(rMax * 0.8, 240);
    const cols = 2;
    legend.forEach((item, i) => {
      const col = i % cols;
      const row = Math.floor(i / cols);
      const x = (col - 1) * itemW + 20;
      const y = R0 + 46 + row * (fs + 12);
      const sq = document.createElementNS(SVG_NS, 'rect');
      sq.setAttribute('class', `itree-fan-legend__sq itree-fan-sector--l${item.ahn}`);
      sq.setAttribute('x', String(x));
      sq.setAttribute('y', String(y - 11));
      sq.setAttribute('width', '14');
      sq.setAttribute('height', '14');
      sq.setAttribute('rx', '3');
      g.appendChild(sq);
      const text = document.createElementNS(SVG_NS, 'text');
      text.setAttribute('x', String(x + 20));
      text.setAttribute('y', String(y));
      text.style.fontSize = `${fs}px`;
      text.textContent = this.fitLabel(item.label || '', itemW - 30, fs);
      g.appendChild(text);
    });
    this.viewport.appendChild(g);
  }
}
