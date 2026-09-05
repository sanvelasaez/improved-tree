# CLAUDE.md — Improved Tree (repo fuente)

Módulo custom de webtrees 2.2.x que dibuja el árbol genealógico (SVG) como tab del individuo y como chart independiente.

Este directorio es la **fuente editable**. El código instalado es una copia compilada.
Para build/estructura/endpoint completos ver `README.md`.
Este archivo solo recoge lo **no evidente** para editar y probar cambios.

## Dónde se sirve (crítico)

El sitio en vivo (`http://localhost/myfamilytree`) lo sirve Docker **dentro de WSL** (distro `Ubuntu`) y carga el módulo desde `\\wsl.localhost\Ubuntu\home\svelascs\webtrees\webtree-docker\www\myfamilytree\modules_v4\improved-tree`, **no** desde este directorio fuente ni desde el `../myfamilytree` de Windows (solo copia de seguridad). `webpack.config.js` (target `webtrees`, el de `npm run dev`/`build`) escribe directamente en esa ruta UNC (constante `MODULES_DIR`, sobreescribible con `WEBTREES_MODULES_DIR`). Si el build falla con "no se puede acceder a la ruta", arranca la distro con `wsl -d Ubuntu`.

Verificado 2026-08-20 tras la migración:

- `npm run build` desde Windows funciona (~10 s) y escribe por UNC. **Webpack omite ficheros idénticos** (`compareBeforeEmit`): mtimes viejos en el destino NO significan fallo si el contenido no cambió.
- La URL "pelada" `http://localhost/myfamilytree/` devuelve **404 del propio webtrees** (fija cookies): navega siempre con `index.php?route=...`.
- La caché de webtrees (incluida la de grafo del módulo) vive en **tmpfs** del contenedor: se vacía al reiniciar `webapp_web`; regenerable, sin más efecto que una primera carga fría.
- Contenedores: `webapp_web` (:80), `webapp_db` (:3306), `webapp_pma` (:8080), compose en `Ubuntu:~/webtrees/webtree-docker/`.

## Editar y compilar

```bash
npm run build      # lint + webpack + copia PHP/views/JS/CSS al sitio servido
npm run dev        # igual, en watch (source map en .map aparte, no inline)
npm run release    # prevuelo build:dist + tag v<CUSTOM_VERSION> + push; CI publica la Release (instalación 1-comando)
```

- Solo cambios de **JS/CSS** (`src/js`, `src/scss`) → basta recompilar y recargar.
- Cambios de **PHP** (`*.php`, `resources/views/*.phtml`) → también se copian en el build.
- La salida compilada no existe en el repo fuente: webpack escribe `css/`/`js/` directamente en el `modules_v4` servido (o en `dist/`). Si aparecen `resources/js|css` locales, son restos — borrarlos.
- **Distribución**: el compilado nunca se sube a git (ni rama `dist`). `install.sh`/`install.ps1` descargan `releases/latest/download/improved-tree.{tar.gz,zip}`, que genera GitHub Actions al empujar un tag `v*` (`release.yml` exige que el tag coincida con `CUSTOM_VERSION`). Para probar los instaladores sin release: `IMPROVED_TREE_URL=<url http(s)>` apunta a un paquete alternativo (p. ej. `dist/` empaquetado con carpeta raíz `improved-tree/` y servido con `python -m http.server`; `file://` no funciona con wget ni PowerShell 7).

### El lint corre antes del webpack y rompe el build

`npm run build` ejecuta `eslint` (airbnb-base) primero. Fallos frecuentes:

- **CRLF**: el editor de Claude escribe saltos `CRLF` en Windows y airbnb exige `LF`. Tras editar JS: `npx eslint src/js/ --fix` antes de compilar.
- Reglas que rompen build (no solo avisan): `no-nested-ternary`, `class-methods-use-this` (métodos que no usan `this` → conviértelos o `// eslint-disable-next-line`).

## Probar en el navegador (Playwright MCP)

URL del tab:
```
http://localhost/myfamilytree/index.php?route=%2Fmyfamilytree%2Ftree%2Ftree1%2Findividual%2FX1%2FAna-Maria-Fulano-de-Tal#tab-_improved-tree_
```

Gotchas al verificar visualmente:

1. **Primera visita da "Cookie check" (HTTP 406)**: webtrees fija una cookie; vuelve a navegar una vez y carga.
2. **Cambiar solo el `#fragmento` NO recarga**: navegar a la misma URL que difiere solo en `#tab-...` no dispara reload. Tras recompilar, fuerza recarga real (`location.reload()`), no un `navigate` a la misma URL.
3. El tab es **AJAX**: el SVG se rellena al activarse el tab; espera ~1–2 s tras la recarga antes de capturar.
4. El asset se cachea por `hash=filemtime`; el build actualiza el mtime, así que una recarga real trae el bundle nuevo.
5. **Capturas** → guardarlas en `.playwright-mcp/` (pasar `filename: ".playwright-mcp/nombre.png"`). Está en `.gitignore`.
6. **`browser_resize` clava un viewport emulado que persiste tras recargas**: la ventana del navegador de pruebas queda "cortada" (la página ocupa una esquina y el resto se ve blanco). No es bug del shell ni caché — Ctrl+F5 no lo quita, y `Emulation.clearDeviceMetricsOverride` vía CDP tampoco (Playwright re-impone su override). **Al terminar cualquier prueba con viewport móvil/no estándar, SIEMPRE restaurar** con `browser_resize` al área de contenido de la ventana real: `window.outerWidth` × (`window.outerHeight` − ~84 de chrome), p. ej. 1920×948 con ventana maximizada a 1080p.

