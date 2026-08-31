/**
 * Matemática pura del layout Pedigrí (sin estado, sin DOM): árbol binario de
 * ancestros a partir del grafo del backend y tidy layout clásico
 * izquierda→derecha (raíz en la columna 0, padre arriba, madre abajo).
 *
 * Cada «slot» es un ALIAS: el mismo xref puede ocupar varios slots (implex) y
 * se dibuja duplicado, como en un pedigrí de papel.
 */

/**
 * @returns {{ slots: Map<string, object>, rootKey: string }}
 * Slot = { key, node, depth, fatherKey|null, motherKey|null, hiddenCount,
 *          collapsed, hasMore, missingFather, missingMother }
 */
export function buildPedigreeTree(graph, pedCollapsed) {
  const byId = new Map((graph.nodes || []).map((n) => [n.id, n]));

  // Progenitores por hijo, en orden de llegada (aristas CHILD: from=hijo).
  const parentsOf = new Map();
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
    if (!child || !parent || !byId.has(parent) || !byId.has(child)) {
      return;
    }
    if (!parentsOf.has(child)) {
      parentsOf.set(child, []);
    }
    const list = parentsOf.get(child);
    if (!list.some((p) => p.xref === parent)) {
      list.push({ xref: parent, sex: byId.get(parent).sex });
    }
  });

  // Nº de ancestros cargados por encima de un xref (memo, para el badge del
  // estado contraído). Tope de seguridad ante datos corruptos con ciclos.
  const countMemo = new Map();
  const countAncestors = (xref, guard) => {
    if (countMemo.has(xref)) {
      return countMemo.get(xref);
    }
    if (guard.has(xref) || guard.size > 500) {
      return 0;
    }
    guard.add(xref);
    let n = 0;
    (parentsOf.get(xref) || []).slice(0, 2).forEach((p) => {
      n += 1 + countAncestors(p.xref, guard);
    });
    countMemo.set(xref, n);
    return n;
  };

  const slots = new Map();
  const aliasCount = new Map();
  const rootKey = `${graph.root}#0`;
  aliasCount.set(graph.root, 1);
  const queue = [{ xref: graph.root, key: rootKey, depth: 0 }];

  while (queue.length) {
    const s = queue.shift();
    const node = byId.get(s.xref);
    if (!node || s.depth > 32) {
      continue; // eslint-disable-line no-continue
    }
    const slot = {
      key: s.key,
      node,
      depth: s.depth,
      fatherKey: null,
      motherKey: null,
      hiddenCount: 0,
      collapsed: false,
      hasMore: false,
      missingFather: false,
      missingMother: false,
    };
    slots.set(s.key, slot);

    const raw = (parentsOf.get(s.xref) || []).slice(0, 2);
    if (pedCollapsed && pedCollapsed.has(s.key) && raw.length) {
      slot.collapsed = true;
      slot.hiddenCount = countAncestors(s.xref, new Set());
      continue; // eslint-disable-line no-continue
    }

    // Padre arriba: primer M al slot paterno; ambigüedad (mismo sexo/U) por
    // orden de llegada — el primero arriba, el segundo abajo.
    let father = raw.find((p) => p.sex === 'M') || null;
    let mother = raw.find((p) => p !== father && p.sex === 'F') || null;
    raw.forEach((p) => {
      if (p === father || p === mother) {
        return;
      }
      if (!father) {
        father = p;
      } else if (!mother) {
        mother = p;
      }
    });

    [['fatherKey', father], ['motherKey', mother]].forEach(([prop, p]) => {
      if (!p) {
        return;
      }
      const n = aliasCount.get(p.xref) || 0;
      aliasCount.set(p.xref, n + 1);
      const key = `${p.xref}#${n}`;
      slot[prop] = key;
      queue.push({ xref: p.xref, key, depth: s.depth + 1 });
    });

    // hasMore DERIVADO de noParents (verdad del registro): sin padres
    // cargados y el registro sí tiene familia de origen → queda por cargar.
    // Con ≥1 padre cargado, lo que falte es un hueco real (placeholder).
    slot.hasMore = !slot.fatherKey && !slot.motherKey && !node.noParents;
    slot.missingFather = !slot.fatherKey && Boolean(slot.motherKey || node.noParents);
    slot.missingMother = !slot.motherKey && Boolean(slot.fatherKey || node.noParents);
  }

  return { slots, rootKey };
}

/**
 * Posiciones {x, y} por aliasKey (convención de caja nodeSize: esquina
 * superior izquierda de la caja de 100px, como el resto del renderer).
 *
 * @returns {{ positions: Map<string, {x: number, y: number}> }}
 */
export function layoutPedigree(tree, config) {
  const colW = (config.cardW || 150) + 110;
  const rowH = (config.cardH || 152) + 28;
  const positions = new Map();
  let nextLeafRow = 0;

  const place = (slotKey) => {
    const slot = tree.slots.get(slotKey);
    if (!slot) {
      return nextLeafRow;
    }
    const f = slot.fatherKey ? place(slot.fatherKey) : null;
    const m = slot.motherKey ? place(slot.motherKey) : null;
    let row;
    if (f !== null && m !== null) {
      row = (f + m) / 2;
    } else if (f !== null) {
      row = f + 0.5;
    } else if (m !== null) {
      row = m - 0.5;
    } else {
      row = nextLeafRow;
      nextLeafRow += 1;
    }
    positions.set(slotKey, { x: slot.depth * colW, y: row * rowH });
    return row;
  };
  place(tree.rootKey);

  // Barrido por columna: gap mínimo rowH (cubre los medios-slots de padre
  // único, que el in-order no protege).
  const byCol = new Map();
  positions.forEach((pos, key) => {
    const col = Math.round(pos.x / colW);
    if (!byCol.has(col)) {
      byCol.set(col, []);
    }
    byCol.get(col).push({ key, pos });
  });
  byCol.forEach((items) => {
    items.sort((a, b) => positions.get(a.key).y - positions.get(b.key).y);
    for (let i = 1; i < items.length; i += 1) {
      const prev = positions.get(items[i - 1].key);
      const cur = positions.get(items[i].key);
      const min = prev.y + rowH;
      if (cur.y < min) {
        positions.set(items[i].key, { x: cur.x, y: min });
      }
    }
  });

  return { positions };
}
