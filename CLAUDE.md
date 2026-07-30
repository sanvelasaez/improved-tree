# CLAUDE.md — Improved Tree (repo fuente)

Módulo custom de webtrees 2.2.x que dibuja el árbol genealógico (SVG) como tab del individuo y como chart independiente.

Este directorio es la **fuente editable**. El código instalado es una copia compilada.
Para build/estructura/endpoint completos ver `README.md`; para diseño interno ver `ARCHITECTURE.md`.
Este archivo solo recoge lo **no evidente** para editar y probar cambios.

## Dónde se sirve (crítico)

El sitio en vivo (`http://localhost/myfamilytree`) se sirve desde `../myfamilytree/modules_v4/improved-tree`, **no** desde `../webtrees/...`. `webpack.config.js` (target `webtrees`, el de `npm run dev`/`build`) copia ahí. Si editas la ruta, mantenla apuntando a `myfamilytree` o los cambios no se verán.

## Editar y compilar

```bash
npm run build      # lint + webpack + copia PHP/views/JS/CSS al sitio servido
npm run dev        # igual, en watch
```

- Solo cambios de **JS/CSS** (`src/js`, `src/scss`) → basta recompilar y recargar.
- Cambios de **PHP** (`*.php`, `resources/views/*.phtml`) → también se copian en el build.
- `resources/css` y `resources/js` del repo son salida compilada; **no editar a mano**.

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

## Modelo de datos del render (para editar el aspecto)

El backend (`GraphBuilder.php`) entrega JSON; `src/js/TreeRenderer.js` lo dibuja. Campos disponibles por nodo que puede usar el renderer:

- `label`, `sex` (`M`/`F`/`U`), `lifespan` (ej. `"1850-1900"`, puede ser `null`), `thumbnail` (url o `null`), `isRoot`, `isImplex`, `limited`, `url`.
- Aristas: `edge.kind` = `SPOUSE` | `CHILD` | `PARENT` | `SIBLING` (distingue filiación de pareja).

Los estilos viven en `src/scss/improved-tree.scss` (clases `.itree-node`, `.itree-card`, `.itree-accent`, `.itree-edge--lineage/--spouse/--sibling`, `.itree-node--root/--implex`, `.itree-legend`).
