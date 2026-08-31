/**
 * Serializa un <svg> vivo como SVG autónomo enmarcado por su viewBox: limpia
 * la interfaz (selectores en opts.strip / clases en opts.unselect), incrusta
 * el CSS y un fondo sólido, y convierte cada <image> a data: URI (un SVG
 * cargado como <img> tiene prohibido pedir recursos externos). Compartido por
 * el árbol y el abanico. Devuelve Promise<{svg, width, height}> o null.
 */
const SVG_NS = 'http://www.w3.org/2000/svg';

export default function buildExportSvgFrom(svgEl, cssText, opts = {}) {
  const vb = svgEl.getAttribute('viewBox');
  if (!vb) {
    return null;
  }
  const parts = vb.split(/\s+/).map(Number);
  const [minX, minY, width, height] = parts;

  const clone = svgEl.cloneNode(true);
  clone.removeAttribute('style');
  clone.setAttribute('xmlns', SVG_NS);
  clone.setAttribute('xmlns:xlink', 'http://www.w3.org/1999/xlink');
  clone.setAttribute('width', String(width));
  clone.setAttribute('height', String(height));

  (opts.strip || []).forEach((sel) => {
    clone.querySelectorAll(sel).forEach((el) => el.remove());
  });
  (opts.unselect || []).forEach((cls) => {
    clone.querySelectorAll(`.${cls}`).forEach((el) => el.classList.remove(cls));
  });

  const bg = document.createElementNS(SVG_NS, 'rect');
  bg.setAttribute('x', String(minX));
  bg.setAttribute('y', String(minY));
  bg.setAttribute('width', String(width));
  bg.setAttribute('height', String(height));
  bg.setAttribute('fill', opts.background || '#f4f1ea');
  clone.insertBefore(bg, clone.firstChild);

  if (cssText) {
    const style = document.createElementNS(SVG_NS, 'style');
    style.textContent = cssText;
    clone.insertBefore(style, clone.firstChild);
  }

  const images = [...clone.querySelectorAll('image')];
  const embeds = images.map((img) => {
    const href = img.getAttribute('href') || img.getAttribute('xlink:href') || '';
    if (!href || href.startsWith('data:')) {
      return Promise.resolve();
    }
    return fetch(href, { credentials: 'same-origin' })
      .then((r) => (r.ok ? r.blob() : null))
      .then((blob) => new Promise((resolve) => {
        if (!blob) {
          resolve();
          return;
        }
        const reader = new FileReader();
        reader.onload = () => {
          img.setAttribute('href', reader.result);
          resolve();
        };
        reader.onerror = () => resolve();
        reader.readAsDataURL(blob);
      }))
      .catch(() => {});
  });

  return Promise.all(embeds).then(() => {
    const xml = new XMLSerializer().serializeToString(clone);
    return { svg: `<?xml version="1.0" encoding="UTF-8"?>\n${xml}`, width, height };
  });
}