## Regla: compatible con cualquier tema

El módulo debe verse y funcionar igual con **cualquier tema** de webtrees activo. Nunca usar clases/etiquetas de estilo preexistentes (ni `.wt-*` ni del tema): solo clases propias `itree-*`. Los overlays (shell, popups, toasts) se montan como **hijos directos de `<body>`** — dentro del layout de un tema, cualquier ancestro con `transform`/`filter`/`contain` se convierte en containing block del `position: fixed` y encoge el shell. Por eso `mountShell` re-ancla el shell a `<body>` y `.itree-fs` lleva `width: 100vw; height: 100dvh` además de `inset: 0`.

## Diseño interno (lo no evidente)

- **Componentes**: `ImprovedTreeModule.php` (módulo: Block, Chart, Config, Custom, Global y Menu — ya **no** implementa Tab; el botón "abrir el árbol" de la ficha del individuo lo inyecta el JS sobre `#individual-tabs` — `improved-tree.js`, sección "Injected open-the-tree button" —, y `block.phtml` es el bloque de portada). `GraphBuilder.php` construye el grafo. `module.php` hace `require` explícito de las clases (webtrees no autocarga namespaces de terceros).
- **Endpoints AJAX** (todos GET salvo `postAdmin`): `Chart`, `Tree` (página completa), `Modal`, `Graph`, `Individual` (detalle del panel), `EditContext`, `Search`, `Admin`. Todos validan con `Validator` + `Auth::checkComponentAccess`.
- **GraphBuilder**: BFS por niveles intercalando ascendencia/descendencia hasta `limit` (deja `meta.truncated`). Ascendencia nunca expande `spouseFamilies()` de un ancestro (evita explosión hacia tíos). Implex: individuo alcanzado por 2+ caminos se marca `isImplex`, no se duplica. Generación: root 0, ascendientes +, descendientes −. La **privacidad se aplica al construir** (`canShow`/`canShowName` en `addNode`) — por eso la clave de caché del grafo incluye el nivel de acceso.
- **Seguridad**: `limit = min(pedido, maxNodesForUser(rol))` siempre en servidor; nunca se expone GEDCOM crudo.
- **Sesión PHP**: los endpoints read-only (`Graph`, `Individual`, `Search`) llaman `Session::save()` tras los checks para liberar el write-lock — sin esto, el prefetch en background serializa y bloquea las peticiones interactivas. NO liberarlo en `Modal`/`EditContext` (los formularios pueden escribir el token CSRF en sesión).
- **Cachés**: grafo y detalle se cachean en fichero por clave que incluye versión, árbol, acceso y `treeChangeStamp` (cualquier edición las retira). En cliente, `GRAPH_CACHE` (FIFO 24) + prefetch cancelable de los nodos visibles.

## Traducciones (lo no evidente; flujo completo en README)

- Fuente única por idioma: `resources/lang/xx.po` (gettext, inglés = msgid). `customTranslations()` lo carga con `Fisharebest\Localization\Translation`; se relee en cada request → **cambiar textos no requiere build**, solo `npm run i18n:deploy` (copia `resources/lang/` al sitio servido sin webpack).
- Los textos del JS (`t('clave')`) se resuelven vía `resources/lang/js-labels.json` (clave→inglés, empaquetado como fallback) + JSON `#itree-l10n` que inyecta `headContent()`. `jsLabels()` consulta el diccionario del `.po` **en crudo, nunca con `I18N::translate()`**: los placeholders estilo JS (`%1 of %2`) romperían su `sprintf`.
- **Nunca traducir en el `.po` msgids que ya traduce el core** (`close`, `save`, `Family tree`…): `customTranslations` se fusiona sobre el catálogo global y los sobreescribiría en todo el sitio. `npm run i18n:check` los lista como "untranslated" — es lo esperado.
- Tras editar código con strings nuevos: `npm run i18n` regenera el `.pot`. El parser de `.po` de webtrees exige UTF-8 **sin BOM** y una línea en blanco entre entradas; un `msgstr` vacío cae al inglés.

## Modelo de datos del render (para editar el aspecto)

El backend (`GraphBuilder.php`) entrega JSON; `src/js/TreeRenderer.js` lo dibuja. Campos disponibles por nodo que puede usar el renderer:

- `label`, `sex` (`M`/`F`/`U`), `lifespan` (ej. `"1850-1900"`, puede ser `null`), `thumbnail` (url o `null`), `isRoot`, `isImplex`, `limited`, `url`.
- Aristas: `edge.kind` = `SPOUSE` | `CHILD` | `PARENT` | `SIBLING` (distingue filiación de pareja).

Los estilos viven en `src/scss/improved-tree.scss` (clases `.itree-node`, `.itree-card`, `.itree-accent`, `.itree-edge--lineage/--spouse/--sibling`, `.itree-node--root/--implex`, `.itree-legend`).
