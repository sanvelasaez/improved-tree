# Improved Tree

Módulo custom para webtrees 2.2.x: visualización interactiva de árbol genealógico (ancestros + descendientes) como tab en la ficha de individuo y como chart independiente, con panel de administración.

## Requisitos

- webtrees 2.2.x
- Node.js 18+ (solo para desarrollo/build; el módulo instalado no necesita Node)

## Instalación en webtrees

1. Ejecutar el build (ver abajo) para generar los archivos en `../webtrees/modules_v4/improved-tree/`.
2. Control Panel → Modules → All Modules → activar **Improved Tree** para el tab de individuos y para el menú de charts.
3. Opcional: en Control Panel → Modules → Improved Tree, ajustar profundidades por defecto, qué mostrar (cónyuges, hermanos, fotos, fechas) y los límites máximos de nodos por rol.

## Desarrollo (proyecto compilable, estilo `kripton-webtrees-theme`)

Este repo es la fuente editable. `modules_v4/improved-tree` es la salida compilada — ligera, sin `node_modules/` ni herramientas de build.

```bash
npm install

# Watch: compila SCSS/JS y copia PHP+views a ../webtrees/modules_v4/improved-tree/
npm run dev

# Build para webtrees: lint + compila/copia a ../webtrees/modules_v4/improved-tree/
npm run build

# Build de paquete: lint + compila a dist/ (con los .php+views copiados)
npm run build:dist
```

Estructura fuente:

```
improved-tree/
├── module.php                  # entry point (require de las clases)
├── ImprovedTreeModule.php      # interfaces webtrees, rutas, preferencias
├── GraphBuilder.php            # construcción del grafo (BFS)
├── NodePresenter.php           # filtrado de privacidad
├── resources/views/            # tab.phtml, page.phtml, admin.phtml
├── src/
│   ├── js/                     # improved-tree.js (entry), TreeRenderer.js
│   └── scss/                   # improved-tree.scss
└── webpack.config.js
```

`resources/css/` y `resources/js/` contienen la última salida compilada (se sobreescriben en cada build, no son fuente).

## Endpoint de datos

```
GET /module/improved-tree/Graph?tree={name}&xref={xref}&context=tab|chart&...
```

Parámetros: `ancestor_depth`, `descendant_depth`, `include_spouses`, `include_siblings`, `show_photos`, `show_dates`, `limit` (recortado siempre al máximo configurado para el rol del usuario).

Devuelve JSON `{ root, layout, nodes, edges, meta: { truncated, limit, nodeCount, edgeCount } }`, ya filtrado por privacidad (`canShow`/`canShowName`).

## Estado

Implementado: layout vertical, BFS por niveles con recorte por límite de nodos y marca de implex (`isImplex`), zoom + pan + centrar + minimapa, export PNG/SVG/imprimir, expansión/colapso de ramas, búsqueda con autocompletado, historial atrás/adelante, panel lateral de detalles con línea de tiempo, edición en el propio árbol (añadir/enlazar/quitar familiares, editor de individuo), cónyuges fantasma "Desconocido", caché de grafos en servidor y cliente, indicador de árbol truncado, panel admin con preferencias persistidas, límites de nodos por rol (visitante/usuario/admin).

No implementado (fuera de alcance v1): otros layouts (radial, ancestros/descendientes-only).

El diseño interno no evidente está documentado en `CLAUDE.md`.
