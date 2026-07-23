# Arquitectura — Improved Tree

## Componentes

### `ImprovedTreeModule.php`

Implementa `ModuleCustomInterface`, `ModuleTabInterface`, `ModuleChartInterface`, `ModuleConfigInterface`.

- `getTabContent()` / `getChartAction()` — renderizan `tab.phtml` / `page.phtml`. `getChartAction()` usa `$this->viewResponse(...)`, por lo que hereda el layout/tema activo de webtrees (no es un documento HTML independiente).
- `getGraphAction()` — endpoint JSON. Valida `tree`/`xref` con `Validator`, exige `Auth::checkComponentAccess(...)`, resuelve parámetros con los valores por defecto de las preferencias del módulo, y aplica `limit = min(limit_pedido, maxNodesForUser($user))` — el límite por rol se aplica siempre en servidor, el cliente no puede saltárselo.
- `getAdminAction()` / `postAdminAction()` — panel de configuración (`$this->layout = 'layouts/administration'`). Persiste con `setPreference()` tras validar cada valor contra un allowlist/rango.
- Preferencias (`PREFERENCE_DEFAULTS`): `default_mode`, `default_ancestor_depth`, `default_descendant_depth`, `default_include_spouses`, `default_include_siblings`, `default_show_photos`, `default_show_dates`, `max_nodes_guest`, `max_nodes_user`, `max_nodes_admin`.

### `GraphBuilder.php`

Construye el grafo con **BFS por niveles, intercalando ascendencia y descendencia**: nivel 1 ascendente, nivel 1 descendente, nivel 2 ascendente, etc. Se detiene en cuanto se alcanza `limit`, dejando `meta.truncated = true` con conteos reales (`nodeCount`, `edgeCount`).

- Ascendencia (`expandAncestorLevel`): por cada individuo del frontier, recorre `childFamilies()->spouses()` (sus padres). Nunca expande los `spouseFamilies()` de un ancestro — evita explosión lateral hacia tíos/primos.
- Descendencia (`expandDescendantLevel`): por cada individuo, recorre `spouseFamilies()`; añade cónyuges (si `include_spouses`) a la misma generación y luego los hijos a `generación - 1`.
- Hermanos del root (`addSiblings`): solo si `include_siblings`, añadidos en generación 0 con arista `SIBLING`.
- **Implex**: un individuo alcanzado por más de un camino no se duplica ni se descarta — se marca `isImplex = true` en el nodo existente, y la arista de cada camino se añade igualmente (`addEdge` con id `from-to-kind`, así distintos tipos de relación entre el mismo par no colisionan).
- Generación: root = 0, ascendientes positivos, descendientes negativos.

### `NodePresenter.php`

Aplica privacidad por nodo, sobre el resultado de `GraphBuilder`:

- `!canShowName()` → `label = '?'`, sin lifespan ni thumbnail.
- `canShowName() && !canShow()` → nombre visible, resto oculto; se marca `limited = true`.
- `canShow()` → datos completos; `lifespan` se oculta si `show_dates` es falso; `thumbnail` solo si `show_photos` es verdadero.

### Frontend (`src/js/`)

- `improved-tree.js` — entry de webpack. Expone `window.ImprovedTree.init(graphUrl, svg)`, que crea un `TreeRenderer`, dispara la carga inicial y lo devuelve (las vistas usan el valor de retorno para enganchar los controles).
- `TreeRenderer.js` — clase única: `loadGraph()` (fetch + render), `renderGraph()` (posiciona por generación, dibuja aristas y nodos SVG, muestra el aviso de truncado), zoom por rueda, pan por arrastre (Pointer Events), `centerOnRoot()`.

### Vistas

- `tab.phtml` — embebida en la ficha de individuo, carga vía AJAX (`canLoadAjax()`).
- `page.phtml` — chart de página completa, con controles de profundidad/cónyuges/fotos y recarga en caliente.
- `admin.phtml` — formulario ligado a `$preferences` (las mismas claves que `PREFERENCE_DEFAULTS`).

Las tres usan `$module->assetUrl(...)` (no el helper global `asset()`) para que la URL del CSS/JS lleve el hash de caché del módulo.

## Build (patrón `kripton-webtrees-theme`)

Fuente editable en este repo; salida compilada y ligera en `modules_v4/improved-tree` (sin `node_modules/`, sin `src/`, sin webpack).

`webpack.config.js`: entry `src/js/improved-tree.js`; sass-loader compila `src/scss/`; `copy-webpack-plugin` copia `module.php`, `ImprovedTreeModule.php`, `GraphBuilder.php`, `NodePresenter.php` y `resources/views/` tal cual. Salida:

- `npm run dev` → `../webtrees/modules_v4/improved-tree/` (para probar en vivo).
- `npm run build` → `dist/resources/` (lint + producción, para empaquetar).

## Seguridad y privacidad

- `Auth::checkComponentAccess()` en el endpoint de grafo y en el chart — sin acceso al chart, sin datos.
- Límite de nodos aplicado en servidor según rol (`maxNodesForUser`), el parámetro `limit` del cliente nunca puede superarlo.
- Todo nodo pasa por `NodePresenter`, que consulta `canShow()`/`canShowName()` de webtrees — no se expone GEDCOM crudo ni datos de individuos privados.
- `module.php` hace `require` explícito de las tres clases PHP: webtrees carga los módulos con `include $filename` sobre `module.php` únicamente, sin autoload PSR-4 para namespaces de terceros.
