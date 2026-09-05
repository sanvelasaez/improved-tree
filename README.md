# Improved Tree

Módulo custom para webtrees 2.2.x: visualización interactiva de árbol genealógico (ancestros + descendientes) como chart independiente, con acceso directo desde la ficha de individuo, bloque de portada y panel de administración.

## Requisitos

- webtrees 2.2.x
- Node.js 20.19+ (solo para desarrollo/build; el módulo instalado no necesita Node)

## Instalación con un comando

Desde la **raíz de la instalación de webtrees** — descarga el módulo ya compilado (~130 KB), sin git, sin Node y sin build:

### Linux / macOS

```bash
curl -fsSL https://raw.githubusercontent.com/sanvelasaez/improved-tree/master/install.sh | sh
```

### Windows PowerShell

```powershell
iwr -useb https://raw.githubusercontent.com/sanvelasaez/improved-tree/master/install.ps1 | iex
```

### Sin instalador (un solo comando, sin comprobaciones; al actualizar no borra ficheros antiguos)

```bash
wget -qO- https://github.com/sanvelasaez/improved-tree/releases/latest/download/improved-tree.tar.gz | tar -xz -C modules_v4
```

Si lo ejecutas desde otro directorio, pasa la ruta de webtrees como argumento: `… | sh -s -- /var/www/webtrees` (en PowerShell: `& ([scriptblock]::Create((iwr -useb …/install.ps1))) 'C:\ruta\a\webtrees'`). Un segundo argumento fija la versión (`… 1.7.2`). Para **actualizar**, ejecuta el mismo comando otra vez: sustituye la carpeta del módulo; las preferencias viven en la base de datos.

**Sin terminal** (hosting compartido con FTP/cPanel): descarga [improved-tree.zip](https://github.com/sanvelasaez/improved-tree/releases/latest/download/improved-tree.zip) de la última release, descomprímelo y sube la carpeta `improved-tree` a `modules_v4/`.

Después, en webtrees:

1. Control Panel → Modules → All Modules → activar **Improved Tree** (chart, menú y botón en la ficha de individuo).
2. Opcional: en Control Panel → Modules → Improved Tree, ajustar profundidades por defecto, qué mostrar (cónyuges, hermanos, fotos, fechas) y los límites máximos de nodos por rol.

El compilado **no está en git**: lo genera GitHub Actions (`.github/workflows/release.yml`) y lo adjunta como assets (`improved-tree.tar.gz` / `.zip`) a cada [release](https://github.com/sanvelasaez/improved-tree/releases); los instaladores descargan `releases/latest` (o la versión indicada como segundo argumento). Para publicar una versión (mantenedor): sube `CUSTOM_VERSION` en `ImprovedTreeModule.php` — la única versión del proyecto (panel de webtrees + claves de caché) —, haz commit y ejecuta `npm run release`: comprueba que `master` está limpio y al día, pasa `build:dist` como prevuelo, crea el tag `vX.Y.Z` y lo empuja; CI rechaza el tag si no coincide con `CUSTOM_VERSION`.

## Desarrollo (proyecto compilable, estilo `kripton-webtrees-theme`)

Este repo es la fuente editable. `modules_v4/improved-tree` es la salida compilada — ligera, sin `node_modules/` ni herramientas de build.

```bash
npm install

# Watch: compila SCSS/JS y copia PHP+views+lang a $WEBTREES_MODULES_DIR/improved-tree/
# (por defecto el modules_v4 del sitio en WSL; ver webpack.config.js)
npm run dev

# Build para webtrees: lint + compila/copia a $WEBTREES_MODULES_DIR/improved-tree/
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
├── resources/views/            # page.phtml, admin.phtml, block.phtml, _tree-shell.phtml
├── resources/lang/             # es.po, improved-tree.pot, js-labels.json
├── src/
│   ├── js/                     # improved-tree.js (entry), TreeRenderer.js
│   └── scss/                   # improved-tree.scss
├── scripts/                    # i18n-extract.js, i18n-deploy.js, release.js
├── install.sh / install.ps1    # instaladores (descargan la última release)
├── .github/workflows/          # release.yml: build + GitHub Release en cada tag v*
└── webpack.config.js
```

La salida compilada (`css/`, `js/`) no vive en este repo: el build escribe directamente en `modules_v4/improved-tree/resources/`, y el paquete distribuible se genera con `build:dist` en `dist/` (en CI, para cada release).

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
