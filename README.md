# Improved Tree

Módulo custom para webtrees 2.2.x: visualización interactiva de árbol genealógico (ancestros + descendientes) como tab en la ficha de individuo y como chart independiente, con panel de administración.

## Requisitos

- webtrees 2.2.x
- Node.js 18+ (solo para desarrollo/build; el módulo instalado no necesita Node)

## Instalación con un comando

Desde la **raíz de la instalación de webtrees** — descarga el módulo ya compilado (~550 KB), sin git, sin Node y sin build:

```bash
# Linux / macOS
curl -fsSL https://raw.githubusercontent.com/sanvelasaez/improved-tree/master/install.sh | sh
```

```powershell
# Windows PowerShell
iwr -useb https://raw.githubusercontent.com/sanvelasaez/improved-tree/master/install.ps1 | iex
```

```bash
# Con wget (servidores sin curl): descarga el comprimido y lo extrae en modules_v4
mkdir -p modules_v4/improved-tree && wget -qO- https://github.com/sanvelasaez/improved-tree/archive/refs/heads/dist.tar.gz | tar -xz --strip-components=1 -C modules_v4/improved-tree
```

Si lo ejecutas desde otro directorio, pasa la ruta de webtrees como argumento: `… | sh -s -- /var/www/webtrees`. Para **actualizar**, ejecuta el mismo comando otra vez.

**Sin terminal** (hosting compartido con FTP/cPanel): descarga el zip con el módulo ya compilado — [improved-tree dist.zip](https://github.com/sanvelasaez/improved-tree/archive/refs/heads/dist.zip) — descomprime, renombra la carpeta `improved-tree-dist` a `improved-tree` y súbela a `modules_v4/`.

Después, en webtrees:

1. Control Panel → Modules → All Modules → activar **Improved Tree** para el tab de individuos y para el menú de charts.
2. Opcional: en Control Panel → Modules → Improved Tree, ajustar profundidades por defecto, qué mostrar (cónyuges, hermanos, fotos, fechas) y los límites máximos de nodos por rol.

El compilado vive en la rama [`dist`](https://github.com/sanvelasaez/improved-tree/tree/dist); para publicar una versión nueva (mantenedor): sube `CUSTOM_VERSION` en `ImprovedTreeModule.php` — la única versión del proyecto (panel de webtrees + claves de caché) — y ejecuta `npm run release` (build limpio + force-push de `dist/`).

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

La salida compilada (`css/`, `js/`) no vive en este repo: el build escribe directamente en `modules_v4/improved-tree/resources/`, y el paquete distribuible se genera con `build:dist` en `dist/`.

## Traducciones

El módulo sigue el estándar de los módulos custom de webtrees: un fichero gettext
`.po` por idioma en `resources/lang/`, cargado por `customTranslations()` con la
clase `Fisharebest\Localization\Translation` que webtrees trae de serie. El
**inglés es el idioma fuente** (los `msgid`) y no necesita fichero propio.

```
resources/lang/
├── improved-tree.pot   # plantilla (msgids extraídos de las fuentes) — no editar a mano
├── es.po               # traducción al español
└── js-labels.json      # clave JS → texto inglés (fuente única de los textos del bundle)
```

Los strings de PHP/vistas usan `I18N::translate('…')` como siempre. Los del
JavaScript usan `t('clave')`: la clave se resuelve contra `js-labels.json`
(inglés, empaquetado como fallback) y contra un JSON con las traducciones del
idioma de la página que `headContent()` inyecta desde **el mismo `.po`** — una
sola fuente de verdad por idioma. Meses y días del calendario salen de `Intl`
con el `lang` de la página: no se traducen.

### Añadir un idioma (sin tocar código)

1. Copia `resources/lang/improved-tree.pot` a `resources/lang/xx.po`
   (`fr.po`, `pt-BR.po`… — el tag regional cae a su base: `es-MX` usa `es.po`).
2. Tradúcelo con [Poedit](https://poedit.net/) o cualquier editor de texto
   (UTF-8 **sin BOM**; un `msgstr` vacío cae al inglés, no pasa nada por
   traducir a medias).
3. Colócalo en `resources/lang/` y publícalo: `npm run i18n:deploy` (solo copia,
   no compila) o cualquier build normal.

### Cambiar textos existentes

Edita el `.po` y ejecuta `npm run i18n:deploy`. El PHP relee el `.po` en cada
petición: recarga la página y listo, **sin compilar nada**.

### Añadir strings nuevos al código

- PHP/vista: `I18N::translate('New english text')`.
- JS: añade `"miClave": "New english text"` a `resources/lang/js-labels.json`
  y usa `t('miClave')` (esto sí requiere `npm run build`, como cualquier cambio de código).
- Regenera la plantilla y audita los catálogos:

```bash
npm run i18n         # reescribe improved-tree.pot desde las fuentes
npm run i18n:check   # además lista, por cada .po, faltantes y huérfanos
```

Nota: `i18n:check` lista como "untranslated" los msgids que ya traduce el core
de webtrees (`close`, `save`, `Family tree`…). Es deliberado: traducirlos en el
`.po` del módulo sobreescribiría el texto del core en todo el sitio.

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
