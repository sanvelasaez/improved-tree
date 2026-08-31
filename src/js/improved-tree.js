/**
 * Improved Tree Module - Main Entry Point
 * Webpack entry point for all JavaScript and CSS
 */

import '../scss/improved-tree.scss';
import TreeRenderer from './TreeRenderer';
import t from './i18n';
import EditService from './edit/EditService';
import ToastCenter from './edit/ToastCenter';
import FormPopup, { closeAllPopups } from './edit/FormPopup';
import FanRenderer, { buildFanModel } from './FanRenderer';
import createOperations from './edit/operations';
import createAdvancedEdit from './edit/advancedEdit';
import { inlineFactEditor } from './edit/forms';
import mountPersonSearch from './edit/PersonSearch';

const NOOP = () => {};

// Inline icons for the relation-popover rows (pencil / accept / cancel),
// built through the DOM API — same pattern as ToastCenter's state icons.
const menuIcon = (paths, strokeWidth) => {
  const NS = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(NS, 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('width', '14');
  svg.setAttribute('height', '14');
  svg.setAttribute('fill', 'none');
  svg.setAttribute('stroke', 'currentColor');
  svg.setAttribute('stroke-width', String(strokeWidth || 2));
  svg.setAttribute('stroke-linecap', 'round');
  svg.setAttribute('stroke-linejoin', 'round');
  svg.setAttribute('aria-hidden', 'true');
  paths.forEach((d) => {
    const p = document.createElementNS(NS, 'path');
    p.setAttribute('d', d);
    svg.appendChild(p);
  });
  return svg;
};
const PENCIL_PATHS = ['M12 20h9', 'M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4Z'];
const CHECK_PATHS = ['M5 13l4 4L19 7'];
const CROSS_PATHS = ['M6 6l12 12M18 6L6 18'];
const PLUS_PATHS = ['M12 5v14', 'M5 12h14'];

// ────────────────────────────────────────────────────────────────
//  Edit infrastructure (singletons shared by overlay and standalone)
// ────────────────────────────────────────────────────────────────

const editService = new EditService();
const toastCenter = new ToastCenter();
const formPopup = new FormPopup();

// One toast per operation: created on queue, resolved on settle. The refresh
// orchestrator (F3) subscribes to the same events independently.
editService.addEventListener('op:queued', (event) => {
  const { opId, op } = event.detail;
  toastCenter.show({ id: opId, text: op.label || t('working'), state: 'loading' });
});

// "Approve" action for pending toasts — only when the shell grants moderation
// and the settled response revealed the record's accept endpoint. The shell's
// dataset is read lazily so the toast survives a shell remount.
function approveActions(op, result) {
  const shellEl = document.getElementById('itree-fs');
  if (!shellEl || !result.acceptXref || !shellEl.dataset.canModerate) {
    return [];
  }
  const template = shellEl.dataset.acceptUrlTemplate || '';
  if (!template) {
    return [];
  }
  return [{
    label: t('approve'),
    onClick: (toastId) => {
      toastCenter.dismiss(toastId);
      editService.submit({
        label: t('approving'),
        url: template.replace('XREFPLACEHOLDER', result.acceptXref),
        fields: {},
        expect: 'nocontent',
        affected: op.affected || [],
        isAccept: true,
      });
    },
  }];
}

editService.addEventListener('op:settled', (event) => {
  const { opId, op, result } = event.detail;
  const label = op.label ? `${op.label}: ` : '';
  if (result.status === 'accepted') {
    const text = op.isAccept ? t('approved') : `${label}${t('opSaved')}`;
    toastCenter.update(opId, { state: 'success', text });
  } else if (result.status === 'pending') {
    toastCenter.update(opId, {
      state: 'pending',
      text: `${label}${t('opPending')}`,
      actions: approveActions(op, result),
    });
  } else if (result.status === 'csrf') {
    toastCenter.update(opId, { state: 'error', text: t('opCsrf') });
  } else if (result.status === 'auth-lost') {
    toastCenter.update(opId, { state: 'error', text: t('opAuthLost') });
  } else {
    // "HTTP 500" no significa nada para el usuario: mensaje amable en el
    // toast y el código técnico solo en la consola.
    const raw = result.message || '';
    let friendly = raw;
    if (/^HTTP \d+$/.test(raw)) {
      friendly = t('serverError');
    } else if (raw === 'op-timeout') {
      friendly = t('opTimeout');
    }
    if (friendly !== raw) {
      window.console.error(`improved-tree: ${op.label || 'op'} → ${raw}`);
    }
    const message = friendly ? ` — ${friendly}` : '';
    toastCenter.update(opId, { state: 'error', text: `${label}${t('opError')}${message}` });
  }
});

// ────────────────────────────────────────────────────────────────
//  Legacy inline embed ([data-improved-tree] containers)
// ────────────────────────────────────────────────────────────────

function initContainer(container) {
  if (container.hasAttribute('data-itree-initialized')) {
    return;
  }

  const graphUrl = container.dataset.graphUrl || '';
  const svgElement = container.querySelector('svg');
  const centerBtn = container.querySelector('.itree-center-btn');

  if (!svgElement || !graphUrl) {
    return;
  }

  const renderer = new TreeRenderer(svgElement);
  renderer.loadGraph(graphUrl);
  container.setAttribute('data-itree-initialized', '1');

  if (centerBtn) {
    centerBtn.addEventListener('click', () => {
      renderer.centerOnRoot();
    });
  }
}

function initAllContainers(root = document) {
  root.querySelectorAll('[data-improved-tree]:not([data-itree-initialized])').forEach(initContainer);
}

// ────────────────────────────────────────────────────────────────
//  Scroll lock (shared by full-page shell and overlay)
// ────────────────────────────────────────────────────────────────

let scrollLock = null;

function lockScroll() {
  if (scrollLock) {
    return;
  }
  scrollLock = {
    html: document.documentElement.style.overflow,
    body: document.body.style.overflow,
  };
  document.documentElement.style.overflow = 'hidden';
  document.body.style.overflow = 'hidden';
}

function unlockScroll() {
  if (!scrollLock) {
    return;
  }
  document.documentElement.style.overflow = scrollLock.html;
  document.body.style.overflow = scrollLock.body;
  scrollLock = null;
}

// ────────────────────────────────────────────────────────────────
//  Export (PNG / SVG) — client-side, from the live SVG.
// ────────────────────────────────────────────────────────────────

let MODULE_CSS = null;

// Concatenate the module's own stylesheet rules (same-origin) so the exported
// SVG carries its styling without the external file. Cached after first read.
function moduleCss() {
  if (MODULE_CSS !== null) {
    return MODULE_CSS;
  }
  let css = '';
  Array.from(document.styleSheets).forEach((sheet) => {
    if (!sheet.href || sheet.href.indexOf('improved-tree') === -1) {
      return;
    }
    try {
      Array.from(sheet.cssRules).forEach((rule) => {
        css += `${rule.cssText}\n`;
      });
    } catch (e) {
      // Cross-origin sheet: rules are unreadable; skip it.
    }
  });
  MODULE_CSS = css;
  return css;
}

function triggerDownload(url, filename, revoke) {
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  if (revoke) {
    window.setTimeout(() => URL.revokeObjectURL(url), 4000);
  }
}

function downloadSvg(svgString, filename) {
  const blob = new Blob([svgString], { type: 'image/svg+xml;charset=utf-8' });
  triggerDownload(URL.createObjectURL(blob), filename, true);
}

function downloadPng(svgString, width, height, filename) {
  const blob = new Blob([svgString], { type: 'image/svg+xml;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const img = new Image();
  img.onload = () => {
    // Los navegadores capan el canvas (~16k px de lado): un árbol grande a ×2
    // fallaba EN SILENCIO (toBlob null). Escala adaptativa + aviso si aún así
    // no sale.
    const scale = Math.min(2, 16000 / Math.max(width, height, 1));
    const canvas = document.createElement('canvas');
    canvas.width = Math.round(width * scale);
    canvas.height = Math.round(height * scale);
    const ctx = canvas.getContext('2d');
    ctx.scale(scale, scale);
    ctx.drawImage(img, 0, 0);
    URL.revokeObjectURL(url);
    canvas.toBlob((out) => {
      if (out) {
        triggerDownload(URL.createObjectURL(out), filename, true);
      } else {
        toastCenter.show({ id: 'itree-png-error', text: t('pngTooBig'), state: 'error' });
      }
    }, 'image/png');
  };
  img.onerror = () => {
    URL.revokeObjectURL(url);
    toastCenter.show({ id: 'itree-png-error', text: t('pngTooBig'), state: 'error' });
  };
  img.src = url;
}

function safeFilename(label) {
  const base = (label || 'arbol').trim().replace(/[^\wÀ-ſ-]+/g, '-').replace(/^-+|-+$/g, '');
  return base || 'arbol';
}

// ────────────────────────────────────────────────────────────────
//  Side panel — per-individual detail, fetched on demand as the user
//  navigates. Kept out of the graph JSON so a selection never blocks on
//  the whole tree rebuilding. Cached per detail URL like the graph.
// ────────────────────────────────────────────────────────────────

const DETAIL_CACHE = new Map();
const DETAIL_CACHE_MAX = 48;

function cacheDetail(key, detail) {
  DETAIL_CACHE.set(key, detail);
  if (DETAIL_CACHE.size > DETAIL_CACHE_MAX) {
    DETAIL_CACHE.delete(DETAIL_CACHE.keys().next().value);
  }
}

// Cadenas de parentesco ya calculadas (¿Qué parentesco tenemos?). FIFO corto:
// se vacía junto a DETAIL_CACHE en refresh y tras cada edición.
const KIN_CACHE = new Map();
const KIN_CACHE_MAX = 16;

function cacheKin(key, data) {
  KIN_CACHE.set(key, data);
  if (KIN_CACHE.size > KIN_CACHE_MAX) {
    KIN_CACHE.delete(KIN_CACHE.keys().next().value);
  }
}

function escapeHtml(value) {
  return String(value === null || value === undefined ? '' : value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function sexKey(sex) {
  if (sex === 'F') return 'F';
  if (sex === 'M') return 'M';
  return 'U';
}

function panelLabels(isEs) {
  if (isEs) {
    return {
      record: 'Abrir ficha completa',
      share: 'Compartir enlace',
      restricted: 'Información restringida por privacidad.',
      error: 'No se pudo cargar la información.',
      gallery: 'Galería',
      viewPhoto: 'Ampliar foto',
      timeline: 'Línea de tiempo',
      moreInfo: 'Más información',
      family: 'Familia directa',
      edit: 'Editar',
      add: 'Añadir',
    };
  }
  return {
    record: 'Open full record',
    share: 'Share link',
    restricted: 'Information restricted for privacy.',
    error: 'Could not load information.',
    gallery: 'Gallery',
    viewPhoto: 'Enlarge photo',
    timeline: 'Timeline',
    moreInfo: 'More information',
    family: 'Direct family',
    edit: 'Edit',
    add: 'Add',
  };
}

// "+" button in a section header that opens the local add-fact popup.
// group ('EVEN'|'FACT') is read back by the panel's click delegation.
function addFactButton(group, title) {
  return `<button type="button" class="itree-edit itree-edit--add" data-itree-add-fact="${group}"`
    + ` title="${escapeHtml(title)}" aria-label="${escapeHtml(title)}">`
    + '<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor"'
    + ' stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">'
    + '<path d="M12 5v14M5 12h14"></path></svg></button>';
}

// Pencil that opens the in-place editor for one panel fact row. A <button>,
// not an <a>: there is no page behind it, and better-webtrees-forms would
// intercept an edit link. `key` is our own row id (e.g. "tl-0"), never user data.
function inlineEditButton(key, title) {
  return `<button type="button" class="itree-edit" data-itree-inline="${key}"`
    + ` title="${escapeHtml(title)}" aria-label="${escapeHtml(title)}">`
    + '<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor"'
    + ' stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">'
    + '<path d="M12 20h9"></path>'
    + '<path d="M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4z"></path></svg></button>';
}

// Collapsible section wrapper. `addGroup` renders an add-fact "+" in the header.
function sectionHtml(title, bodyHtml, addGroup, addTitle) {
  if (!bodyHtml) {
    return '';
  }
  return '<section class="itree-panel__section itree-sec" data-itree-sec>'
    + '<div class="itree-sec__head">'
    + '<button type="button" class="itree-sec__toggle" data-itree-section-toggle aria-expanded="true">'
    + '<svg class="itree-sec__chev" viewBox="0 0 24 24" width="14" height="14" fill="none"'
    + ' stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"'
    + ' aria-hidden="true"><path d="M6 9l6 6 6-6"></path></svg>'
    + `<span class="itree-sec__title">${escapeHtml(title)}</span></button>${
      addGroup ? addFactButton(addGroup, addTitle) : ''
    }</div>`
    + `<div class="itree-sec__body">${bodyHtml}</div></section>`;
}

function panelSkeletonHtml() {
  return ''
    + '<div class="itree-panel__head">'
    + '<div class="itree-panel__avatar itree-skel-block"></div>'
    + '<div class="itree-panel__heads">'
    + '<span class="itree-skel-line itree-skel-line--lg"></span>'
    + '<span class="itree-skel-line itree-skel-line--sm"></span>'
    + '</div></div>'
    + '<div class="itree-panel__section">'
    + '<span class="itree-skel-line"></span>'
    + '<span class="itree-skel-line"></span>'
    + '<span class="itree-skel-line itree-skel-line--sm"></span>'
    + '</div>';
}

// Unlinking moved to the advanced edit popup's red "Eliminar" tab, so the
// panel rows no longer carry destructive × buttons.
function renderRelative(p) {
  const name = escapeHtml(p.name || '?');
  const life = p.lifespan ? `<span class="itree-rel__life">${escapeHtml(p.lifespan)}</span>` : '';
  const dot = `<i class="itree-rel__dot itree-rel__dot--${sexKey(p.sex)}" aria-hidden="true"></i>`;

  if (p.clickable && p.xref) {
    return `<li><button type="button" class="itree-rel" data-itree-rel data-xref="${escapeHtml(p.xref)}" data-label="${escapeHtml(p.name)}">${dot}<span class="itree-rel__name">${name}</span>${life}</button></li>`;
  }

  return `<li><span class="itree-rel itree-rel--static">${dot}<span class="itree-rel__name">${name}</span>${life}</span></li>`;
}

// Mini-tarjeta de la cadena de parentesco (avatar + nombre + años).
function kinCardHtml(p, isRoot, isTarget) {
  const mods = (isRoot ? ' itree-kin__card--root' : '')
    + (isTarget ? ' itree-kin__card--target' : '');
  const avatar = p.thumbnail
    ? `<img class="itree-kin__avatar" src="${escapeHtml(p.thumbnail)}" alt="">`
    : `<span class="itree-kin__avatar itree-kin__avatar--none itree-kin__avatar--${sexKey(p.sex)}"`
      + ' aria-hidden="true"></span>';
  const life = p.lifespan
    ? `<span class="itree-kin__life">${escapeHtml(p.lifespan)}</span>`
    : '';
  const inner = `${avatar}<span class="itree-kin__texts">`
    + `<span class="itree-kin__name">${escapeHtml(p.name)}</span>${life}</span>`;
  if (p.clickable && p.xref) {
    return `<button type="button" class="itree-kin__card${mods}" data-itree-kin-jump`
      + ` data-xref="${escapeHtml(p.xref)}" data-label="${escapeHtml(p.name)}">${inner}</button>`;
  }
  return `<span class="itree-kin__card itree-kin__card--static${mods}">${inner}</span>`;
}

// Cuerpo del popup «¿Qué parentesco tenemos?»: frase + cadena vertical de
// tarjetas con la relación de cada salto, como el diagrama de MyHeritage.
function renderKinship(data) {
  if (!data.steps || !data.steps.length) {
    return `<p class="itree-kin__msg">${escapeHtml(t('kinshipNone'))}</p>`;
  }
  let html = data.phrase
    ? `<p class="itree-kin__phrase">${escapeHtml(data.phrase)}</p>`
    : '';
  html += '<ol class="itree-kin__chain">';
  data.steps.forEach((step, i) => {
    if (i > 0 && step.rel) {
      const prevGiven = (data.steps[i - 1].person.name || '').split(' ')[0];
      const relTxt = `${step.rel} ${t('kinshipOf')} ${prevGiven}`;
      html += '<li class="itree-kin__link" aria-hidden="true">'
        + '<span class="itree-kin__arrow"></span>'
        + `<span class="itree-kin__rel">${escapeHtml(relTxt)}</span></li>`;
    }
    html += `<li>${kinCardHtml(step.person, i === 0, i === data.steps.length - 1)}</li>`;
  });
  html += '</ol>';
  if (data.meta && data.meta.pathCount > 1) {
    html += `<p class="itree-kin__note">${escapeHtml(t('kinshipMorePaths'))}</p>`;
  }
  html += '<div class="itree-kin__actions">'
    + '<button type="button" class="itree-fs__btn" data-itree-kin-save>'
    + `${escapeHtml(t('kinshipSave'))}</button></div>`;
  return html;
}

// SVG autónomo de la cadena (para «Guardar imagen»): tarjetas y conectores
// dibujados con atributos de presentación, fotos incrustadas como data URI.
function buildKinshipSvg(data) {
  const W = 440;
  const CARD_H = 76;
  const GAP = 44;
  const PAD = 24;
  const PHRASE_H = data.phrase ? 56 : 0;
  const steps = data.steps || [];
  const n = steps.length;
  const H = PAD * 2 + PHRASE_H + n * CARD_H + Math.max(0, n - 1) * GAP;
  const FONT = 'system-ui, sans-serif';
  const FILLS = { M: '#e6f0fb', F: '#fbe7f1', U: '#eee9f7' };

  const photoJobs = steps.map((s) => {
    const url = s.person.thumbnail;
    if (!url) {
      return Promise.resolve(null);
    }
    return fetch(url)
      .then((r) => (r.ok ? r.blob() : null))
      .then((blob) => (blob ? new Promise((res) => {
        const fr = new FileReader();
        fr.onload = () => res(fr.result);
        fr.onerror = () => res(null);
        fr.readAsDataURL(blob);
      }) : null))
      .catch(() => null);
  });

  return Promise.all(photoJobs).then((photos) => {
    let defs = '';
    let mk = `<rect width="${W}" height="${H}" fill="#f4f1ea"/>`;

    if (data.phrase) {
      const words = data.phrase.split(' ');
      const lines = [''];
      words.forEach((w) => {
        if (`${lines[lines.length - 1]} ${w}`.trim().length > 48 && lines.length < 2) {
          lines.push('');
        }
        lines[lines.length - 1] = `${lines[lines.length - 1]} ${w}`.trim();
      });
      lines.forEach((ln, i) => {
        mk += `<text x="${W / 2}" y="${PAD + 16 + i * 20}" text-anchor="middle"`
          + ` font-family="${FONT}" font-size="15" font-weight="700" fill="#3d3529">`
          + `${escapeHtml(ln)}</text>`;
      });
    }

    steps.forEach((s, i) => {
      const p = s.person;
      const y = PAD + PHRASE_H + i * (CARD_H + GAP);
      let stroke = '#d8d0c2';
      let sw = 1.5;
      if (i === 0) {
        stroke = '#d9a441';
        sw = 2.5;
      } else if (i === n - 1) {
        stroke = '#7a6a52';
        sw = 2.5;
      }
      mk += `<rect x="${PAD}" y="${y}" width="${W - PAD * 2}" height="${CARD_H}" rx="14"`
        + ` fill="#fff" stroke="${stroke}" stroke-width="${sw}"/>`;
      const ax = PAD + 40;
      const ay = y + CARD_H / 2;
      if (photos[i]) {
        defs += `<clipPath id="kinclip${i}"><circle cx="${ax}" cy="${ay}" r="24"/></clipPath>`;
        mk += `<image href="${photos[i]}" x="${ax - 24}" y="${ay - 24}" width="48" height="48"`
          + ` preserveAspectRatio="xMidYMid slice" clip-path="url(#kinclip${i})"/>`;
      } else {
        mk += `<circle cx="${ax}" cy="${ay}" r="24" fill="${FILLS[sexKey(p.sex)]}"/>`;
      }
      const name = p.name.length > 34 ? `${p.name.slice(0, 33)}…` : p.name;
      const tx = ax + 38;
      mk += `<text x="${tx}" y="${ay - 2}" font-family="${FONT}" font-size="14"`
        + ` font-weight="700" fill="#3d3529">${escapeHtml(name)}</text>`;
      if (p.lifespan) {
        mk += `<text x="${tx}" y="${ay + 16}" font-family="${FONT}" font-size="12"`
          + ` fill="#8a7f6d">${escapeHtml(p.lifespan)}</text>`;
      }
      if (i > 0 && s.rel) {
        const ly = y - GAP;
        const given = (steps[i - 1].person.name || '').split(' ')[0];
        mk += `<line x1="${W / 2}" y1="${ly + 8}" x2="${W / 2}" y2="${ly + GAP - 14}"`
          + ' stroke="#a89a82" stroke-width="1.6"/>';
        mk += `<path d="M ${W / 2 - 5} ${ly + GAP - 14} l 5 8 l 5 -8 z" fill="#a89a82"/>`;
        mk += `<text x="${W / 2 + 12}" y="${ly + GAP / 2 + 4}" font-family="${FONT}"`
          + ' font-size="12" font-style="italic" fill="#6b6046">'
          + `${escapeHtml(`${s.rel} ${t('kinshipOf')} ${given}`)}</text>`;
      }
    });

    const svg = '<?xml version="1.0" encoding="UTF-8"?>\n'
      + `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}"`
      + ` viewBox="0 0 ${W} ${H}"><defs>${defs}</defs>${mk}</svg>`;
    return { svg, width: W, height: H };
  });
}

function renderPanelDetail(detail, isEs, opts = {}) {
  const labels = panelLabels(isEs);
  const name = escapeHtml(detail.name || '?');
  const media = detail.media || [];
  let avatar;
  if (detail.thumbnail && media.length) {
    avatar = `<button type="button" class="itree-panel__avatar-btn" data-itree-media-index="0" aria-label="${escapeHtml(labels.viewPhoto)}"><img class="itree-panel__avatar" src="${escapeHtml(detail.thumbnail)}" alt=""></button>`;
  } else if (detail.thumbnail) {
    avatar = `<img class="itree-panel__avatar" src="${escapeHtml(detail.thumbnail)}" alt="">`;
  } else {
    avatar = `<div class="itree-panel__avatar itree-panel__avatar--none itree-panel__avatar--${sexKey(detail.sex)}" aria-hidden="true"></div>`;
  }

  // Años de vida + edad (actual o al fallecer) bajo el nombre, como en la
  // cabecera del panel de MyHeritage.
  const subBits = [];
  if (detail.lifespan) {
    subBits.push(detail.lifespan);
  }
  if (typeof detail.age === 'number') {
    subBits.push((detail.isDead ? t('diedAtAge') : t('ageNow')).replace('%s', String(detail.age)));
  }
  const subLine = subBits.length
    ? `<p class="itree-panel__sub">${escapeHtml(subBits.join(' · '))}</p>`
    : '';

  let html = ''
    + `<div class="itree-panel__head">${
      avatar
    }<div class="itree-panel__heads">`
    + `<h2 class="itree-panel__name">${name}</h2>${
      subLine
    }</div></div>`;

  // Action row: open the full webtrees record + share a deep-link to this person
  // (the old per-card copy button moved here; for now it just copies the URL,
  // but it can grow other share actions later).
  const actions = [];
  if (detail.url) {
    actions.push(`<a class="itree-panel__action itree-panel__record" href="${escapeHtml(detail.url)}" target="_blank" rel="noopener">${escapeHtml(labels.record)}</a>`);
  }
  if (opts.kinship) {
    actions.push('<button type="button" class="itree-panel__action itree-panel__kinship" data-itree-kinship>'
      + '<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">'
      + '<circle cx="5" cy="6" r="3"></circle><circle cx="19" cy="18" r="3"></circle><path d="M7 8.5L17 16"></path></svg>'
      + `<span>${escapeHtml(t('kinshipButton'))}</span></button>`);
  }
  if (detail.vitals) {
    actions.push('<button type="button" class="itree-panel__action itree-panel__edit" data-itree-vitals>'
      + '<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">'
      + '<path d="M12 20h9"></path><path d="M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4z"></path></svg>'
      + `<span>${escapeHtml(labels.edit)}</span></button>`);
  }
  actions.push('<button type="button" class="itree-panel__action itree-panel__share" data-itree-share>'
    + '<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">'
    + '<circle cx="18" cy="5" r="3"></circle><circle cx="6" cy="12" r="3"></circle><circle cx="18" cy="19" r="3"></circle>'
    + '<path d="M8.6 13.5l6.8 4M15.4 6.5l-6.8 4"></path></svg>'
    + `<span>${escapeHtml(labels.share)}</span></button>`);
  // Deleting/unlinking live inside the Edit popup's red tab now — no
  // destructive buttons directly on the panel.
  html += `<div class="itree-panel__actions">${actions.join('')}</div>`;

  if (detail.canShow === false) {
    html += `<p class="itree-panel__restricted">${escapeHtml(labels.restricted)}</p>`;
    return html;
  }

  // (The standalone dates/facts list was removed: those dated events are already
  // shown, richer, in the timeline section below.)

  if (detail.timeline && detail.timeline.length) {
    let body = '<ul class="itree-tl">';
    detail.timeline.forEach((e, i) => {
      const place = e.place ? `<span class="itree-tl__place">${escapeHtml(e.place)}</span>` : '';
      // Rows without editable lines (mid-flight fact ids) simply get no pencil.
      const pencil = e.updateUrl && e.lines
        ? inlineEditButton(`tl-${i}`, labels.edit)
        : '';
      const pendingCls = e.pending ? ' is-pending' : '';
      const pendingTitle = e.pending ? ` title="${escapeHtml(t('pendingMark'))}"` : '';
      body += `<li class="itree-tl__item${pendingCls}"${pendingTitle} data-itree-fact="tl-${i}"><span class="itree-tl__date">${escapeHtml(e.date)}</span>`
        + `<span class="itree-tl__body"><span class="itree-tl__label">${escapeHtml(e.label)}</span>${place}</span>${pencil}</li>`;
    });
    body += '</ul>';
    html += sectionHtml(labels.timeline, body, detail.newFactUrl ? 'EVEN' : null, labels.add);
  }

  if (detail.attributes && detail.attributes.length) {
    let body = '<ul class="itree-panel__facts">';
    detail.attributes.forEach((a, i) => {
      const value = a.value ? `<span class="itree-fact__value">${escapeHtml(a.value)}</span>` : '';
      const place = a.place ? `<span class="itree-fact__place">${escapeHtml(a.place)}</span>` : '';
      const pencil = a.updateUrl && a.lines
        ? inlineEditButton(`at-${i}`, labels.edit)
        : '';
      const pendingCls = a.pending ? ' is-pending' : '';
      const pendingTitle = a.pending ? ` title="${escapeHtml(t('pendingMark'))}"` : '';
      body += `<li class="itree-fact${pendingCls}"${pendingTitle} data-itree-fact="at-${i}"><span class="itree-fact__label">${escapeHtml(a.label)}</span>${value}${place}${pencil}</li>`;
    });
    body += '</ul>';
    html += sectionHtml(labels.moreInfo, body, detail.newFactUrl ? 'FACT' : null, labels.add);
  }

  if (media.length > 1) {
    let body = '<div class="itree-gallery">';
    media.forEach((m, i) => {
      body += `<button type="button" class="itree-gallery__item" data-itree-media-index="${i}" aria-label="${escapeHtml(labels.viewPhoto)}"><img src="${escapeHtml(m.thumb)}" alt="${escapeHtml(m.title || '')}" loading="lazy"></button>`;
    });
    body += '</div>';
    html += sectionHtml(labels.gallery, body, null, null);
  }

  // All family roles (parents / spouses / children / siblings) live under a
  // single "Familia directa" section; each role is only a subtitle inside it,
  // instead of every role being its own separate dropdown.
  let familyBody = '';
  (detail.groups || []).forEach((group) => {
    if (!group.people || !group.people.length) {
      return;
    }
    familyBody += `<div class="itree-rel-group"><span class="itree-rel-group__label">${escapeHtml(group.label)}</span>`;
    let list = '<ul class="itree-panel__rel-list">';
    group.people.forEach((p) => {
      list += renderRelative(p);
    });
    list += '</ul>';
    familyBody += `${list}</div>`;
  });
  html += sectionHtml(labels.family, familyBody, null, null);

  return html;
}

// ────────────────────────────────────────────────────────────────
//  Tree shell — the full-viewport chrome (bar, controls, SVG stage).
//  Used both as a standalone page and injected as an overlay.
// ────────────────────────────────────────────────────────────────

/**
 * Wire up a `.itree-fs` shell: load the graph and bind every control. When
 * `options.onClose` is given the shell behaves as an overlay (close button and
 * Escape call it); otherwise it is a standalone page and the close link
 * navigates normally. Returns a cleanup function that detaches the global
 * (document-level) listeners it registered.
 */
function mountShell(shellEl, options = {}) {
  const onClose = options.onClose || null;

  if (shellEl.getAttribute('data-itree-initialized')) {
    return NOOP;
  }
  shellEl.setAttribute('data-itree-initialized', '1');

  // The shell is position:fixed and must size against the window. Rendered
  // inside a theme's layout, any ancestor with transform/filter/contain would
  // silently become its containing block and shrink it to that box — so hoist
  // it to <body>, where no theme rule can interfere. Listeners survive the
  // move (appendChild re-parents the same node).
  if (shellEl.parentElement && shellEl.parentElement !== document.body) {
    document.body.appendChild(shellEl);
  }

  // Reglas de impresión que solo valen mientras el árbol está en pantalla:
  // hoja apaisada y ocultar el resto de la página (el overlay se monta sobre
  // la ficha — sin esto se imprimen N páginas del tema antes del árbol).
  // Viven en un <style> propio para no girar la impresión del resto del
  // sitio: el bundle CSS es global (headContent) y @page no admite selector.
  const printStyle = document.createElement('style');
  printStyle.setAttribute('data-itree-print-style', '');
  printStyle.textContent = '@media print {'
    + '@page { size: landscape; margin: 10mm; }'
    + 'body > :not(.itree-fs) { display: none !important; }'
    + '}';
  document.head.appendChild(printStyle);

  // Fondo inerte mientras el shell está abierto: sin esto, Tab recorría los
  // enlaces invisibles de la página de debajo antes de llegar al árbol.
  // Popups y toasts se montan en <body> DESPUÉS, así que no les afecta.
  const inerted = [];
  [...document.body.children].forEach((sib) => {
    if (sib !== shellEl && sib.tagName !== 'SCRIPT' && sib.tagName !== 'STYLE'
      && !sib.classList.contains('itree-toasts')
      && !sib.classList.contains('itree-form-popup')
      && !sib.inert) {
      // eslint-disable-next-line no-param-reassign
      sib.inert = true;
      inerted.push(sib);
    }
  });

  const graphUrl = shellEl.dataset.graphUrl || '';
  const svg = shellEl.querySelector('[data-itree-svg]');

  if (!svg || !graphUrl) {
    return NOOP;
  }

  const linkLevel = shellEl.querySelector('[data-itree-link-level]');
  const levelControls = shellEl.querySelector('[data-itree-level-controls]');
  const ancestorDepth = shellEl.querySelector('[data-itree-ancestor-depth]');
  const descendantDepth = shellEl.querySelector('[data-itree-descendant-depth]');
  const includeSiblings = shellEl.querySelector('[data-itree-include-siblings]');
  const showPhotos = shellEl.querySelector('[data-itree-show-photos]');
  const refreshBtn = shellEl.querySelector('[data-itree-refresh]');
  const exportPngBtn = shellEl.querySelector('[data-itree-export-png]');
  const exportSvgBtn = shellEl.querySelector('[data-itree-export-svg]');
  const printBtn = shellEl.querySelector('[data-itree-print]');
  const fullscreenBtn = shellEl.querySelector('[data-itree-fullscreen]');
  const zoomInBtn = shellEl.querySelector('[data-itree-zoom-in]');
  const zoomOutBtn = shellEl.querySelector('[data-itree-zoom-out]');
  const centerBtn = shellEl.querySelector('[data-itree-center]');
  const toggleBtn = shellEl.querySelector('[data-itree-toggle]');
  const closeBtn = shellEl.querySelector('[data-itree-close]');
  const fanSvg = shellEl.querySelector('[data-itree-fan-svg]');
  const viewChips = shellEl.querySelectorAll('[data-itree-view]');
  const viewsToggle = shellEl.querySelector('[data-itree-views-toggle]');
  const viewsPop = shellEl.querySelector('[data-itree-views-pop]');
  const viewsCurrent = shellEl.querySelector('[data-itree-views-current]');
  const fanGensSelect = shellEl.querySelector('[data-itree-fan-gens]');
  let viewMode = 'tree'; // 'tree' | 'pedigree' | 'fan'
  let fanCenterXref = '';
  let fanGens = 6;
  let pedDepth = 5; // generaciones de ancestros del pedigrí (2..6)
  const PED_EXPAND_STEP = 3;
  let fanRenderer = null; // perezoso: se crea al entrar al modo abanico
  let fanBaseGraph = null; // grafo del abanico + expansiones parciales
  let fanMaxGen = 6;

  const legendWrap = shellEl.querySelector('[data-itree-legend]');
  const legendToggle = shellEl.querySelector('[data-itree-legend-toggle]');
  const legendPop = shellEl.querySelector('[data-itree-legend-pop]');

  const panel = shellEl.querySelector('[data-itree-panel]');
  const panelBody = shellEl.querySelector('[data-itree-panel-body]');
  const panelCollapseBtn = shellEl.querySelector('[data-itree-panel-collapse]');
  const panelOpenBtn = shellEl.querySelector('[data-itree-panel-open]');
  const panelGrip = shellEl.querySelector('[data-itree-panel-grip]');

  const lightbox = shellEl.querySelector('[data-itree-lightbox]');
  const lightboxImg = shellEl.querySelector('[data-itree-lightbox-img]');
  const lightboxCaption = shellEl.querySelector('[data-itree-lightbox-caption]');
  const lightboxCloseBtn = shellEl.querySelector('[data-itree-lightbox-close]');
  const lightboxPrevBtn = shellEl.querySelector('[data-itree-lightbox-prev]');
  const lightboxNextBtn = shellEl.querySelector('[data-itree-lightbox-next]');
  const rootLabelEl = shellEl.querySelector('.itree-fs__root');

  const backBtn = shellEl.querySelector('[data-itree-back]');
  const forwardBtn = shellEl.querySelector('[data-itree-forward]');
  const crumbsEl = shellEl.querySelector('[data-itree-crumbs]');
  const treeUrl = shellEl.dataset.treeUrl || '';

  const searchWrap = shellEl.querySelector('[data-itree-search]');
  const searchInput = shellEl.querySelector('[data-itree-search-input]');
  const searchResults = shellEl.querySelector('[data-itree-search-results]');
  const searchUrl = shellEl.dataset.searchUrl || '';

  const detailUrl = shellEl.dataset.detailUrl || '';
  const rootXref = shellEl.dataset.rootXref || '';
  const relationshipUrl = shellEl.dataset.relationshipUrl || '';
  const isEs = (document.documentElement.getAttribute('lang') || '').toLowerCase().startsWith('es');

  // Navigation state: which person is the current root, whether the user has
  // explicitly collapsed the panel (we then stop auto-opening it), and the
  // in-flight detail request so a new selection can abort the previous one.
  let currentXref = rootXref;
  // On phones the panel is a bottom sheet covering the tree: start collapsed
  // there and let the "Details" pill open it on demand. Entering the mobile
  // layout later (rotate, resize, responsive devtools) closes it too —
  // otherwise the open side drawer morphs into a sheet covering the tree.
  const mobileMq = window.matchMedia ? window.matchMedia('(max-width: 720px), (pointer: coarse) and (max-height: 500px)') : null;
  let panelUserCollapsed = !!(mobileMq && mobileMq.matches);
  const onMobileMqChange = (e) => {
    if (e.matches) {
      panelUserCollapsed = true;
      shellEl.classList.remove('itree-fs--panel-open');
    }
  };
  if (mobileMq && mobileMq.addEventListener) {
    mobileMq.addEventListener('change', onMobileMqChange);
  }
  let detailController = null;
  // Media of the current individual, feeding the lightbox viewer.
  let currentMedia = [];
  let currentDetail = null;

  // In-tree editing: our own forms POSTing to the core endpoints in the
  // background (see edit/operations.js). Without an edit context (e.g. guest
  // sessions) no edit affordances are drawn at all. Created before the
  // inline fact editor below, which reuses operations.deleteFact.
  // Doble candado con el servidor: aunque un shell antiguo (o cacheado)
  // trajera la URL, sin data-can-edit no se monta nada de edición.
  const editContextUrl = shellEl.dataset.canEdit === '1'
    ? (shellEl.dataset.editContextUrl || '')
    : '';
  // Late-bound hooks break the operations ↔ advanced circular dependency:
  // operations only reads hooks.onCreateDetail at submit time.
  const editHooks = {};
  const operations = editContextUrl
    ? createOperations({
      editService, popup: formPopup, editContextUrl, hooks: editHooks,
    })
    : null;
  // State class gating the edge hit-areas (wide clickable band + pointer
  // cursor): read-only visitors keep the thin passive lines.
  if (operations) {
    shellEl.classList.add('itree-can-edit');
  }
  // Advanced multi-tab editor behind the panel's "Editar" button. Its OWN
  // FormPopup instance, so the operations popup (add relative, confirmations)
  // stacks on top of it instead of replacing it.
  const advanced = operations
    ? createAdvancedEdit({
      editService,
      operations,
      popup: new FormPopup(),
      detailUrl,
      editContextUrl,
      rootXref,
    })
    : null;
  if (advanced) {
    // "Save and add more details" on a create form → placeholder advanced
    // popup that morphs into the new person's editor when the op settles.
    editHooks.onCreateDetail = (label) => advanced.openPendingCreate(label);
  }

  // ── In-place fact editing (timeline / attribute rows) ────────────
  // One row at a time; repainting the panel discards any open editor.
  let inlineEdit = null; // { li, html }
  // Fact ids rotate on every accepted edit: while a panel-submitted op is in
  // flight, or the shown detail predates a change, a row's updateUrl may
  // carry a fact_id that updateFact() would silently ignore. Both flags gate
  // startInlineEdit until fresh detail is painted.
  let panelOpsInFlight = 0;
  let panelStale = false;

  const cancelInlineEdit = () => {
    if (!inlineEdit) {
      return;
    }
    inlineEdit.li.classList.remove('is-editing');
    inlineEdit.li.innerHTML = inlineEdit.html;
    inlineEdit = null;
  };

  const startInlineEdit = (key) => {
    cancelInlineEdit();
    if (!currentDetail || panelOpsInFlight > 0 || panelStale) {
      return;
    }
    const list = key.indexOf('tl-') === 0 ? currentDetail.timeline : currentDetail.attributes;
    const row = (list || [])[Number(key.slice(3))];
    const li = panelBody.querySelector(`[data-itree-fact="${key}"]`);
    if (!row || !row.updateUrl || !row.lines || !li) {
      return;
    }
    const deleteTitle = currentDetail.name
      ? `${row.label} — ${currentDetail.name}` : row.label;
    const editor = inlineFactEditor(row, {
      onCancel: cancelInlineEdit,
      onSave: (fields) => {
        cancelInlineEdit();
        panelOpsInFlight += 1;
        editService.submit({
          label: row.label,
          url: row.updateUrl,
          fields,
          expect: 'redirect',
          affected: [currentXref],
        }).then(() => {
          panelOpsInFlight -= 1;
        });
      },
      // Confirmation goes through the shared operations popup; the panel's
      // own op:settled subscriber repaints it once the delete lands.
      onDelete: row.deleteUrl && operations ? () => {
        cancelInlineEdit();
        operations.deleteFact({
          url: row.deleteUrl,
          label: deleteTitle,
          affected: [currentXref],
          // Count the delete against panelOpsInFlight so the row's pencil
          // stays gated while the 204 is on the wire.
          track: (op) => {
            panelOpsInFlight += 1;
            editService.submit(op).then(() => {
              panelOpsInFlight -= 1;
            });
          },
        });
      } : null,
    });
    inlineEdit = { li, html: li.innerHTML };
    li.classList.add('is-editing');
    li.replaceChildren(editor.el);
    editor.focus();
  };

  // In-tree history: a trail of visited roots driven by the browser's own
  // history so its Back/Forward, the in-bar arrows and the breadcrumbs all move
  // through the exact same navigation. `boundaryPushed` marks that the overlay
  // owner already pushed a history entry (see openModal); `suppressHistory`
  // stops a popstate-driven re-selection from pushing a new entry.
  const boundaryPushed = options.boundaryPushed || false;
  const canHistory = !!(window.history && window.history.pushState);
  let trail = [];
  let pos = -1;
  let suppressHistory = false;

  const renderer = new TreeRenderer(svg, {
    // Tope de tarjetas que el FLIP mueve a la vez (0 = sin límite),
    // configurable en el panel de control del módulo.
    flipLimit: parseInt(shellEl.dataset.flipLimit || '0', 10) || 0,
    // Live check, not a snapshot: rotating the phone or resizing into/out of
    // the mobile layout changes the answer.
    isCompact: () => !!(mobileMq && mobileMq.matches),
    // Altura tapada por el bottom sheet móvil: centerOnNode centra en el
    // área visible en vez de esconder a la persona detrás del panel.
    bottomInset: () => {
      if (!(mobileMq && mobileMq.matches)) {
        return 0;
      }
      if (!shellEl.classList.contains('itree-fs--panel-open') || !panel) {
        return 0;
      }
      return panel.getBoundingClientRect().height;
    },
    // A failed interactive load must be visible: one persistent error toast
    // (stable id: repeats replace it instead of stacking).
    onLoadError: () => {
      // Re-show, don't stack: dismiss any previous instance of this toast.
      toastCenter.dismiss('itree-graph-load-error');
      toastCenter.show({ id: 'itree-graph-load-error', text: t('graphLoadError'), state: 'error' });
      // Salida accionable: sin el botón, el usuario tenía que asociar el
      // fallo con el icono de refresco de la barra (nada evidente).
      toastCenter.update('itree-graph-load-error', {
        actions: [{
          label: t('retry'),
          onClick: (toastId) => {
            toastCenter.dismiss(toastId);
            TreeRenderer.clearGraphCache();
            // Solo se ejecuta tras el montaje completo: loadGraph ya existe.
            // eslint-disable-next-line no-use-before-define
            loadGraph();
          },
        }],
      });
    },
  });

  const isLinkMode = () => parseInt(linkLevel.value, 10) > 0;

  const updateLevelControlsVisibility = () => {
    levelControls.style.display = isLinkMode() ? 'none' : '';
  };

  // Spouses are always included now (the toggle was removed): a couple travels
  // together, so dropping them just fragmented the picture.
  const currentParams = () => {
    if (viewMode === 'pedigree') {
      return {
        xref: currentXref,
        mode: 'pedigree',
        ancestor_depth: String(pedDepth),
        descendant_depth: '0',
        link_level: '0',
        include_spouses: '0',
        include_siblings: '0',
        show_photos: showPhotos.checked ? '1' : '0',
      };
    }
    const params = {
      xref: currentXref,
      link_level: linkLevel.value,
      include_spouses: '1',
      show_photos: showPhotos.checked ? '1' : '0',
    };
    if (!isLinkMode()) {
      params.ancestor_depth = ancestorDepth.value;
      params.descendant_depth = descendantDepth.value;
      params.include_siblings = includeSiblings.checked ? '1' : '0';
    }
    return params;
  };

  const paramsFor = (xref) => ({ ...currentParams(), xref });

  // The accumulated ("additive") graph shown on screen. Selecting a person only
  // ever unions their neighbourhood into this — never removes anyone already
  // visible. The Refresh button (and any option change) rebuilds it from a
  // single root. Kept in sync with the renderer's own currentGraph so the
  // collapse toggles re-render the merged tree, not a stale one.
  let mergedGraph = null;

  // Contador «X de Y personas»: X = tarjetas reales en pantalla, Y = total
  // del árbol (meta.totalIndividuals del backend).
  const countEl = shellEl.querySelector('[data-itree-count]');
  const updateCount = (graph) => {
    if (!countEl || !graph) {
      return;
    }
    const total = (graph.meta && graph.meta.totalIndividuals) || 0;
    if (!total) {
      countEl.hidden = true;
      return;
    }
    const shown = graph.nodes.filter((n) => !n.phantom).length;
    countEl.textContent = t('countPeople')
      .replace('%1', String(Math.min(shown, total)))
      .replace('%2', String(total));
    countEl.hidden = false;
  };

  const renderMerged = (graph) => {
    renderer.currentGraph = graph;
    renderer.renderGraph(graph);
    updateCount(graph);
  };

  // Los grafos que entrega fetchGraphData viven en GRAPH_CACHE y se COMPARTEN
  // entre niveles y personas: el acumulado solo puede mutarse cuando es copia
  // propia. Sin esto, subir de nivel envenenaba el grafo cacheado del nivel
  // bajo (al volver ya no podaba) y sus familias recortadas se quedaban como
  // «ganadoras» (nodos nuevos sin relaciones).
  const cloneGraph = (g) => (typeof structuredClone === 'function'
    ? structuredClone(g)
    : JSON.parse(JSON.stringify(g)));

  // Union an incoming single-root graph into mergedGraph, shifting the newcomer
  // vertically so the shared "anchor" node lands on the row it already occupies.
  // Dedup is by id for nodes/edges; families FUSE their member lists (a lower
  // link level ships them truncated — keeping the old list dropped junctions).
  const mergeGraph = (incoming, anchorXref) => {
    if (!mergedGraph) {
      mergedGraph = cloneGraph(incoming);
      mergedGraph.ownCopy = true;
      return mergedGraph;
    }
    if (!mergedGraph.ownCopy) {
      // Clonado perezoso: hasta el primer merge, el acumulado puede ser el
      // objeto de la caché tal cual (nadie lo muta).
      mergedGraph = cloneGraph(mergedGraph);
      mergedGraph.ownCopy = true;
    }
    const anchor = mergedGraph.nodes.find((n) => n.id === anchorXref);
    const inAnchor = incoming.nodes.find((n) => n.id === anchorXref);
    const shift = anchor && inAnchor ? anchor.generation - inAnchor.generation : 0;

    const nodeIds = new Set(mergedGraph.nodes.map((n) => n.id));
    incoming.nodes.forEach((n) => {
      if (nodeIds.has(n.id)) {
        return;
      }
      nodeIds.add(n.id);
      mergedGraph.nodes.push({ ...n, generation: n.generation + shift, isRoot: false });
    });

    const edgeIds = new Set(mergedGraph.edges.map((e) => e.id));
    incoming.edges.forEach((e) => {
      // SPOUSE/SIBLING are undirected: graph A emits 'A-B-SPOUSE' and graph B
      // emits 'B-A-SPOUSE' for the same union — dedupe the reversed id too,
      // or additive selection draws two stacked couple bars.
      const rev = e.kind === 'SPOUSE' || e.kind === 'SIBLING'
        ? e.id.replace(`${e.from}-${e.to}`, `${e.to}-${e.from}`)
        : null;
      if (edgeIds.has(e.id) || (rev && edgeIds.has(rev))) {
        return;
      }
      edgeIds.add(e.id);
      mergedGraph.edges.push(e);
    });

    if (!mergedGraph.families) {
      mergedGraph.families = [];
    }
    const famById = new Map(mergedGraph.families.map((f) => [f.id, f]));
    (incoming.families || []).forEach((f) => {
      const mine = famById.get(f.id);
      if (!mine) {
        // Copia: el objeto original pertenece a la caché compartida.
        mergedGraph.families.push({ ...f, parents: [...f.parents], children: [...f.children] });
        return;
      }
      // FUSIONAR miembros: un nivel de enlace bajo entrega la familia
      // recortada a lo alcanzado; con «existing wins» los recién llegados
      // de un nivel mayor se quedaban fuera de su junta (sin relaciones).
      (f.parents || []).forEach((p) => {
        if (!mine.parents.includes(p)) {
          mine.parents.push(p);
        }
      });
      (f.children || []).forEach((c) => {
        if (!mine.children.includes(c)) {
          mine.children.push(c);
        }
      });
    });

    return mergedGraph;
  };

  // Fresh single-root (re-root) load: start, Refresh, or any option change. Resets
  // the accumulated tree so the selected person becomes the principal again.
  const loadGraph = () => renderer.loadGraph(graphUrl, currentParams()).then((graph) => {
    if (graph && renderer.currentGraph === graph) {
      mergedGraph = graph;
    }
    updateCount(graph);
    return graph;
  });

  // Carga fresca de un solo root + poda automática de colaterales en árboles
  // grandes (>50 nodos visibles, estilo MyHeritage). La poda es idempotente
  // por root, así que desplegar una rama a mano sobrevive a cambios de
  // opciones; las ediciones (runEditRefresh) usan loadGraph sin poda.
  const AUTO_PRUNE_THRESHOLD = 50;
  const freshLoad = () => loadGraph().then((graph) => {
    // La poda de colaterales es cosa del árbol; el pedigrí ya es ancestros-only.
    if (graph && renderer.viewMode === 'tree') {
      renderer.autoPruneCollateral(AUTO_PRUNE_THRESHOLD);
    }
    return graph;
  });

  // Additive expansion around one person: fetch their neighbourhood and union it
  // into the visible tree without dropping anyone. Returns the merged graph.
  const expandTo = (xref) => renderer.fetchGraphData(graphUrl, paramsFor(xref)).then((graph) => {
    if (!graph) {
      return null;
    }
    const root = mergedGraph ? mergedGraph.root : graph.root;
    const merged = mergeGraph(graph, xref);
    merged.root = root;
    renderMerged(merged);
    return merged;
  });

  // Recarga por CAMBIO DE OPCIONES (generaciones, fotos, profundidades): el
  // usuario no ha decidido cambiar de rama, así que se pide siempre al ROOT
  // VIGENTE del lienzo — nunca al último seleccionado. Con `additive` (subir
  // generaciones) el resultado se une al acumulado: solo se AGREGAN nodos y
  // el layout congelado deja quietos a todos los demás. Sin él (bajar
  // generaciones u otra opción) el grafo se reemplaza: los que quedan
  // conservan su posición exacta y los sobrantes desaparecen.
  const reloadKeepRoot = (additive) => {
    const root = (mergedGraph && mergedGraph.root) || currentXref;
    return renderer.fetchGraphData(graphUrl, paramsFor(root)).then((graph) => {
      if (!graph) {
        return null;
      }
      if (additive && mergedGraph) {
        const merged = mergeGraph(graph, root);
        merged.root = root;
        renderMerged(merged);
      } else {
        mergedGraph = graph;
        renderMerged(graph);
      }
      if (renderer.viewMode === 'tree') {
        renderer.autoPruneCollateral(AUTO_PRUNE_THRESHOLD);
      }
      renderer.setSelectedXref(currentXref);
      return mergedGraph;
    });
  };

  const openPanel = () => shellEl.classList.add('itree-fs--panel-open');
  const closePanel = () => shellEl.classList.remove('itree-fs--panel-open');

  // Breadcrumbs + arrow state reflect the trail. Long trails scroll to the end.
  const renderCrumbs = () => {
    if (!crumbsEl) {
      return;
    }
    let html = '';
    trail.forEach((entry, i) => {
      if (i > 0) {
        html += '<span class="itree-crumb__sep" aria-hidden="true">›</span>';
      }
      const cls = i === pos ? 'itree-crumb itree-crumb--current' : 'itree-crumb';
      const cur = i === pos ? ' aria-current="true"' : '';
      html += `<button type="button" class="${cls}" data-itree-crumb="${i}"${cur}>${escapeHtml(entry.label || '—')}</button>`;
    });
    crumbsEl.innerHTML = html;
    crumbsEl.scrollLeft = crumbsEl.scrollWidth;
  };

  const updateNavUi = () => {
    if (backBtn) {
      backBtn.disabled = pos <= 0;
    }
    if (forwardBtn) {
      forwardBtn.disabled = pos >= trail.length - 1;
    }
    renderCrumbs();
  };

  // Fetch (or reuse) one individual's detail and paint the panel. Aborts any
  // previous in-flight request; ignores a late response for a stale selection.
  const loadDetail = (xref) => {
    if (!panelBody || !detailUrl) {
      return;
    }

    const url = new URL(detailUrl, window.location.origin);
    url.searchParams.set('xref', xref);
    const key = url.toString();

    cancelInlineEdit();

    // El botón «¿Qué parentesco tenemos?» solo aparece para personas que no
    // son la principal del shell y con endpoint disponible.
    const panelOpts = (detail) => ({
      kinship: !!relationshipUrl && detail.xref !== rootXref && detail.canShow !== false,
    });

    // En modo abanico, el panel ofrece re-centrar el abanico en la persona.
    const addFanRecenter = () => {
      if (viewMode !== 'fan' || xref === fanCenterXref) {
        return;
      }
      panelBody.insertAdjacentHTML(
        'afterbegin',
        '<button type="button" class="itree-fan-recenter" data-itree-fan-recenter'
          + ` data-xref="${escapeHtml(xref)}">${escapeHtml(t('fanRecenter'))}</button>`,
      );
    };

    if (DETAIL_CACHE.has(key)) {
      const cached = DETAIL_CACHE.get(key);
      currentMedia = cached.media || [];
      currentDetail = cached;
      panelStale = false;
      panelBody.innerHTML = renderPanelDetail(cached, isEs, panelOpts(cached));
      addFanRecenter();
      return;
    }

    panelBody.innerHTML = panelSkeletonHtml();

    if (detailController) {
      detailController.abort();
    }
    detailController = ('AbortController' in window) ? new AbortController() : null;

    const init = { headers: { 'X-Requested-With': 'XMLHttpRequest' } };
    let detailTimedOut = false;
    if (detailController) {
      init.signal = detailController.signal;
      // Timeout propio: el abort de una nueva selección debe seguir siendo
      // silencioso, pero el de tiempo agotado tiene que enseñar el error.
      const ctrl = detailController;
      window.setTimeout(() => {
        detailTimedOut = true;
        ctrl.abort();
      }, 15000);
    }

    fetch(key, init)
      .then((response) => {
        if (!response.ok) {
          throw new Error(`HTTP ${response.status}`);
        }
        return response.json();
      })
      .then((detail) => {
        cacheDetail(key, detail);
        if (currentXref === xref) {
          currentMedia = detail.media || [];
          currentDetail = detail;
          panelStale = false;
          panelBody.innerHTML = renderPanelDetail(detail, isEs, panelOpts(detail));
          addFanRecenter();
        }
      })
      .catch((error) => {
        if ((error.name === 'AbortError' && !detailTimedOut) || currentXref !== xref) {
          return;
        }
        // Mensaje + botón de reintento: un párrafo suelto era un callejón
        // sin salida para quien no asocia el fallo con volver a tocar.
        panelBody.innerHTML = `<p class="itree-panel__restricted">${escapeHtml(panelLabels(isEs).error)}</p>`
          + `<button type="button" class="itree-panel__retry" data-itree-detail-retry>${escapeHtml(t('retry'))}</button>`;
        const retryBtn = panelBody.querySelector('[data-itree-detail-retry]');
        if (retryBtn) {
          retryBtn.addEventListener('click', () => loadDetail(xref));
        }
      });
  };

  // Background cache-warming of every person on screen (#31), as a cancellable
  // wave: a re-root discards the stale wave, and a tick landing while an edit
  // popup is open skips its fetch — the PHP session lock serialises AJAX, so
  // background requests must never queue in front of interactive ones.
  let prefetchTimers = [];
  const cancelPrefetch = () => {
    prefetchTimers.forEach((id) => window.clearTimeout(id));
    prefetchTimers = [];
  };
  const prefetchVisible = () => {
    cancelPrefetch();
    // Solo el árbol aditivo se beneficia del precalentado de vecinos.
    if (viewMode !== 'tree' || !mergedGraph) {
      return;
    }
    // Con ahorro de datos o red 2G no se precalienta nada.
    const conn = navigator.connection || {};
    if (conn.saveData || /(^|-)2g$/.test(conn.effectiveType || '')) {
      return;
    }
    // Antes: una petición por CADA nodo visible (cientos) contra una caché de
    // 24 — la ola evacuaba lo que ella misma calentaba. Solo los 12 más
    // cercanos en generaciones al seleccionado.
    mergedGraph.nodes
      .filter((n) => !n.phantom && n.id !== currentXref)
      .sort((a, b) => Math.abs(a.generation || 0) - Math.abs(b.generation || 0))
      .slice(0, 12)
      .forEach((n, i) => {
        prefetchTimers.push(window.setTimeout(() => {
          if (document.querySelector('.itree-form-popup')) {
            return;
          }
          renderer.prefetchGraph(graphUrl, paramsFor(n.id));
        }, 800 + i * 350));
      });
  };

  // ── Vista Abanico (fan chart) ────────────────────────────────────
  // Solo ancestros, en modo profundidades (link_level=0). Sin fotos: el
  // abanico no las pinta y el payload viaja más ligero.
  const fanParams = (xref) => ({
    xref,
    link_level: '0',
    ancestor_depth: String(fanGens),
    descendant_depth: '0',
    include_spouses: '0',
    include_siblings: '0',
    // Con fotos: el abanico solo pinta la de la raíz (como MyHeritage).
    show_photos: '1',
  });

  // Selección SIN re-root (click en sector): panel + resalte. El rótulo de
  // cabecera solo cambia al re-rootar, así que aquí no se toca.
  const fanSelect = (xref) => {
    currentXref = xref;
    if (fanRenderer) {
      fanRenderer.setSelectedXref(xref);
    }
    loadDetail(xref);
    if (!panelUserCollapsed) {
      openPanel();
    }
  };

  const ensureFanRenderer = () => {
    if (fanRenderer || !fanSvg) {
      return fanRenderer;
    }
    fanRenderer = new FanRenderer(fanSvg, {
      fontScale: renderer.config.fontScale,
      onSelect: (xref) => fanSelect(xref),
      onCenterTap: () => {
        panelUserCollapsed = false;
        loadDetail(fanCenterXref);
        openPanel();
      },
      onAddParent: (childXref, kind, childLabel) => {
        if (operations) {
          operations.addRelative(childXref, kind, childLabel);
        }
      },
      // Icono de abanico al pasar el ratón por un sector: esa persona pasa a
      // ser la nueva raíz (con entrada de historial y rótulo actualizado).
      // eslint-disable-next-line no-use-before-define
      onReroot: (xref, label) => selectIndividual(xref, label),
      // Flecha del borde: +3 generaciones SOLO en esa línea (fusiona sobre
      // el grafo base del abanico, sin tocar la caché compartida).
      onExpandLine: (xref) => {
        const params = { ...fanParams(xref), ancestor_depth: '3' };
        renderer.fetchGraphData(graphUrl, params).then((g) => {
          if (!g || viewMode !== 'fan' || !fanBaseGraph) {
            return;
          }
          const ids = new Set(fanBaseGraph.nodes.map((n) => n.id));
          g.nodes.forEach((n) => {
            if (!ids.has(n.id)) {
              ids.add(n.id);
              fanBaseGraph.nodes.push(n);
            }
          });
          const eids = new Set(fanBaseGraph.edges.map((e) => e.id));
          g.edges.forEach((e) => {
            if (!eids.has(e.id)) {
              eids.add(e.id);
              fanBaseGraph.edges.push(e);
            }
          });
          fanMaxGen = Math.min(10, fanMaxGen + 3);
          fanRenderer.render(buildFanModel(fanBaseGraph, fanMaxGen));
          fanRenderer.setSelectedXref(currentXref);
        });
      },
    });
    return fanRenderer;
  };

  // Carga/re-root del abanico (usa el fetch cacheado del TreeRenderer).
  const fanLoad = (xref) => renderer.fetchGraphData(graphUrl, fanParams(xref)).then((graph) => {
    if (!graph || viewMode !== 'fan' || fanCenterXref !== xref) {
      return graph;
    }
    // Copia mutable: las expansiones parciales se fusionan sobre ella sin
    // envenenar la entrada compartida de GRAPH_CACHE.
    fanBaseGraph = { ...graph, nodes: [...graph.nodes], edges: [...graph.edges] };
    fanMaxGen = fanGens;
    ensureFanRenderer().render(buildFanModel(fanBaseGraph, fanMaxGen));
    fanRenderer.setSelectedXref(currentXref);
    renderer.showTruncatedNotice(!!(graph.meta && graph.meta.truncated));
    updateCount(graph);
    return graph;
  });

  const activeView = () => (viewMode === 'fan' ? ensureFanRenderer() : renderer);

  const setViewMode = (mode) => {
    if (mode === viewMode) {
      return Promise.resolve(null);
    }
    viewMode = mode;
    shellEl.classList.toggle('itree-fs--fan', mode === 'fan');
    shellEl.classList.toggle('itree-fs--pedigree', mode === 'pedigree');
    // El TreeRenderer dibuja árbol o pedigrí; en modo abanico queda oculto
    // en modo árbol (para la vuelta limpia).
    renderer.setViewMode(mode === 'pedigree' ? 'pedigree' : 'tree');
    viewChips.forEach((c) => {
      const on = c.dataset.itreeView === mode;
      if (c.tagName === 'BUTTON') {
        c.setAttribute('aria-pressed', on ? 'true' : 'false');
      }
      c.classList.toggle('itree-views__item--on', on);
      // El botón del desplegable muestra la vista activa.
      if (on && viewsCurrent) {
        const label = c.querySelector('.itree-views__label');
        viewsCurrent.textContent = label ? label.textContent : mode;
      }
    });
    // eslint-disable-next-line no-use-before-define
    syncGensUi();
    let p;
    if (mode === 'fan') {
      cancelPrefetch();
      fanCenterXref = currentXref;
      p = fanLoad(fanCenterXref);
    } else {
      renderer.showTruncatedNotice(false);
      // Árbol: carga fresca + poda automática. Pedigrí: carga de su modo.
      p = freshLoad().then((g) => {
        if (g) {
          renderer.refit(currentXref);
          prefetchVisible();
        }
        return g;
      });
    }
    // eslint-disable-next-line no-use-before-define
    savePrefs();
    return p;
  };

  // Single entry point for navigation, used by both an SVG node click and a
  // relative row in the panel. Re-roots the graph on a new person (async, the
  // old tree stays until the new one arrives) and loads their detail.
  const selectIndividual = (xref, label, opts = {}) => {
    if (!xref) {
      return;
    }

    // En modo abanico, un click en sector ya pudo poner currentXref sin mover
    // el centro: «cambiado» también compara contra el centro del abanico.
    const changed = xref !== currentXref
      || (viewMode === 'fan' && xref !== fanCenterXref);
    currentXref = xref;

    // The name between the arrows always reflects the selected person.
    if (label && rootLabelEl) {
      rootLabelEl.textContent = label;
    }
    renderer.setSelectedXref(xref);
    if (viewMode === 'fan' && fanRenderer) {
      fanRenderer.setSelectedXref(xref);
    }

    if (viewMode === 'fan') {
      // En abanico, navegar = re-centrar el abanico (expansión y re-root son
      // la misma operación: recargar centrado en la persona).
      if (changed) {
        cancelPrefetch();
        fanCenterXref = xref;
        fanLoad(xref);
      }
    } else if (viewMode === 'pedigree') {
      // En pedigrí, navegar = re-root limpio (la navegación estructural va
      // por flechas; holdAnchor no aplica: la persona cambia de columna).
      if (changed) {
        cancelPrefetch();
        loadGraph().then((g) => {
          if (!g || currentXref !== xref) {
            return;
          }
          renderer.setSelectedXref(xref);
          renderer.refit(xref);
        });
      } else if (opts.center) {
        renderer.centerOnNode(xref);
      }
    } else if (opts.reRoot) {
      // Cambio de RAMA (píldora o replay del historial): el grafo de la
      // persona se UNE al acumulado y el root pasa a ella — la poda oculta
      // la ascendencia que deja de ser principal (verla toda es ruido) y el
      // layout congelado deja clavados a los supervivientes: la rama nueva
      // simplemente aparece. Misma animación que un cambio de individuo.
      cancelPrefetch();
      const travelFrom = renderer.lastSelectedBefore;
      const known = mergedGraph && mergedGraph.nodes.some((n) => n.id === xref);
      if (known && renderer.viewMode === 'tree') {
        renderer.fetchGraphData(graphUrl, paramsFor(xref)).then((graph) => {
          if (!graph || currentXref !== xref) {
            return;
          }
          const merged = mergeGraph(graph, xref);
          merged.root = xref;
          // El estilo de «principal» (borde/glow del root) viaja con el flag
          // de cada nodo: al cambiar de rama hay que moverlo a la nueva.
          merged.nodes.forEach((n) => {
            n.isRoot = n.id === xref; // eslint-disable-line no-param-reassign
          });
          renderer.preserveLayoutOnce = true;
          renderMerged(merged);
          renderer.autoPruneCollateral(AUTO_PRUNE_THRESHOLD);
          renderer.setSelectedXref(xref);
          if (travelFrom && travelFrom !== xref) {
            renderer.travelFocusRing(travelFrom, xref);
          }
          renderer.glideCenterOnNode(xref);
          prefetchVisible();
        });
      } else {
        // La persona ya no vive en el lienzo acumulado (entrada vieja del
        // historial): re-root clásico con reencuadre.
        freshLoad().then((graph) => {
          if (!graph || currentXref !== xref) {
            return;
          }
          renderer.setSelectedXref(xref);
          renderer.ensureReadableZoom();
          renderer.centerOnNode(xref);
          prefetchVisible();
        });
      }
    } else if (changed) {
      // The user is navigating: the pending warm-up wave is for the old
      // neighbourhood AND would queue in front of this person's requests.
      cancelPrefetch();
      // El lienzo se DESLIZA suavemente hasta la nueva persona (glide) y el
      // anillo de foco viaja hasta su tarjeta — ambos TRAS el re-render del
      // vecindario, o el repintado se comería la animación a mitad.
      // la selección temprana de arriba ya pisó selectedXref: el origen real
      // del viaje es el prev que guarda el renderer.
      const travelFrom = renderer.lastSelectedBefore;
      expandTo(xref).then(() => {
        if (currentXref !== xref) {
          return;
        }
        renderer.setSelectedXref(xref);
        if (travelFrom && travelFrom !== xref) {
          renderer.travelFocusRing(travelFrom, xref);
        }
        renderer.glideCenterOnNode(xref);
        prefetchVisible();
      });
    } else if (opts.center) {
      renderer.glideCenterOnNode(xref);
    }

    // Record a genuinely new root as a history entry (unless we are replaying a
    // popstate). pushState after a Back discards the stale forward stack, so the
    // trail and the browser history stay in lockstep. Cada entrada recuerda su
    // modo ('reroot' | 'expand') para que Atrás/Adelante lo reproduzcan.
    if (!suppressHistory && changed && canHistory) {
      trail = trail.slice(0, pos + 1);
      trail.push({ xref, label: label || xref, mode: opts.reRoot ? 'reroot' : 'expand' });
      pos = trail.length - 1;
      try {
        // Standalone: la barra de direcciones refleja a la persona visible —
        // copiarla o guardarla en marcadores compartía siempre al root
        // original. El overlay no toca la URL.
        let navUrl;
        if (!onClose && treeUrl) {
          const u = new URL(treeUrl, window.location.origin);
          u.searchParams.set('xref', xref);
          navUrl = u.toString();
        }
        window.history.pushState({ itreeNav: true, pos }, '', navUrl);
      } catch (err) {
        // History unavailable; the in-bar controls still work off `trail`.
      }
    }
    updateNavUi();

    loadDetail(xref);
    if (!panelUserCollapsed) {
      openPanel();
    }
  };

  // Tapping the already-selected person means "tell me more": reopen the
  // details panel even if the user had collapsed it. It then stays open
  // across further selections until the user closes it again.
  renderer.onSelect = (node) => {
    if (node.id === currentXref) {
      panelUserCollapsed = false;
      // 2º click sobre la persona ya seleccionada = abrir su edición (como
      // MyHeritage). Solo editores con el detalle ya cargado; el visitante
      // simplemente reabre el panel.
      if (advanced && node.canEdit && currentDetail
        && currentDetail.xref === node.id && currentDetail.vitals) {
        advanced.open(node.id, currentDetail, currentDetail.name || '');
        return;
      }
    }
    selectIndividual(node.id, node.label);
  };

  // ── Refresh after edits ──────────────────────────────────────────
  // On every accepted/pending operation: drop both caches, re-fetch the root
  // neighbourhood, re-impose the viewport, and land the selection on the new
  // person (expanding to them if needed). Debounced to group chained ops.
  let editRefreshTimer = null;
  let editRefreshTarget = null;
  let editRefreshTopology = false;

  const runEditRefresh = () => {
    // En modo abanico basta recargar el abanico (p. ej. tras añadir un padre
    // desde un sector «Añadir») y refrescar el panel.
    if (viewMode === 'fan') {
      const fanTarget = editRefreshTarget || currentXref;
      editRefreshTarget = null;
      editRefreshTopology = false;
      TreeRenderer.clearGraphCache();
      DETAIL_CACHE.clear();
      KIN_CACHE.clear();
      fanLoad(fanCenterXref).then(() => {
        if (fanTarget) {
          loadDetail(fanTarget);
        }
      });
      return;
    }
    const view = renderer.captureView();
    const target = editRefreshTarget || currentXref;
    const topology = editRefreshTopology;
    editRefreshTarget = null;
    editRefreshTopology = false;
    TreeRenderer.clearGraphCache();
    DETAIL_CACHE.clear();
    KIN_CACHE.clear();

    const finish = () => {
      if (!target) {
        return;
      }
      if (target === currentXref) {
        renderer.setSelectedXref(target);
        loadDetail(target);
      } else {
        selectIndividual(target, null);
      }
    };

    if (topology || !mergedGraph) {
      // Se quitaron o cambiaron vínculos/registros: el árbol acumulado ya no
      // es fiable y toca regenerarlo (reordenar aquí es esperado).
      loadGraph().then((graph) => {
        if (!graph) {
          return;
        }
        renderer.restoreView(view);
        finish();
      });
      return;
    }

    // Refresco ESTABLE: editar una foto, un nombre o una fecha NO reordena
    // el árbol. Se refrescan los datos de las tarjetas visibles y solo se
    // AÑADE lo genuinamente nuevo (persona/relación recién creada) — la
    // forma existente se conserva y la persona editada se ancla en pantalla.
    renderer.fetchGraphData(graphUrl, paramsFor(target)).then((graph) => {
      if (!graph) {
        return;
      }
      const anchorBefore = renderer.screenPointOf(target);
      const freshById = new Map(graph.nodes.map((n) => [n.id, n]));
      mergedGraph.nodes.forEach((n) => {
        const fresh = freshById.get(n.id);
        if (fresh) {
          Object.assign(n, {
            label: fresh.label,
            lifespan: fresh.lifespan,
            thumbnail: fresh.thumbnail,
            sex: fresh.sex,
            pending: fresh.pending,
            limited: fresh.limited,
            canAddMedia: fresh.canAddMedia,
            canComplete: fresh.canComplete,
            add: fresh.add,
            url: fresh.url,
            hasMore: fresh.hasMore,
            noParents: fresh.noParents,
            celebration: fresh.celebration,
          });
        }
      });
      mergeGraph(graph, target);
      renderMerged(mergedGraph);
      renderer.restoreView(view);
      renderer.holdAnchor(target, anchorBefore);
      finish();
    });
  };

  const onOpSettled = (event) => {
    const { op, result } = event.detail;
    if (!shellEl.isConnected || result.stale) {
      return;
    }
    if (result.status !== 'accepted' && result.status !== 'pending') {
      return;
    }
    // The record changed: fact ids may have rotated, so block the panel's
    // inline editors until fresh detail is painted.
    panelStale = true;
    if (op.deletedXref && op.deletedXref === currentXref) {
      // The selected person is gone: switch to the fallback BEFORE the
      // refresh runs, so neither graph nor detail fetch the deleted record.
      currentXref = op.fallbackXref || rootXref;
      if (rootLabelEl && op.fallbackLabel) {
        rootLabelEl.textContent = op.fallbackLabel;
      }
      editRefreshTarget = null;
    } else {
      editRefreshTarget = result.newXref || editRefreshTarget;
    }
    editRefreshTopology = editRefreshTopology || !!op.topology || !!op.deletedXref;
    window.clearTimeout(editRefreshTimer);
    editRefreshTimer = window.setTimeout(runEditRefresh, 300);
  };
  editService.addEventListener('op:settled', onOpSettled);

  // Jump to a trail position (used by popstate replay and, when history is
  // unavailable, by the arrows/breadcrumbs directly). Never pushes a new entry.
  const goToPos = (n) => {
    if (n < 0 || n >= trail.length) {
      return;
    }
    pos = n;
    const entry = trail[n];
    suppressHistory = true;
    // Cada salto se reproduce con su MODO: un re-root vuelve a re-enraizar
    // (el árbol vuelve a la forma que tenía), un salto aditivo hace merge.
    selectIndividual(entry.xref, entry.label, entry.mode === 'reroot' ? { reRoot: true } : {});
    suppressHistory = false;
    updateNavUi();
  };

  const onNavPop = (e) => {
    const st = e.state;
    if (st && st.itreeNav) {
      goToPos(st.pos);
    } else if (st && st.itreeModal) {
      // The overlay boundary entry stands for the root (position 0).
      goToPos(0);
    } else if (!onClose) {
      // Standalone page: the base entry is the root; in an overlay the modal
      // owner's own popstate handler performs the close.
      goToPos(0);
    }
  };
  if (canHistory) {
    window.addEventListener('popstate', onNavPop);
  }

  const navBack = () => (canHistory ? window.history.back() : goToPos(pos - 1));
  const navForward = () => (canHistory ? window.history.forward() : goToPos(pos + 1));

  if (backBtn) {
    backBtn.addEventListener('click', navBack);
  }
  if (forwardBtn) {
    forwardBtn.addEventListener('click', navForward);
  }
  if (crumbsEl) {
    crumbsEl.addEventListener('click', (e) => {
      const btn = e.target.closest('[data-itree-crumb]');
      if (!btn) {
        return;
      }
      const i = parseInt(btn.getAttribute('data-itree-crumb'), 10);
      if (Number.isNaN(i) || i === pos) {
        return;
      }
      if (canHistory) {
        window.history.go(i - pos);
      } else {
        goToPos(i);
      }
    });
  }

  // Transient toast used to confirm a copied link (the old share button in the
  // bar is gone; each card now carries its own copy control — see below).
  let toastEl = null;
  let toastTimer = null;
  const showToast = (text) => {
    const stage = shellEl.querySelector('.itree-fs__stage') || shellEl;
    if (!toastEl) {
      toastEl = document.createElement('div');
      toastEl.className = 'itree-toast';
      // Live region: sin esto un lector de pantalla nunca oye la confirmación.
      toastEl.setAttribute('role', 'status');
      toastEl.setAttribute('aria-live', 'polite');
      stage.appendChild(toastEl);
    }
    toastEl.textContent = text;
    toastEl.classList.add('itree-toast--show');
    if (toastTimer) {
      window.clearTimeout(toastTimer);
    }
    toastTimer = window.setTimeout(() => {
      if (toastEl) {
        toastEl.classList.remove('itree-toast--show');
      }
    }, 3000);
  };

  // Icono «expandir familia» de la tarjeta: re-enraizar y avisar de la vuelta.
  renderer.onExpandFamily = (node) => {
    selectIndividual(node.id, node.label, { reRoot: true });
    showToast(t('reRooted').replace('%s', node.label || ''));
  };

  // ── Pedigrí: expansión parcial de rama y popover de hijos de la raíz ──
  renderer.onPedigreeExpand = (xref) => {
    const params = { ...paramsFor(xref), ancestor_depth: String(PED_EXPAND_STEP) };
    renderer.fetchGraphData(graphUrl, params)
      .then((g) => {
        if (!g || viewMode !== 'pedigree') {
          return;
        }
        const root = mergedGraph ? mergedGraph.root : g.root;
        const merged = mergeGraph(g, xref);
        merged.root = root;
        renderer.pedExpanded.add(xref);
        renderMerged(merged);
      });
  };

  let pkidsEl = null;
  let pkidsOpenedAt = 0;
  const closePkids = () => {
    if (pkidsEl) {
      pkidsEl.remove();
      pkidsEl = null;
    }
  };
  renderer.onPickRootChild = (clientX, clientY, children) => {
    closePkids();
    // El click nativo que sigue al tap de apertura no debe cerrarlo.
    pkidsOpenedAt = Date.now();
    if (!children.length) {
      return;
    }
    pkidsEl = document.createElement('div');
    pkidsEl.className = 'itree-pkids';
    children.forEach((child) => {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'itree-pkids__item';
      const dot = document.createElement('span');
      dot.className = `itree-pkids__dot itree-pkids__dot--${sexKey(child.sex)}`;
      btn.appendChild(dot);
      btn.appendChild(document.createTextNode(child.label || child.id));
      btn.addEventListener('click', () => {
        closePkids();
        selectIndividual(child.id, child.label || '');
      });
      pkidsEl.appendChild(btn);
    });
    document.body.appendChild(pkidsEl);
    const rect = pkidsEl.getBoundingClientRect();
    pkidsEl.style.left = `${Math.max(8, Math.min(clientX, window.innerWidth - rect.width - 8))}px`;
    pkidsEl.style.top = `${Math.max(8, Math.min(clientY + 10, window.innerHeight - rect.height - 8))}px`;
  };

  // ── «¿Qué parentesco tenemos?» ───────────────────────────────────
  // Popup con la cadena A (principal) → … → B (seleccionada), calculada por
  // el servidor con el motor de parentescos de webtrees.
  const kinshipPopup = new FormPopup();
  let kinController = null;
  let kinLastData = null;

  const saveKinshipImage = (data) => {
    toastCenter.show({ id: 'itree-export', text: t('preparingImage'), state: 'loading' });
    buildKinshipSvg(data).then((out) => {
      toastCenter.dismiss('itree-export');
      const file = `parentesco-${safeFilename(data.from.name)}-${safeFilename(data.to.name)}.png`;
      downloadPng(out.svg, out.width, out.height, file);
    });
  };

  const openKinshipPopup = (xref) => {
    const url = new URL(relationshipUrl, window.location.origin);
    url.searchParams.set('xref', rootXref);
    url.searchParams.set('xref2', xref);
    const key = url.toString();

    const body = document.createElement('div');
    body.className = 'itree-kin';
    kinLastData = null;

    const paint = (data) => {
      kinLastData = data;
      body.innerHTML = renderKinship(data);
    };
    const fail = () => {
      body.innerHTML = `<p class="itree-kin__msg">${escapeHtml(t('kinshipError'))}</p>`
        + '<button type="button" class="itree-panel__retry" data-itree-kin-retry>'
        + `${escapeHtml(t('retry'))}</button>`;
    };
    const load = () => {
      if (KIN_CACHE.has(key)) {
        paint(KIN_CACHE.get(key));
        return;
      }
      body.innerHTML = `<p class="itree-kin__loading">${escapeHtml(t('loading'))}</p>`;
      kinController = ('AbortController' in window) ? new AbortController() : null;
      const init = { headers: { 'X-Requested-With': 'XMLHttpRequest' } };
      if (kinController) {
        init.signal = kinController.signal;
      }
      fetch(key, init)
        .then((r) => {
          if (!r.ok) {
            throw new Error(`HTTP ${r.status}`);
          }
          return r.json();
        })
        .then((data) => {
          cacheKin(key, data);
          if (kinshipPopup.isOpen()) {
            paint(data);
          }
        })
        .catch((err) => {
          if (err.name === 'AbortError' || !kinshipPopup.isOpen()) {
            return;
          }
          fail();
        });
    };

    body.addEventListener('click', (e) => {
      if (e.target.closest('[data-itree-kin-retry]')) {
        load();
        return;
      }
      const jump = e.target.closest('[data-itree-kin-jump]');
      if (jump) {
        kinshipPopup.close();
        // center: la persona puede no estar en el grafo todavía (mismo gesto
        // que elegir un resultado de búsqueda).
        selectIndividual(jump.getAttribute('data-xref'), jump.getAttribute('data-label') || '', { center: true });
        return;
      }
      if (e.target.closest('[data-itree-kin-save]') && kinLastData) {
        saveKinshipImage(kinLastData);
      }
    });

    kinshipPopup.open({
      title: t('kinshipTitle'),
      content: body,
      // Cerrar en «Cargando…» DEBE abortar el fetch (race del modal).
      onRequestClose: () => {
        if (kinController) {
          kinController.abort();
        }
        return true;
      },
    });
    load();
  };

  const fallbackCopy = (text) => {
    try {
      const ta = document.createElement('textarea');
      ta.value = text;
      ta.setAttribute('readonly', '');
      ta.style.position = 'absolute';
      ta.style.left = '-9999px';
      document.body.appendChild(ta);
      ta.select();
      document.execCommand('copy');
      document.body.removeChild(ta);
      showToast(isEs ? '¡Enlace copiado!' : 'Link copied!');
    } catch (err) {
      // Clipboard unavailable; nothing else we can do.
    }
  };

  // Copy a shareable deep-link to one person's tree (used by the per-card button).
  const copyPersonLink = (xref) => {
    if (!treeUrl) {
      return;
    }
    const url = new URL(treeUrl, window.location.origin);
    url.searchParams.set('xref', xref);
    const link = url.toString();
    const ok = () => showToast(isEs ? '¡Enlace copiado!' : 'Link copied!');
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(link).then(ok).catch(() => fallbackCopy(link));
    } else {
      fallbackCopy(link);
    }
  };

  renderer.onCopyLink = (node) => copyPersonLink(node.id);
  // Phantom spouse: complete the family through the in-tree form. Without an
  // operations context (or an unresolved family) the card stays inert.
  renderer.onCreate = (node) => {
    if (!operations || !node.famId) {
      return;
    }
    const fam = mergedGraph && mergedGraph.families
      ? mergedGraph.families.find((f) => f.id === node.famId)
      : null;
    const anchor = fam ? (fam.husb || fam.wife) : null;
    if (anchor) {
      operations.completePhantom(anchor, node.famId);
    }
  };
  // Only assigned with an edit context: the renderer draws the camera button
  // solely when onAddMedia exists.
  if (operations) {
    renderer.onAddMedia = (node) => operations.addMedia(node.id, node.label);
    // Hueco «Añadir padre/madre» sobre un ancestro sin padres: con rol (los
    // placeholders del pedigrí lo traen) va directo al alta; sin rol, menú.
    renderer.onAddParents = (node, clientX, clientY) => {
      const child = mergedGraph && mergedGraph.nodes
        ? mergedGraph.nodes.find((n) => n.id === node.childId)
        : null;
      const childLabel = child ? child.label : '';
      if (node.role === 'father' || node.role === 'mother') {
        operations.addRelative(node.childId, node.role, childLabel);
        return;
      }
      // eslint-disable-next-line no-use-before-define
      openTreeMenu(childLabel, [
        { label: t('addFather'), run: () => operations.addRelative(node.childId, 'father', childLabel) },
        { label: t('addMother'), run: () => operations.addRelative(node.childId, 'mother', childLabel) },
      ], clientX, clientY);
    };
  }

  // ── Contextual popovers (add-relative "+", relation lines) ──────
  // A small menu anchored at the click point inside the shell; every option
  // hands off to an operations flow. items = [{ label, danger?, run }].
  let treeMenuEl = null;
  let treeMenuTrigger = null;
  const closeTreeMenu = () => {
    if (treeMenuEl) {
      treeMenuEl.remove();
      treeMenuEl = null;
      // Devuelve el foco a quien abrió el menú (si sigue en el DOM): antes
      // caía a <body> y el usuario de teclado quedaba perdido.
      if (treeMenuTrigger && treeMenuTrigger.isConnected && treeMenuTrigger.focus) {
        treeMenuTrigger.focus({ preventScroll: true });
      }
      treeMenuTrigger = null;
    }
  };
  const openTreeMenu = (heading, items, clientX, clientY) => {
    closeTreeMenu();
    if (!items.length) {
      return;
    }
    treeMenuTrigger = document.activeElement;
    const menu = document.createElement('div');
    const hasRows = items.some((it) => it.el);
    menu.className = hasRows ? 'itree-menu itree-menu--edit' : 'itree-menu';
    menu.setAttribute('role', 'menu');
    // No heading for the relation popover: its rows already name everyone,
    // each titled by their role.
    if (heading) {
      const head = document.createElement('div');
      head.className = 'itree-menu__head';
      head.textContent = heading;
      menu.appendChild(head);
    }
    items.forEach((it) => {
      // Prebuilt rows (inline relation editor) mount as-is; plain items
      // become the usual menu buttons.
      if (it.el) {
        menu.appendChild(it.el);
        return;
      }
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = it.danger ? 'itree-menu__item itree-menu__item--danger' : 'itree-menu__item';
      btn.setAttribute('role', 'menuitem');
      btn.textContent = it.label;
      btn.addEventListener('click', () => {
        closeTreeMenu();
        it.run();
      });
      menu.appendChild(btn);
    });

    // Position within the shell, flipping if it would spill off the edges.
    menu.style.visibility = 'hidden';
    shellEl.appendChild(menu);
    treeMenuEl = menu;
    const rect = shellEl.getBoundingClientRect();
    let left = clientX - rect.left + 8;
    let top = clientY - rect.top + 8;
    const mw = menu.offsetWidth;
    const mh = menu.offsetHeight;
    if (left + mw > rect.width - 8) {
      left = clientX - rect.left - mw - 8;
    }
    if (top + mh > rect.height - 8) {
      top = clientY - rect.top - mh - 8;
    }
    menu.style.left = `${Math.max(8, left)}px`;
    menu.style.top = `${Math.max(8, top)}px`;
    menu.style.visibility = '';

    // Dismiss on outside click or Escape.
    window.setTimeout(() => {
      const onDoc = (e) => {
        if (treeMenuEl && !treeMenuEl.contains(e.target)) {
          closeTreeMenu();
          document.removeEventListener('pointerdown', onDoc, true);
        }
      };
      document.addEventListener('pointerdown', onDoc, true);
    }, 0);
    menu.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') {
        closeTreeMenu();
        return;
      }
      // Patrón ARIA de menú: flechas y Home/End entre los controles.
      if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(e.key)) {
        return;
      }
      const focusables = [...menu.querySelectorAll('button')]
        .filter((b) => !b.disabled && b.offsetParent !== null);
      if (!focusables.length) {
        return;
      }
      e.preventDefault();
      const cur = focusables.indexOf(document.activeElement);
      let next = 0;
      if (e.key === 'ArrowDown') {
        next = cur < focusables.length - 1 ? cur + 1 : 0;
      } else if (e.key === 'ArrowUp') {
        next = cur > 0 ? cur - 1 : focusables.length - 1;
      } else if (e.key === 'End') {
        next = focusables.length - 1;
      }
      focusables[next].focus({ preventScroll: true });
    });
    // Focus the menu itself, never its first control: programmatic focus on
    // a pencil painted it brass (:focus-visible) as if it were pre-selected.
    menu.tabIndex = -1;
    menu.focus();
  };

  // ── Add-relative menu ────────────────────────────────────────────
  // The "+" under an editable card opens this small popover: pick a relation
  // and the matching in-tree form opens.
  renderer.onAddRelative = (node, clientX, clientY) => {
    if (!node.add || !operations) {
      closeTreeMenu();
      return;
    }
    // Every option opens our in-tree forms; endpoint choice and validation
    // happen after the person's EditContext arrives.
    const kinds = [
      { kind: 'father', label: t('addFather') },
      { kind: 'mother', label: t('addMother') },
      { kind: 'spouse', label: t('addSpouse') },
      { kind: 'child', label: t('addChild') },
      { kind: 'sibling', label: t('addSibling') },
    ];
    openTreeMenu(node.label, kinds.map((it) => ({
      label: it.label,
      run: () => operations.addRelative(node.id, it.kind, node.label),
    })), clientX, clientY);
  };

  // ── Relation-line menu ───────────────────────────────────────────
  // Clicking a relation line (couple bar, filiation elbow, sibling link)
  // lists the individuals of the relation right in the popover: each row has
  // a pencil that unfolds an IN-PLACE picker (search + accept/cancel) — no
  // modal involved. Severing options stay as plain menu items below.
  if (operations) {
    // resolver() memoizes the EditContext fetch (prefetched on menu open so
    // the picker is usually ready by the time a pencil is clicked).
    const buildMemberRow = (member, resolver, closeOthers) => {
      const row = document.createElement('div');
      row.className = 'itree-menurow';

      const main = document.createElement('div');
      main.className = 'itree-menurow__main';
      const text = document.createElement('div');
      text.className = 'itree-menurow__text';
      if (member.role) {
        const role = document.createElement('span');
        role.className = 'itree-menurow__role';
        role.textContent = member.role;
        text.appendChild(role);
      }
      const name = document.createElement('span');
      name.className = 'itree-menurow__name';
      name.textContent = member.label;
      name.title = member.label;
      text.appendChild(name);
      main.appendChild(text);
      const pencil = document.createElement('button');
      pencil.type = 'button';
      pencil.className = 'itree-menurow__pencil';
      pencil.title = t('edit');
      pencil.setAttribute('aria-label', `${t('edit')} — ${member.label}`);
      pencil.appendChild(menuIcon(PENCIL_PATHS));
      main.appendChild(pencil);
      row.appendChild(main);

      const editor = document.createElement('div');
      editor.className = 'itree-menurow__editor';
      editor.hidden = true;
      row.appendChild(editor);

      const collapse = () => {
        editor.hidden = true;
        editor.textContent = '';
      };

      pencil.addEventListener('click', async () => {
        if (!editor.hidden) {
          collapse();
          return;
        }
        closeOthers(collapse);
        editor.hidden = false;
        editor.textContent = t('loading');
        const resolved = await resolver();
        if (editor.hidden) {
          return; // collapsed (or menu dismissed) while the context loaded
        }
        if (!resolved || resolved.error) {
          editor.textContent = t(resolved && resolved.error ? resolved.error : 'ctxError');
          return;
        }
        editor.textContent = '';

        const mount = document.createElement('div');
        mount.className = 'itree-menurow__search';
        editor.appendChild(mount);
        const actions = document.createElement('div');
        actions.className = 'itree-menurow__actions';
        const okBtn = document.createElement('button');
        okBtn.type = 'button';
        okBtn.className = 'itree-menurow__ok';
        okBtn.title = t('save');
        okBtn.setAttribute('aria-label', t('save'));
        okBtn.appendChild(menuIcon(CHECK_PATHS, 2.4));
        okBtn.disabled = true;
        const noBtn = document.createElement('button');
        noBtn.type = 'button';
        noBtn.className = 'itree-menurow__no';
        noBtn.title = t('cancel');
        noBtn.setAttribute('aria-label', t('cancel'));
        noBtn.appendChild(menuIcon(CROSS_PATHS, 2.4));
        actions.appendChild(okBtn);
        actions.appendChild(noBtn);
        editor.appendChild(actions);
        const errEl = document.createElement('div');
        errEl.className = 'itree-menurow__error';
        errEl.hidden = true;
        editor.appendChild(errEl);

        let picked = null;
        const search = mountPersonSearch(mount, {
          searchUrl: resolved.ctx.actions.search,
          onPick: (person) => {
            picked = person;
            okBtn.disabled = !person;
            errEl.hidden = true;
          },
        });
        search.focus();
        noBtn.addEventListener('click', collapse);
        okBtn.addEventListener('click', () => {
          if (!picked) {
            return;
          }
          const fail = operations.swapMember(resolved, member.xref, picked.xref, member.label);
          if (fail) {
            errEl.textContent = t(fail);
            errEl.hidden = false;
            return;
          }
          closeTreeMenu();
        });
      });

      return { el: row, collapse };
    };

    // Row for a member the family record lacks (empty HUSB/WIFE slot): same
    // anatomy as a member row, but the name reads "Añadir" and the button is
    // a "+" that opens the completing form right away.
    const buildAddRow = (roleLabel, title, run) => {
      const row = document.createElement('div');
      row.className = 'itree-menurow';
      const main = document.createElement('div');
      main.className = 'itree-menurow__main';
      const text = document.createElement('div');
      text.className = 'itree-menurow__text';
      const role = document.createElement('span');
      role.className = 'itree-menurow__role';
      role.textContent = roleLabel;
      text.appendChild(role);
      const name = document.createElement('span');
      name.className = 'itree-menurow__name itree-menurow__name--missing';
      name.textContent = t('addMissing');
      text.appendChild(name);
      main.appendChild(text);
      const plus = document.createElement('button');
      plus.type = 'button';
      plus.className = 'itree-menurow__pencil';
      plus.title = title;
      plus.setAttribute('aria-label', title);
      plus.appendChild(menuIcon(PLUS_PATHS));
      plus.addEventListener('click', () => {
        closeTreeMenu();
        run();
      });
      main.appendChild(plus);
      row.appendChild(main);
      return row;
    };

    renderer.onEdgeSelect = (edge, clientX, clientY) => {
      const famId = edge.famId || '';
      if (!famId) {
        return;
      }
      const labelOf = (xref) => {
        const n = renderer.nodeById ? renderer.nodeById[xref] : null;
        return (n && n.label) || t('unknown');
      };
      const isPhantom = (xref) => !xref || xref.indexOf('__phantom-') === 0;

      // Which individuals sit at the ends of this relation? A family elbow
      // carries its child directly; the other edges carry from/to.
      const ends = edge.childId ? [edge.childId] : [edge.from, edge.to].filter(Boolean);
      const real = ends.filter((x) => !isPhantom(x));
      if (!real.length) {
        return;
      }

      // Anchor = the endpoint whose EditContext lists this family: the child
      // end sees it under famc, a partner or sibling end under fams/famc.
      let childEnd = null;
      if (edge.kind === 'CHILD') {
        childEnd = edge.childId || edge.from;
      } else if (edge.kind === 'PARENT') {
        childEnd = edge.to;
      }
      // Candidate anchors for the EditContext, best first: the child end sees
      // the family under famc; any other real endpoint under fams. Fallbacks
      // matter — one locked endpoint must not veto a family-level action.
      const anchors = childEnd && !isPhantom(childEnd)
        ? [childEnd, ...real.filter((x) => x !== childEnd)]
        : real;

      const graphFams = (renderer.currentGraph && renderer.currentGraph.families) || [];
      const family = graphFams.find((f) => f.id === famId) || null;
      // hasChildren is the record truth from the backend; the children array
      // only lists drawn nodes (clipping can hide real children).
      const childless = family !== null
        && !family.hasChildren
        && (family.children || []).length === 0;

      // Role labels come from the family's HUSB/WIFE slots when known, with
      // the node's sex as fallback.
      const sexOf = (xref) => {
        const n = renderer.nodeById ? renderer.nodeById[xref] : null;
        return (n && n.sex) || 'U';
      };
      const bySex = (xref, male, female, neutral) => {
        if (sexOf(xref) === 'M') {
          return t(male);
        }
        if (sexOf(xref) === 'F') {
          return t(female);
        }
        return t(neutral);
      };
      const coupleRole = (xref) => {
        const s = sexOf(xref);
        if (s === 'U' && family && family.husb === xref) {
          return t('roleHusband');
        }
        if (s === 'U' && family && family.wife === xref) {
          return t('roleWife');
        }
        return bySex(xref, 'roleHusband', 'roleWife', 'roleSpouse');
      };
      const parentRole = (xref) => {
        const s = sexOf(xref);
        if (s === 'U' && family && family.husb === xref) {
          return t('roleFather');
        }
        if (s === 'U' && family && family.wife === xref) {
          return t('roleMother');
        }
        return bySex(xref, 'roleFather', 'roleMother', 'roleParent');
      };

      // Every individual on the line gets an inline row titled by their role
      // in the relation — a filiation elbow includes the parents too, not
      // just the child the segment points at.
      let members;
      if (edge.kind === 'SPOUSE') {
        members = real.map((x) => ({ xref: x, label: labelOf(x), role: coupleRole(x) }));
      } else if (edge.kind === 'SIBLING') {
        members = real.map((x) => ({
          xref: x, label: labelOf(x), role: bySex(x, 'roleBrother', 'roleSister', 'roleSibling'),
        }));
      } else {
        members = [];
        if (childEnd && !isPhantom(childEnd)) {
          members.push({
            xref: childEnd,
            label: labelOf(childEnd),
            role: bySex(childEnd, 'roleSon', 'roleDaughter', 'roleChild'),
          });
        }
        const parentXrefs = edge.childId && family
          ? (family.parents || [])
          : ends.filter((x) => x !== childEnd);
        parentXrefs.filter((x) => !isPhantom(x)).forEach((x) => {
          if (!members.some((m) => m.xref === x)) {
            members.push({ xref: x, label: labelOf(x), role: parentRole(x) });
          }
        });
      }

      // One shared EditContext fetch for every row, prefetched right away so
      // the picker is usually ready by the first pencil click.
      let resolvedPromise = null;
      const resolver = () => {
        if (!resolvedPromise) {
          resolvedPromise = operations
            .resolveFamily(anchors, famId)
            .catch(() => ({ error: 'ctxError' }));
        }
        return resolvedPromise;
      };
      resolver();

      // Only one row unfolds at a time.
      const collapses = [];
      const closeOthers = (mine) => collapses.forEach((c) => {
        if (c !== mine) {
          c();
        }
      });

      const items = members.map((m) => {
        const rowApi = buildMemberRow(m, resolver, closeOthers);
        collapses.push(rowApi.collapse);
        return { el: rowApi.el };
      });
      // Empty HUSB/WIFE slot in the record (phantom drawn or not): list the
      // missing member as its own row with an inline "+" to add them here.
      // The role reads "Padre/Madre" (or "Cónyuge") on purpose — which slot
      // is empty is a record detail; the person to add can be either.
      if (family && edge.kind !== 'SIBLING' && (!family.husb || !family.wife)) {
        const anchor = family.husb || family.wife;
        if (anchor) {
          const filiation = edge.kind !== 'SPOUSE';
          const roleLabel = t(filiation ? 'roleParentEither' : 'roleSpouse');
          const title = filiation ? t('addParentEither') : t('completeSpouse');
          items.push({
            el: buildAddRow(roleLabel, title, () => operations.completePhantom(anchor, famId)),
          });
        }
      }
      // Estado de la pareja: marcar el divorcio de una unión existente.
      if (edge.kind === 'SPOUSE' && famId) {
        const famData = mergedGraph && mergedGraph.families
          ? mergedGraph.families.find((f) => f.id === famId)
          : null;
        const alreadyDiv = !!(famData && famData.marriage && famData.marriage.status === 'DIV');
        if (!alreadyDiv) {
          const coupleLabel = ends.filter((x) => !isPhantom(x)).map(labelOf).join(' × ');
          items.push({
            label: t('markDivorce'),
            run: () => operations.markDivorce(anchors, famId, coupleLabel),
          });
        }
      }
      if (edge.kind === 'SPOUSE' && childless && real.length === ends.length) {
        // A childless union can be deleted whole; with children you pick
        // which member leaves, so no filiation is silently dropped.
        items.push({
          label: t('deleteRelation'),
          danger: true,
          run: () => operations.deleteUnion(anchors, famId),
        });
      } else {
        real.forEach((x) => {
          items.push({
            label: `${t('removePerson')} ${labelOf(x)}`,
            danger: true,
            run: () => operations.removeMember(anchors, famId, x, labelOf(x)),
          });
        });
      }
      openTreeMenu(null, items, clientX, clientY);
    };
  }

  // ── Name search ──────────────────────────────────────────────────
  // Debounced lookup against the Search endpoint (matches given names and
  // surnames server-side). Selecting a result re-roots the tree like any node.
  let searchController = null;
  let searchTimer = null;
  let searchActive = -1;
  // Definido más abajo (bloque visualViewport); declarado aquí porque
  // renderSearch lo invoca al mostrar resultados.
  let onVvResize = null;

  const hideSearch = () => {
    if (searchResults) {
      searchResults.hidden = true;
      searchResults.innerHTML = '';
    }
    searchActive = -1;
  };

  // Línea de contexto bajo cada resultado: lugar de nacimiento y padres — lo
  // único que distingue a dos homónimos («José García (1900-1980)» ×2).
  const searchContext = (p) => {
    const bits = [];
    if (p.birthPlace) {
      bits.push(p.birthPlace);
    }
    if (Array.isArray(p.parents) && p.parents.length) {
      let rel = t('childOfU');
      if (p.sex === 'M') {
        rel = t('childOfM');
      } else if (p.sex === 'F') {
        rel = t('childOfF');
      }
      bits.push(`${rel} ${p.parents.join(` ${t('andJoin')} `)}`);
    }
    return bits.join(' · ');
  };

  const renderSearch = (payload) => {
    if (!searchResults) {
      return;
    }
    // Acepta el formato nuevo {results, hasMore} y el antiguo (array plano).
    const items = Array.isArray(payload) ? payload : (payload && payload.results) || [];
    const hasMore = !Array.isArray(payload) && !!(payload && payload.hasMore);
    if (!items.length) {
      const none = isEs ? 'Sin resultados' : 'No results';
      searchResults.innerHTML = `<div class="itree-sr__empty">${escapeHtml(none)}</div>`;
      searchResults.hidden = false;
      return;
    }
    let html = '';
    items.forEach((p, i) => {
      const life = p.lifespan ? `<span class="itree-sr__life">${escapeHtml(p.lifespan)}</span>` : '';
      const dot = `<i class="itree-sr__dot itree-sr__dot--${sexKey(p.sex)}" aria-hidden="true"></i>`;
      const ctxText = searchContext(p);
      const ctx = ctxText ? `<span class="itree-sr__ctx">${escapeHtml(ctxText)}</span>` : '';
      html += `<button type="button" class="itree-sr" role="option" id="itree-sr-${i}" data-xref="${escapeHtml(p.xref)}" data-label="${escapeHtml(p.name)}" data-idx="${i}">${dot}<span class="itree-sr__name">${escapeHtml(p.name)}</span>${life}${ctx}</button>`;
    });
    if (hasMore) {
      html += `<div class="itree-sr__more">${escapeHtml(t('searchMoreHint'))}</div>`;
    }
    searchResults.innerHTML = html;
    searchResults.hidden = false;
    searchActive = -1;
    if (onVvResize) {
      onVvResize();
    }
  };

  // Estado transitorio del desplegable («Buscando…» / error). Un fallo del
  // servidor NUNCA debe pintarse como «Sin resultados»: la usuaria concluiría
  // que esa persona no está en el árbol.
  const showSearchNotice = (text) => {
    if (!searchResults) {
      return;
    }
    searchResults.innerHTML = `<div class="itree-sr__empty">${escapeHtml(text)}</div>`;
    searchResults.hidden = false;
    searchActive = -1;
  };

  const runSearch = (term) => {
    if (!searchUrl) {
      return;
    }
    const url = new URL(searchUrl, window.location.origin);
    url.searchParams.set('q', term);
    if (searchController) {
      searchController.abort();
    }
    searchController = ('AbortController' in window) ? new AbortController() : null;
    const init = { headers: { 'X-Requested-With': 'XMLHttpRequest' } };
    if (searchController) {
      init.signal = searchController.signal;
    }
    showSearchNotice(t('searching'));
    fetch(url.toString(), init)
      .then((r) => {
        if (!r.ok) {
          throw new Error(`HTTP ${r.status}`);
        }
        return r.json();
      })
      .then((payload) => renderSearch(payload))
      .catch((err) => {
        if (err.name !== 'AbortError') {
          showSearchNotice(t('searchFailed'));
        }
      });
  };

  const pickSearch = (xref, label) => {
    selectIndividual(xref, label, { center: true });
    if (searchInput) {
      searchInput.value = '';
    }
    hideSearch();
  };

  // El teclado virtual no encoge dvh: capar la lista de resultados a la
  // parte realmente visible mientras se escribe.
  if (searchInput && searchResults && window.visualViewport) {
    onVvResize = () => {
      if (searchResults.hidden) {
        searchResults.style.maxHeight = '';
        return;
      }
      const { top } = searchResults.getBoundingClientRect();
      searchResults.style.maxHeight = `${Math.max(120, window.visualViewport.height - top - 12)}px`;
    };
    window.visualViewport.addEventListener('resize', onVvResize);
  }

  if (searchInput) {
    // Patrón combobox: sin esto un lector de pantalla no oía ni que hay
    // resultados ni cuál está resaltado con las flechas.
    searchInput.setAttribute('role', 'combobox');
    searchInput.setAttribute('aria-expanded', 'false');
    searchInput.setAttribute('aria-autocomplete', 'list');
    if (searchResults) {
      if (!searchResults.id) {
        searchResults.id = 'itree-search-listbox';
      }
      searchInput.setAttribute('aria-controls', searchResults.id);
      const srObserver = new MutationObserver(() => {
        searchInput.setAttribute('aria-expanded', searchResults.hidden ? 'false' : 'true');
      });
      srObserver.observe(searchResults, { attributes: true, attributeFilter: ['hidden'] });
    }
    searchInput.addEventListener('input', () => {
      const term = searchInput.value.trim();
      if (searchTimer) {
        window.clearTimeout(searchTimer);
      }
      if (term.length < 2) {
        hideSearch();
        return;
      }
      searchTimer = window.setTimeout(() => runSearch(term), 220);
    });

    searchInput.addEventListener('keydown', (e) => {
      const opts = searchResults ? [...searchResults.querySelectorAll('.itree-sr')] : [];
      if (!searchResults || searchResults.hidden || !opts.length) {
        if (e.key === 'Escape' && searchInput.value) {
          e.stopPropagation();
          searchInput.value = '';
          hideSearch();
        }
        return;
      }
      if (e.key === 'ArrowDown') {
        e.preventDefault();
        searchActive = Math.min(searchActive + 1, opts.length - 1);
      } else if (e.key === 'ArrowUp') {
        e.preventDefault();
        searchActive = Math.max(searchActive - 1, 0);
      } else if (e.key === 'Enter') {
        e.preventDefault();
        const el = opts[searchActive] || opts[0];
        if (el) {
          pickSearch(el.getAttribute('data-xref'), el.getAttribute('data-label') || '');
        }
        return;
      } else if (e.key === 'Escape') {
        e.stopPropagation();
        hideSearch();
        return;
      } else {
        return;
      }
      opts.forEach((el, i) => el.classList.toggle('itree-sr--active', i === searchActive));
      if (searchInput) {
        if (searchActive >= 0 && opts[searchActive]) {
          searchInput.setAttribute('aria-activedescendant', opts[searchActive].id);
        } else {
          searchInput.removeAttribute('aria-activedescendant');
        }
      }
    });
  }

  if (searchResults) {
    searchResults.addEventListener('click', (e) => {
      const btn = e.target.closest('.itree-sr[data-xref]');
      if (!btn) {
        return;
      }
      pickSearch(btn.getAttribute('data-xref'), btn.getAttribute('data-label') || '');
    });
  }

  // Legend popover behind the "i" button next to the options gear.
  const closeLegend = () => {
    if (legendPop && !legendPop.hidden) {
      legendPop.hidden = true;
      legendToggle.setAttribute('aria-expanded', 'false');
      shellEl.classList.remove('itree-fs--legend-open');
    }
  };
  if (legendToggle && legendPop) {
    legendToggle.addEventListener('click', (e) => {
      e.stopPropagation();
      const open = legendPop.hidden;
      legendPop.hidden = !open;
      legendToggle.setAttribute('aria-expanded', open ? 'true' : 'false');
      // The popover unfolds right over the minimap corner: fade the minimap
      // out while the legend is open so the two never overlap.
      shellEl.classList.toggle('itree-fs--legend-open', open);
    });
  }

  // ── Control «Generaciones» de la barra ──────────────────────────
  // Cara visible del nivel de parentesco: slider 1..5+. (El check «Mostrar
  // primos» se retiró: la poda de ascendencia colateral ya decide qué
  // parientes se ven y ambos controles se contradecían.)
  // Los selects antiguos del panel de opciones quedan ocultos como almacén:
  // este control los escribe y dispara su change (recarga + preferencias).
  const gensWrap = shellEl.querySelector('[data-itree-gens]');
  const gensToggle = shellEl.querySelector('[data-itree-gens-toggle]');
  const gensPop = shellEl.querySelector('[data-itree-gens-pop]');
  const gensValue = shellEl.querySelector('[data-itree-gens-value]');
  const gensRange = shellEl.querySelector('[data-itree-gens-range]');

  const gensTitle = shellEl.querySelector('[data-itree-gens-title]');
  const gensMarks = shellEl.querySelector('[data-itree-gens-marks]');
  const gensTitleTree = gensTitle ? gensTitle.textContent : '';
  const gensMarksTree = gensMarks ? gensMarks.innerHTML : '';

  const gensFromLevel = () => {
    const lvl = parseInt(linkLevel.value, 10) || 0;
    return (lvl >= 1 && lvl <= 4) ? lvl : 5;
  };
  // El chip «Generaciones» cambia de significado en pedigrí: controla la
  // profundidad de ancestros (pedDepth 2..6 → 3..7 generaciones visibles).
  const syncGensUi = () => {
    if (!gensWrap) {
      return;
    }
    if (viewMode === 'pedigree') {
      if (gensTitle) {
        gensTitle.textContent = t('gensAncestorsTitle');
      }
      if (gensMarks) {
        gensMarks.innerHTML = '<span>3</span><span>4</span><span>5</span><span>6</span><span>7</span>';
      }
      if (gensRange) {
        gensRange.value = String(pedDepth - 1);
      }
      if (gensValue) {
        gensValue.textContent = String(pedDepth + 1);
      }
      return;
    }
    if (gensTitle) {
      gensTitle.textContent = gensTitleTree;
    }
    if (gensMarks) {
      gensMarks.innerHTML = gensMarksTree;
    }
    const v = gensFromLevel();
    if (gensRange) {
      gensRange.value = String(v);
    }
    if (gensValue) {
      gensValue.textContent = v >= 5 ? '5+' : String(v);
    }
  };
  const closeGens = () => {
    if (gensPop && !gensPop.hidden) {
      gensPop.hidden = true;
      gensToggle.setAttribute('aria-expanded', 'false');
      return true;
    }
    return false;
  };
  if (gensWrap && gensToggle && gensPop) {
    gensToggle.addEventListener('click', (e) => {
      e.stopPropagation();
      const open = gensPop.hidden;
      gensPop.hidden = !open;
      gensToggle.setAttribute('aria-expanded', open ? 'true' : 'false');
    });
    const gensCloseBtn = shellEl.querySelector('[data-itree-gens-close]');
    if (gensCloseBtn) {
      gensCloseBtn.addEventListener('click', () => closeGens());
    }
    if (gensRange) {
      gensRange.addEventListener('input', () => {
        const v = parseInt(gensRange.value, 10) || 4;
        if (gensValue) {
          // En pedigrí el valor mostrado son las generaciones visibles.
          if (viewMode === 'pedigree') {
            gensValue.textContent = String(v + 2);
          } else {
            gensValue.textContent = v >= 5 ? '5+' : String(v);
          }
        }
      });
      gensRange.addEventListener('change', () => {
        const v = parseInt(gensRange.value, 10) || 4;
        if (viewMode === 'pedigree') {
          pedDepth = v + 1;
          // eslint-disable-next-line no-use-before-define
          savePrefs();
          loadGraph().then((g) => {
            if (g) {
              renderer.refit(currentXref);
            }
          });
          syncGensUi();
          return;
        }
        linkLevel.value = String(v >= 5 ? 6 : v);
        linkLevel.dispatchEvent(new Event('change', { bubbles: true }));
        syncGensUi();
      });
    }
  }

  const optionsWrap = shellEl.querySelector('[data-itree-options]');
  // Tooltips estilizados: los title nativos de barra y botonera pasan a
  // data-tip (CSS ::after inmediato); el title se retira para no duplicar.
  shellEl.querySelectorAll('.itree-fs__bar [title], .itree-fs__zoom [title]').forEach((el2) => {
    el2.setAttribute('data-tip', el2.getAttribute('title'));
    el2.removeAttribute('title');
  });

  // ── Tema claro/oscuro ────────────────────────────────────────────
  // Sigue el tema del sistema operativo hasta que el usuario lo fuerce con
  // el botón (persistente en el navegador). La clase va en <body> porque
  // los popups/menús/toasts se montan como overlays fuera del shell.
  const THEME_KEY = 'itree:theme';
  const themeBtn = shellEl.querySelector('[data-itree-theme]');
  const themeMq = window.matchMedia ? window.matchMedia('(prefers-color-scheme: light)') : null;
  const applyTheme = (light, animate = false) => {
    // Cross-fade de 500ms al conmutar (clase temporal que activa las
    // transiciones de color): sin ella el salto era muy brusco.
    const reduced = window.matchMedia
      && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    if (animate && !reduced) {
      document.body.classList.add('itree-theme-fading');
      window.setTimeout(() => document.body.classList.remove('itree-theme-fading'), 560);
    }
    document.body.classList.toggle('itree-theme-light', !!light);
    if (themeBtn) {
      const label = light ? t('themeToDark') : t('themeToLight');
      themeBtn.setAttribute('aria-label', label);
      themeBtn.setAttribute('aria-checked', light ? 'true' : 'false');
      themeBtn.setAttribute('data-tip', label);
    }
  };
  let storedTheme = null;
  try {
    storedTheme = window.localStorage.getItem(THEME_KEY);
  } catch (err) {
    // sin almacenamiento: se sigue al sistema
  }
  applyTheme(storedTheme ? storedTheme === 'light' : !!(themeMq && themeMq.matches));
  if (themeBtn) {
    themeBtn.addEventListener('click', () => {
      const light = !document.body.classList.contains('itree-theme-light');
      applyTheme(light, true);
      try {
        window.localStorage.setItem(THEME_KEY, light ? 'light' : 'dark');
      } catch (err) {
        // sin almacenamiento: el cambio vale para esta sesión
      }
    });
  }
  const onThemeMq = (e) => {
    let s = null;
    try {
      s = window.localStorage.getItem(THEME_KEY);
    } catch (err) {
      s = null;
    }
    if (!s) {
      applyTheme(e.matches);
    }
  };
  if (themeMq && themeMq.addEventListener) {
    themeMq.addEventListener('change', onThemeMq);
  }

  // Desplegable de vistas (junto al contador): cierre compartido por el
  // click-fuera, la cascada de Escape y la elección de una opción.
  const closeViews = () => {
    if (viewsPop && !viewsPop.hidden) {
      viewsPop.hidden = true;
      if (viewsToggle) {
        viewsToggle.setAttribute('aria-expanded', 'false');
      }
      return true;
    }
    return false;
  };

  const onDocClick = (e) => {
    if (searchWrap && !searchWrap.contains(e.target)) {
      hideSearch();
    }
    if (legendWrap && !legendWrap.contains(e.target)) {
      closeLegend();
    }
    if (gensWrap && !gensWrap.contains(e.target)) {
      closeGens();
    }
    if (pkidsEl && !pkidsEl.contains(e.target) && Date.now() - pkidsOpenedAt > 300) {
      closePkids();
    }
    const viewsWrap = shellEl.querySelector('[data-itree-views]');
    if (viewsWrap && !viewsWrap.contains(e.target)) {
      closeViews();
    }
    if (optionsWrap && !optionsWrap.contains(e.target)
        && shellEl.classList.contains('itree-fs--options-open')) {
      shellEl.classList.remove('itree-fs--options-open');
      toggleBtn.setAttribute('aria-expanded', 'false');
    }
  };
  document.addEventListener('click', onDocClick);

  if (panelCollapseBtn) {
    panelCollapseBtn.addEventListener('click', () => {
      panelUserCollapsed = true;
      closePanel();
    });
  }

  if (panelOpenBtn) {
    panelOpenBtn.addEventListener('click', () => {
      panelUserCollapsed = false;
      openPanel();
    });
  }

  // Mobile bottom-sheet grip: dragging resizes the sheet live (it follows the
  // finger); releasing below the close threshold closes it — the grip line
  // turns brass as a warning while inside that zone. A plain tap toggles
  // between the compact peek and the expanded height.
  if (panelGrip && panel) {
    const SHEET_CLOSE_H = 150; // minimum sheet height; released below the snap band → close
    // Snap tolerance (px): releasing within this distance of SHEET_CLOSE_H —
    // above OR below — settles the sheet exactly at the minimum height, so
    // nobody has to hunt for it by hand. Tune this value freely.
    const SHEET_SNAP_PX = 5;
    const sheetMax = () => Math.round(window.innerHeight * 0.86);
    const sheetDefault = () => Math.round(window.innerHeight * 0.38);
    let sheetLastH = 0; // last height the user settled on (0 = CSS default)
    let drag = null;

    const setSheetH = (h) => panel.style.setProperty('--itree-sheet-h', `${h}px`);
    const endResizing = () => {
      panel.classList.remove('is-resizing');
      panel.classList.remove('is-closing-hint');
    };

    panelGrip.addEventListener('pointerdown', (e) => {
      drag = {
        startY: e.clientY,
        startH: panel.getBoundingClientRect().height,
        moved: false,
      };
      panel.classList.add('is-resizing');
      try {
        panelGrip.setPointerCapture(e.pointerId);
      } catch (err) {
        // Stale/synthetic pointer: dragging still works while over the grip.
      }
    });

    panelGrip.addEventListener('pointermove', (e) => {
      if (!drag) {
        return;
      }
      const dy = drag.startY - e.clientY; // finger up = sheet grows
      if (Math.abs(dy) > 4) {
        drag.moved = true;
      }
      const h = Math.max(80, Math.min(sheetMax(), drag.startH + dy));
      drag.lastH = h; // decision source on release: rendering may lag a frame
      setSheetH(h);
      // Brass only where releasing really closes — inside the snap band the
      // sheet settles at the minimum instead, so no warning there.
      panel.classList.toggle('is-closing-hint', h < SHEET_CLOSE_H - SHEET_SNAP_PX);
    });

    panelGrip.addEventListener('pointerup', () => {
      if (!drag) {
        return;
      }
      const { startH, moved, lastH } = drag;
      drag = null;
      endResizing();

      // The brass hint promises "release to close": honour it FIRST, even when
      // the movement was too small to count as a drag. From a near-minimum
      // height a 3px nudge crosses the threshold — treating that as a tap
      // would toggle the sheet to full height instead of closing it.
      const h = lastH || startH;
      if (h < SHEET_CLOSE_H - SHEET_SNAP_PX) {
        panelUserCollapsed = true;
        closePanel();
        // Next open lands on the last comfortable height, not this sliver.
        setSheetH(sheetLastH || sheetDefault());
        return;
      }

      // Released near the minimum (± the snap band): settle exactly on it —
      // the 0.18s height transition makes the magnet visible.
      if (moved && h <= SHEET_CLOSE_H + SHEET_SNAP_PX) {
        sheetLastH = SHEET_CLOSE_H;
        setSheetH(SHEET_CLOSE_H);
        return;
      }

      if (!moved) {
        // Tap: toggle compact peek ↔ expanded.
        const next = startH < (sheetDefault() + sheetMax()) / 2 ? sheetMax() : sheetDefault();
        sheetLastH = next;
        setSheetH(next);
        return;
      }

      sheetLastH = h;
    });

    panelGrip.addEventListener('pointercancel', () => {
      if (!drag) {
        return;
      }
      setSheetH(drag.startH); // cancelled mid-drag: restore the height
      drag = null;
      endResizing();
    });
  }

  // ── Media lightbox ───────────────────────────────────────────────
  // A viewer over `currentMedia`; opened from the panel avatar or gallery.
  let lightboxIndex = 0;

  const lightboxOpen = () => !!(lightbox && !lightbox.hidden);

  const showMedia = (i) => {
    if (!lightbox || !currentMedia.length) {
      return;
    }
    lightboxIndex = (i + currentMedia.length) % currentMedia.length;
    const item = currentMedia[lightboxIndex];
    lightboxImg.src = item.full || item.thumb || '';
    lightboxImg.alt = item.title || '';
    if (lightboxCaption) {
      lightboxCaption.textContent = item.title || '';
    }
    const many = currentMedia.length > 1;
    if (lightboxPrevBtn) {
      lightboxPrevBtn.style.display = many ? '' : 'none';
    }
    if (lightboxNextBtn) {
      lightboxNextBtn.style.display = many ? '' : 'none';
    }
  };

  let lightboxTrigger = null;
  const openLightbox = (i) => {
    lightboxTrigger = document.activeElement;
    if (!lightbox || !currentMedia.length) {
      return;
    }
    lightbox.hidden = false;
    showMedia(i);
    // aria-modal=true sin mover el foco dejaba al lector de pantalla
    // «fuera» de un diálogo que decía ser modal.
    if (lightboxCloseBtn) {
      lightboxCloseBtn.focus({ preventScroll: true });
    }
  };

  const closeLightbox = () => {
    if (!lightbox) {
      return;
    }
    lightbox.hidden = true;
    lightboxImg.src = '';
    if (lightboxTrigger && lightboxTrigger.isConnected && lightboxTrigger.focus) {
      lightboxTrigger.focus({ preventScroll: true });
    }
    lightboxTrigger = null;
  };

  if (lightboxCloseBtn) {
    lightboxCloseBtn.addEventListener('click', closeLightbox);
  }
  if (lightboxPrevBtn) {
    lightboxPrevBtn.addEventListener('click', () => showMedia(lightboxIndex - 1));
  }
  if (lightboxNextBtn) {
    lightboxNextBtn.addEventListener('click', () => showMedia(lightboxIndex + 1));
  }
  if (lightbox) {
    lightbox.addEventListener('click', (e) => {
      if (e.target === lightbox) {
        closeLightbox();
      }
    });
  }

  if (panel) {
    panel.addEventListener('click', (e) => {
      // Clicks inside an open in-place editor belong to its own handlers.
      if (e.target.closest('.itree-inline')) {
        return;
      }
      const inlineBtn = e.target.closest('[data-itree-inline]');
      if (inlineBtn) {
        e.preventDefault();
        startInlineEdit(inlineBtn.getAttribute('data-itree-inline'));
        return;
      }
      const vitalsBtn = e.target.closest('[data-itree-vitals]');
      if (vitalsBtn) {
        e.preventDefault();
        if (advanced && currentDetail) {
          advanced.open(currentXref, currentDetail, currentDetail.name || '');
        }
        return;
      }
      const addFactBtn = e.target.closest('[data-itree-add-fact]');
      if (addFactBtn) {
        e.preventDefault();
        if (operations) {
          operations.addFact(
            currentXref,
            addFactBtn.getAttribute('data-itree-add-fact'),
            currentDetail ? currentDetail.name : '',
          );
        }
        return;
      }
      if (e.target.closest('.itree-edit')) {
        return;
      }
      const toggle = e.target.closest('[data-itree-section-toggle]');
      if (toggle) {
        const sec = toggle.closest('[data-itree-sec]');
        const collapsed = sec.classList.toggle('is-collapsed');
        toggle.setAttribute('aria-expanded', collapsed ? 'false' : 'true');
        return;
      }
      const media = e.target.closest('[data-itree-media-index]');
      if (media) {
        e.preventDefault();
        openLightbox(parseInt(media.getAttribute('data-itree-media-index'), 10) || 0);
        return;
      }
      const share = e.target.closest('[data-itree-share]');
      if (share) {
        e.preventDefault();
        copyPersonLink(currentXref);
        return;
      }
      const kin = e.target.closest('[data-itree-kinship]');
      if (kin) {
        e.preventDefault();
        openKinshipPopup(currentXref);
        return;
      }
      const fanRe = e.target.closest('[data-itree-fan-recenter]');
      if (fanRe) {
        e.preventDefault();
        selectIndividual(
          fanRe.getAttribute('data-xref'),
          currentDetail ? currentDetail.name : '',
        );
        return;
      }
      const rel = e.target.closest('[data-itree-rel][data-xref]');
      if (!rel) {
        return;
      }
      e.preventDefault();
      selectIndividual(rel.getAttribute('data-xref'), rel.getAttribute('data-label') || '');
    });
  }

  // Cambiar el alcance de generaciones NO cambia de rama: el árbol sigue
  // anclado a su principal vigente. Subir el nivel CONCATENA los parientes
  // nuevos (nadie se mueve); bajarlo poda a los que exceden (el resto queda
  // clavado). Fuera del modo árbol se mantiene la recarga clásica.
  let prevLinkLevel = parseInt(linkLevel.value, 10) || 0;
  linkLevel.addEventListener('change', () => {
    updateLevelControlsVisibility();
    const lvl = parseInt(linkLevel.value, 10) || 0;
    if (viewMode === 'tree') {
      reloadKeepRoot(lvl > prevLinkLevel);
    } else {
      freshLoad();
    }
    prevLinkLevel = lvl;
  });
  if (viewsToggle && viewsPop) {
    viewsToggle.addEventListener('click', (e) => {
      e.stopPropagation();
      const open = viewsPop.hidden;
      viewsPop.hidden = !open;
      viewsToggle.setAttribute('aria-expanded', open ? 'true' : 'false');
    });
  }
  viewChips.forEach((chip) => {
    if (chip.tagName !== 'BUTTON') {
      return; // la opción «Lista» es un enlace normal
    }
    chip.addEventListener('click', () => {
      closeViews();
      if (chip.dataset.itreeView !== viewMode) {
        setViewMode(chip.dataset.itreeView);
      }
    });
  });
  if (fanGensSelect) {
    fanGensSelect.addEventListener('change', () => {
      fanGens = Number(fanGensSelect.value) || 6;
      // eslint-disable-next-line no-use-before-define
      savePrefs();
      if (viewMode === 'fan') {
        fanLoad(fanCenterXref);
      }
    });
  }
  // A real refresh: drop both caches first, or a cache-first loadGraph would
  // just repaint the stale snapshot (e.g. edits made by another user).
  refreshBtn.addEventListener('click', () => {
    TreeRenderer.clearGraphCache();
    DETAIL_CACHE.clear();
    KIN_CACHE.clear();
    if (viewMode === 'fan') {
      fanLoad(fanCenterXref).then(() => loadDetail(currentXref));
      return;
    }
    // Refresh = estado por defecto del root actual: se permite repodar.
    renderer.lastPrunedRoot = null;
    freshLoad().then(() => loadDetail(currentXref));
  });
  // Cambiar una opción tampoco es cambiar de rama: recarga sobre el root
  // vigente (posiciones congeladas: nadie se mueve). El botón Refresh sigue
  // siendo el único gesto que re-enraíza en el seleccionado a propósito.
  const optionReload = () => {
    if (viewMode === 'tree') {
      reloadKeepRoot(false);
    } else {
      freshLoad();
    }
  };
  ancestorDepth.addEventListener('change', optionReload);
  descendantDepth.addEventListener('change', optionReload);
  includeSiblings.addEventListener('change', optionReload);
  showPhotos.addEventListener('change', optionReload);

  let onFsChange = null;
  if (fullscreenBtn) {
    // The data attribute sits on the <svg>; 'd' only means something on the
    // <path> inside it — selecting the svg made the icon swap a silent no-op.
    const fsIcon = fullscreenBtn.querySelector('[data-itree-fullscreen-icon] path');
    const enterPath = 'M8 3H5a2 2 0 0 0-2 2v3M16 3h3a2 2 0 0 1 2 2v3M8 21H5a2 2 0 0 1-2-2v-3M16 21h3a2 2 0 0 0 2-2v-3';
    const exitPath = 'M8 3v3a2 2 0 0 1-2 2H3M16 3v3a2 2 0 0 0 2 2h3M8 21v-3a2 2 0 0 0-2-2H3M16 21v-3a2 2 0 0 1 2-2h3';
    fullscreenBtn.addEventListener('click', () => {
      if (document.fullscreenElement) {
        document.exitFullscreen();
      } else if (shellEl.requestFullscreen) {
        shellEl.requestFullscreen();
      }
    });
    onFsChange = () => {
      if (fsIcon) {
        fsIcon.setAttribute('d', document.fullscreenElement ? exitPath : enterPath);
      }
    };
    document.addEventListener('fullscreenchange', onFsChange);
  }
  zoomInBtn.addEventListener('click', () => activeView().zoomIn());
  zoomOutBtn.addEventListener('click', () => activeView().zoomOut());
  if (centerBtn) {
    // Re-encuadre completo, no solo centrado: tras perderse haciendo zoom o
    // tras un resize, este botón devuelve la vista legible — con el mismo
    // deslizamiento suave del cambio de persona.
    centerBtn.addEventListener('click', () => {
      if (viewMode === 'fan') {
        ensureFanRenderer().refit();
      } else {
        renderer.glideRefit(currentXref);
      }
    });
  }

  const rootName = () => (rootLabelEl ? rootLabelEl.textContent : '') || 'arbol';
  // buildExportSvg ahora incrusta las fotos (async): toast de progreso
  // mientras prepara, y las descargas salen con retratos de verdad.
  const runExport = (kind) => {
    const pending = activeView().buildExportSvg(moduleCss());
    if (!pending) {
      return;
    }
    toastCenter.show({ id: 'itree-export', text: t('preparingImage'), state: 'loading' });
    pending.then((out) => {
      toastCenter.dismiss('itree-export');
      if (!out) {
        return;
      }
      if (kind === 'svg') {
        downloadSvg(out.svg, `${safeFilename(rootName())}.svg`);
      } else {
        downloadPng(out.svg, out.width, out.height, `${safeFilename(rootName())}.png`);
      }
    });
  };
  if (exportSvgBtn) {
    exportSvgBtn.addEventListener('click', () => runExport('svg'));
  }
  if (exportPngBtn) {
    exportPngBtn.addEventListener('click', () => runExport('png'));
  }
  if (printBtn) {
    printBtn.addEventListener('click', () => {
      // Un árbol grande impreso en UNA hoja sale como confeti: avisar antes.
      const total = mergedGraph && mergedGraph.nodes ? mergedGraph.nodes.length : 0;
      // eslint-disable-next-line no-alert
      if (total > 60 && !window.confirm(t('printBigTree'))) {
        return;
      }
      renderer.centerOnRoot();
      window.print();
    });
  }

  toggleBtn.addEventListener('click', () => {
    const open = shellEl.classList.toggle('itree-fs--options-open');
    toggleBtn.setAttribute('aria-expanded', open ? 'true' : 'false');
  });

  // Closing an overlay unwinds our own history (nav entries + the boundary) in
  // one hop so the browser Back stack is left clean; the owner's popstate
  // handler then performs the teardown. Falls back to a direct close.
  const doClose = () => {
    if (canHistory && boundaryPushed) {
      window.history.go(-(pos + 1));
    } else if (onClose) {
      onClose();
    }
  };

  const onKeydown = (e) => {
    if (lightboxOpen()) {
      if (e.key === 'Escape') {
        closeLightbox();
      } else if (e.key === 'ArrowLeft') {
        showMedia(lightboxIndex - 1);
      } else if (e.key === 'ArrowRight') {
        showMedia(lightboxIndex + 1);
      }
      return;
    }
    // Pan con las flechas y zoom con +/− cuando el foco está en el lienzo
    // (no en campos, menús, panel ni popups) — paridad MyHeritage.
    const PAN_KEYS = {
      ArrowLeft: [90, 0], ArrowRight: [-90, 0], ArrowUp: [0, 90], ArrowDown: [0, -90],
    };
    if (PAN_KEYS[e.key] || e.key === '+' || e.key === '=' || e.key === '-') {
      const busy = (e.target.closest && e.target.closest(
        'input, select, textarea, .itree-form-popup, .itree-menu, .itree-panel,'
        + ' .itree-fs__gens-pop, .itree-fs__search, .itree-fs__controls, .itree-onboard',
      )) || document.querySelector('.itree-form-popup');
      if (!busy) {
        if (PAN_KEYS[e.key]) {
          activeView().panBy(PAN_KEYS[e.key][0], PAN_KEYS[e.key][1]);
        } else if (e.key === '-') {
          activeView().zoomOut();
        } else {
          activeView().zoomIn();
        }
        e.preventDefault();
      }
      return;
    }
    if (e.key !== 'Escape') {
      return;
    }
    // El coachmark de bienvenida se cierra con Escape sin tocar nada más.
    // (Solo se ejecuta tras el montaje completo: la const ya está definida.)
    // eslint-disable-next-line no-use-before-define
    if (dismissOnboarding()) {
      return;
    }
    if (shellEl.classList.contains('itree-fs--options-open')) {
      shellEl.classList.remove('itree-fs--options-open');
      toggleBtn.setAttribute('aria-expanded', 'false');
      return;
    }
    // Cascada: Escape cierra lo abierto (leyenda, resultados de búsqueda)
    // ANTES de cerrar el shell — pulsarlo «para cerrar ese cuadrito» expulsaba
    // del árbol entero.
    if (closeViews()) {
      return;
    }
    if (closeGens()) {
      return;
    }
    if (legendPop && !legendPop.hidden) {
      closeLegend();
      return;
    }
    if (searchResults && !searchResults.hidden) {
      hideSearch();
      return;
    }
    if (onClose) {
      doClose();
    }
    // Página standalone: Escape ya no navega fuera — perder todo el recorrido
    // por un Escape de más era destructivo; la X sigue disponible.
  };
  document.addEventListener('keydown', onKeydown);

  if (onClose) {
    closeBtn.addEventListener('click', (e) => {
      e.preventDefault();
      doClose();
    });
  } else {
    // Standalone page: it owns the viewport, so keep the background from scrolling.
    lockScroll();
  }

  // Seed the trail with the root before the first paint so the breadcrumbs and
  // arrows are correct from the start.
  const rootLabel = (rootLabelEl && rootLabelEl.textContent.trim()) || '';
  trail = [{ xref: rootXref, label: rootLabel, mode: 'reroot' }];
  pos = 0;

  updateLevelControlsVisibility();

  // ── Preferencias del usuario persistidas (por árbol) ────────────
  // Sin esto, cada visita volvía a los valores de fábrica: fotos, nivel de
  // familia y generaciones se reconfiguraban a mano una y otra vez.
  // La clave es POR ÁRBOL: treeUrl trae el xref de la persona y sin quitarlo
  // cada persona guardaba SUS prefs (abrir con otra restauraba vista/nivel
  // viejos y parecía que el árbol «cambiaba solo»).
  const PREFS_KEY = (() => {
    try {
      const u = new URL(shellEl.dataset.treeUrl || 'tree', window.location.origin);
      u.searchParams.delete('xref');
      return `itree:prefs:${u.toString()}`;
    } catch (err) {
      return `itree:prefs:${shellEl.dataset.treeUrl || 'tree'}`;
    }
  })();
  const parentGhostsBox = shellEl.querySelector('[data-itree-parent-placeholders]');
  let startView = 'tree';
  const savePrefs = () => {
    try {
      window.localStorage.setItem(PREFS_KEY, JSON.stringify({
        level: linkLevel.value,
        anc: ancestorDepth.value,
        desc: descendantDepth.value,
        sib: includeSiblings.checked,
        photos: showPhotos.checked,
        scale: renderer.config.fontScale || 1,
        ghosts: parentGhostsBox ? parentGhostsBox.checked : true,
        view: viewMode,
        fanGens,
        pedDepth,
      }));
    } catch (err) {
      // Sin almacenamiento: la sesión funciona igual, solo no se recuerda.
    }
  };
  if (parentGhostsBox) {
    parentGhostsBox.addEventListener('change', () => {
      renderer.setParentPlaceholders(parentGhostsBox.checked);
      savePrefs();
    });
  }
  try {
    const saved = JSON.parse(window.localStorage.getItem(PREFS_KEY) || 'null');
    if (saved) {
      if (saved.ghosts !== undefined && parentGhostsBox) {
        parentGhostsBox.checked = !!saved.ghosts;
        renderer.config.parentPlaceholders = !!saved.ghosts;
      }
      if (saved.fanGens !== undefined && fanGensSelect) {
        fanGens = Math.min(10, Math.max(4, Number(saved.fanGens) || 6));
        fanGensSelect.value = String(fanGens);
      }
      if (saved.pedDepth >= 2 && saved.pedDepth <= 6) {
        pedDepth = saved.pedDepth;
      }
      if (saved.view === 'fan' || saved.view === 'pedigree') {
        // Solo si el administrador mantiene esa vista habilitada (la opción
        // existe en el desplegable); si no, arranque en árbol.
        const enabled = [...viewChips].some((c) => c.dataset.itreeView === saved.view);
        if (enabled) {
          startView = saved.view;
        }
      }
      if (saved.level !== undefined) {
        linkLevel.value = String(saved.level);
      }
      if (saved.anc !== undefined) {
        ancestorDepth.value = String(saved.anc);
      }
      if (saved.desc !== undefined) {
        descendantDepth.value = String(saved.desc);
      }
      if (saved.sib !== undefined) {
        includeSiblings.checked = !!saved.sib;
      }
      if (saved.photos !== undefined) {
        showPhotos.checked = !!saved.photos;
      }
      if (saved.scale !== undefined) {
        // eslint-disable-next-line no-use-before-define
        applyFontScale(Number(saved.scale) || 1);
      }
      updateLevelControlsVisibility();
    }
  } catch (err) {
    // JSON corrupto o storage bloqueado: valores por defecto.
  }
  [linkLevel, ancestorDepth, descendantDepth, includeSiblings, showPhotos].forEach((control) => {
    control.addEventListener('change', savePrefs);
  });
  // El chip «Generaciones» refleja lo restaurado de localStorage.
  syncGensUi();

  // ── Tamaño del texto (A / A+ / A++) ─────────────────
  // Agranda la letra de las tarjetas sin perder contexto (no es zoom): para
  // baja visión el zoom obliga a desplazarse muchísimo más.
  const fontScaleWrap = shellEl.querySelector('[data-itree-fontscale]');
  const applyFontScale = (factor) => {
    renderer.setFontScale(factor);
    if (fanRenderer) {
      fanRenderer.setFontScale(factor);
    }
    if (fontScaleWrap) {
      fontScaleWrap.querySelectorAll('button[data-scale]').forEach((b) => {
        b.setAttribute('aria-pressed', Number(b.dataset.scale) === renderer.config.fontScale ? 'true' : 'false');
      });
    }
  };
  if (fontScaleWrap) {
    fontScaleWrap.addEventListener('click', (e) => {
      const btn = e.target.closest('button[data-scale]');
      if (!btn) {
        return;
      }
      applyFontScale(Number(btn.dataset.scale));
      savePrefs();
    });
  }

  // ── Tutorial guiado de primera visita ───────────────────────
  // Paso a paso por cada función básica (mover, zoom, personas, búsqueda,
  // leyenda y — para editores — edición), resaltando el control real del que
  // habla cada paso. «Saltar tutorial» siempre visible; se enseña una vez por
  // navegador y puede reabrirse desde Opciones («Ver el tutorial»).
  const ONBOARD_KEY = 'itree:onboarded';
  let onboardEl = null;
  let tutorialTarget = null;

  const TUT_ICON = 'viewBox="0 0 24 24" width="30" height="30" fill="none" stroke="currentColor"'
    + ' stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"';

  const clearTutorialTarget = () => {
    if (tutorialTarget) {
      tutorialTarget.classList.remove('itree-tutorial-glow');
      tutorialTarget = null;
    }
  };

  const dismissOnboarding = () => {
    if (!onboardEl) {
      return false;
    }
    clearTutorialTarget();
    onboardEl.remove();
    onboardEl = null;
    try {
      window.localStorage.setItem(ONBOARD_KEY, '1');
    } catch (err) {
      // Almacenamiento no disponible: se volverá a mostrar, sin más.
    }
    return true;
  };

  const tutorialSteps = () => {
    const compact = !!(mobileMq && mobileMq.matches);
    const steps = [
      {
        icon: `<svg ${TUT_ICON}><path d="M12 4v16M4 12h16"></path><path d="M9.5 6.5L12 4l2.5 2.5M9.5 17.5L12 20l2.5-2.5M6.5 9.5L4 12l2.5 2.5M17.5 9.5L20 12l-2.5 2.5"></path></svg>`,
        title: t('tutMoveTitle'),
        text: t('tutMoveText'),
        target: null,
      },
      {
        icon: `<svg ${TUT_ICON}><circle cx="11" cy="11" r="7"></circle><path d="M21 21l-4.3-4.3M11 8.5v5M8.5 11h5"></path></svg>`,
        title: t('tutZoomTitle'),
        text: t('tutZoomText'),
        target: '.itree-fs__zoom',
      },
      {
        icon: `<svg ${TUT_ICON}><circle cx="12" cy="8" r="3.4"></circle><path d="M5.5 20a6.5 6.5 0 0 1 13 0"></path></svg>`,
        title: t('tutTapTitle'),
        text: compact ? t('tutTapTextMobile') : t('tutTapText'),
        target: null,
      },
      {
        icon: `<svg ${TUT_ICON}><circle cx="11" cy="11" r="7"></circle><path d="M21 21l-4.3-4.3"></path></svg>`,
        title: t('tutSearchTitle'),
        text: t('tutSearchText'),
        target: '[data-itree-search]',
      },
      {
        icon: `<svg ${TUT_ICON}><rect x="4" y="5" width="6" height="6" rx="1.5"></rect><path d="M13 8h7M4 16h7M14.5 14.5l4 4M18.5 14.5l-4 4"></path></svg>`,
        title: t('tutLegendTitle'),
        text: compact ? t('tutLegendTextMobile') : t('tutLegendText'),
        target: null,
      },
    ];
    if (shellEl.dataset.canEdit === '1') {
      steps.push({
        icon: `<svg ${TUT_ICON}><circle cx="12" cy="12" r="9"></circle><path d="M12 8v8M8 12h8"></path></svg>`,
        title: t('tutEditTitle'),
        text: t('tutEditText'),
        target: null,
      });
    }
    return steps;
  };

  const startTutorial = () => {
    if (onboardEl) {
      return;
    }
    const stage = shellEl.querySelector('.itree-fs__stage');
    if (!stage) {
      return;
    }
    const steps = tutorialSteps();
    let step = 0;

    onboardEl = document.createElement('div');
    onboardEl.className = 'itree-onboard itree-noprint';
    onboardEl.setAttribute('role', 'dialog');
    onboardEl.setAttribute('aria-modal', 'false');
    onboardEl.setAttribute('aria-label', t('onboardTitle'));
    stage.appendChild(onboardEl);

    const paintStep = () => {
      clearTutorialTarget();
      const s = steps[step];
      const last = step === steps.length - 1;
      const dots = steps
        .map((x, i) => `<i class="itree-onboard__dot${i === step ? ' itree-onboard__dot--on' : ''}"></i>`)
        .join('');
      onboardEl.innerHTML = '<div class="itree-onboard__card">'
        + `<p class="itree-onboard__eyebrow">${escapeHtml(t('onboardTitle'))} · ${step + 1}/${steps.length}</p>`
        + `<div class="itree-onboard__row itree-onboard__row--head">${s.icon}<h2 class="itree-onboard__title">${escapeHtml(s.title)}</h2></div>`
        + `<p class="itree-onboard__text">${escapeHtml(s.text)}</p>`
        + `<div class="itree-onboard__dots" aria-hidden="true">${dots}</div>`
        + '<div class="itree-onboard__footer">'
        + `<button type="button" class="itree-onboard__skip" data-itree-tut-skip>${escapeHtml(t('tutSkip'))}</button>${
          step > 0 ? `<button type="button" class="itree-onboard__skip" data-itree-tut-back>${escapeHtml(t('tutBack'))}</button>` : ''
        }<button type="button" class="itree-onboard__btn" data-itree-tut-next>${escapeHtml(last ? t('tutDone') : t('tutNext'))}</button>`
        + '</div></div>';
      // Resalta el control real del que habla el paso, si está visible en
      // este layout (la lupa colapsada del móvil también cuenta).
      if (s.target) {
        const target = shellEl.querySelector(s.target);
        if (target && target.offsetParent !== null) {
          target.classList.add('itree-tutorial-glow');
          tutorialTarget = target;
        }
      }
      const nextBtn = onboardEl.querySelector('[data-itree-tut-next]');
      nextBtn.addEventListener('click', () => {
        if (step === steps.length - 1) {
          dismissOnboarding();
          return;
        }
        step += 1;
        paintStep();
      });
      onboardEl.querySelector('[data-itree-tut-skip]').addEventListener('click', dismissOnboarding);
      const tutBackBtn = onboardEl.querySelector('[data-itree-tut-back]');
      if (tutBackBtn) {
        tutBackBtn.addEventListener('click', () => {
          step -= 1;
          paintStep();
        });
      }
      nextBtn.focus({ preventScroll: true });
    };
    paintStep();
  };

  const maybeShowOnboarding = () => {
    let seen = null;
    try {
      seen = window.localStorage.getItem(ONBOARD_KEY);
    } catch (err) {
      seen = '1';
    }
    if (seen === '1') {
      return;
    }
    startTutorial();
  };

  // Botón «Ver el tutorial» del panel de opciones: repasarlo no exige
  // borrar el almacenamiento del navegador.
  const tutorialBtn = shellEl.querySelector('[data-itree-tutorial]');
  if (tutorialBtn) {
    tutorialBtn.addEventListener('click', () => {
      shellEl.classList.remove('itree-fs--options-open');
      if (toggleBtn) {
        toggleBtn.setAttribute('aria-expanded', 'false');
      }
      startTutorial();
    });
  }

  // Arranque: si las prefs dejaron al usuario en abanico o pedigrí, se abre
  // directamente esa vista (sin cargar el árbol de fondo).
  let ready;
  if (startView !== 'tree') {
    currentXref = rootXref;
    ready = setViewMode(startView);
  } else {
    ready = freshLoad();
  }
  // Once the graph is up, select the root: highlights it, loads its detail and
  // opens the panel (currentXref already equals rootXref, so no graph reload).
  ready.then(() => {
    if (viewMode === 'fan') {
      // El abanico ya está pintado; solo selección inicial + panel.
      fanSelect(rootXref);
      return;
    }
    if (viewMode === 'pedigree') {
      selectIndividual(rootXref, '', {});
      return;
    }
    // Compact stages: lift the zoom to a legible card size BEFORE the root
    // selection centers on it — the first view is the root's neighbourhood,
    // not the whole tree shrunk to confetti.
    renderer.ensureReadableZoom();
    // Primera carga: sí centra (es el encuadre inicial).
    selectIndividual(rootXref, '', { center: true });
    renderer.centerOnNode(rootXref);
    prefetchVisible();
  });
  if (options.onReady) {
    ready.then(options.onReady);
  }
  // Coachmark de primera visita: nadie explicaba que se puede arrastrar,
  // ampliar o tocar. Solo una vez por navegador (localStorage).
  ready.then(() => maybeShowOnboarding());

  return () => {
    printStyle.remove();
    inerted.forEach((sib) => {
      // eslint-disable-next-line no-param-reassign
      sib.inert = false;
    });
    document.removeEventListener('keydown', onKeydown);
    document.removeEventListener('click', onDocClick);
    // editService is a page-lifetime singleton: detach this shell's (and its
    // advanced editor's) op:settled subscribers or every overlay open/close
    // cycle would leak two listeners retaining the whole dead shell.
    editService.removeEventListener('op:settled', onOpSettled);
    window.clearTimeout(editRefreshTimer);
    cancelPrefetch();
    if (advanced) {
      advanced.dispose();
    }
    if (canHistory) {
      window.removeEventListener('popstate', onNavPop);
    }
    // Los popups viven en <body>: si el shell muere con uno abierto (Atrás
    // del navegador), quedaba un formulario huérfano sobre la página normal.
    closeAllPopups();
    if (onFsChange) {
      document.removeEventListener('fullscreenchange', onFsChange);
    }
    if (mobileMq && mobileMq.removeEventListener) {
      mobileMq.removeEventListener('change', onMobileMqChange);
    }
    if (window.visualViewport && onVvResize) {
      window.visualViewport.removeEventListener('resize', onVvResize);
    }
    closePkids();
    if (themeMq && themeMq.removeEventListener) {
      themeMq.removeEventListener('change', onThemeMq);
    }
    if (fanRenderer) {
      fanRenderer.dispose();
    }
    renderer.dispose();
  };
}

function mountAllShells(root = document) {
  root.querySelectorAll('.itree-fs[data-graph-url]:not([data-itree-initialized])')
    .forEach((el) => mountShell(el));
}

// ────────────────────────────────────────────────────────────────
//  Overlay — fetch the shell partial and inject it without a page load
// ────────────────────────────────────────────────────────────────

let activeModal = null;

// Cache the fetched shell HTML per Modal URL. Combined with TreeRenderer's graph
// cache, reopening the same root rebuilds the overlay with zero network I/O.
const modalHtmlCache = new Map();

/**
 * A loading skeleton shown the instant a trigger is clicked, so a slow server or
 * connection still gives immediate feedback while the real overlay is fetched.
 * It mimics the overlay chrome and offers a cancel button.
 */
function buildSkeleton(onCancel) {
  const isEs = (document.documentElement.getAttribute('lang') || '').toLowerCase().startsWith('es');
  const label = isEs ? 'Cargando árbol…' : 'Loading tree…';

  const el = document.createElement('div');
  el.className = 'itree-fs itree-fs--skeleton';
  el.setAttribute('aria-busy', 'true');
  el.innerHTML = ''
    + '<header class="itree-fs__bar">'
    + `<button type="button" class="itree-fs__close" data-itree-skeleton-close aria-label="${isEs ? 'cerrar' : 'close'}">`
    + '<svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18"></path></svg>'
    + '</button>'
    + '<div class="itree-fs__id">'
    + '<span class="itree-skel-line itree-skel-line--sm"></span>'
    + '<span class="itree-skel-line itree-skel-line--lg"></span>'
    + '</div>'
    + '</header>'
    + '<div class="itree-skel-center">'
    + '<div class="itree-skel-spinner" aria-hidden="true"></div>'
    + `<div class="itree-skel-label">${label}</div>`
    + '</div>';

  const cancelBtn = el.querySelector('[data-itree-skeleton-close]');
  if (cancelBtn && onCancel) {
    cancelBtn.addEventListener('click', onCancel);
  }

  document.body.appendChild(el);
  return el;
}

function dismissSkeleton(el) {
  if (!el) {
    return;
  }
  el.classList.add('itree-fs--leaving');
  window.setTimeout(() => el.remove(), 260);
}

/**
 * Open the tree as an in-page overlay by fetching the Modal partial. Shows an
 * instant skeleton while the (uncached) partial loads and caches the response so
 * reopening is immediate. On any failure it falls back to navigating to
 * `fallbackHref` (the full-page URL), degrading gracefully.
 */
function openModal(url, fallbackHref) {
  if (activeModal || !url) {
    return;
  }
  activeModal = {};

  const cachedHtml = modalHtmlCache.get(url);
  const controller = ('AbortController' in window) ? new AbortController() : null;
  let skeleton = null;
  let cancelled = false;
  let teardownReal = null;

  // Cancel from the skeleton's ✕: abort the in-flight fetch and, if the real
  // shell already mounted (fast server, graph still rendering), tear it down too
  // so we never leave a half-open overlay behind nor fall through to the page.
  const cancelOpen = () => {
    cancelled = true;
    if (controller) {
      controller.abort();
    }
    dismissSkeleton(skeleton);
    if (teardownReal) {
      teardownReal();
    } else {
      unlockScroll();
      activeModal = null;
    }
  };

  // Skeleton only on a cold open; a cached reopen rebuilds instantly with no flash.
  if (!cachedHtml) {
    skeleton = buildSkeleton(cancelOpen);
  }
  lockScroll();

  const mount = (html) => {
    if (cancelled) {
      return;
    }
    modalHtmlCache.set(url, html);

    const holder = document.createElement('div');
    holder.innerHTML = html;
    const shell = holder.querySelector('.itree-fs');

    if (!shell) {
      throw new Error('tree shell missing in modal response');
    }

    shell.setAttribute('data-itree-modal', '1');
    document.body.appendChild(shell);

    // Push a history entry so the browser Back button (and Android back)
    // closes the overlay instead of leaving the page.
    let pushed = false;
    try {
      window.history.pushState({ itreeModal: true }, '');
      pushed = true;
    } catch (err) {
      pushed = false;
    }

    let cleanup = NOOP;
    let popHandler = NOOP;

    const performClose = () => {
      if (!activeModal) {
        return;
      }
      activeModal = null;
      window.removeEventListener('popstate', popHandler);
      cleanup();
      shell.remove();
      unlockScroll();
    };

    // Close only when the user backs out PAST the overlay's own history — its
    // boundary entry and any in-tree navigation entries. Intermediate pops are
    // the tree's own Back/Forward, handled inside the shell (see onNavPop).
    popHandler = (e) => {
      if (e.state && (e.state.itreeNav || e.state.itreeModal)) {
        return;
      }
      performClose();
    };

    window.addEventListener('popstate', popHandler);
    activeModal = { close: performClose };
    teardownReal = performClose;

    // Keep the skeleton up until the graph has actually rendered, then fade it out.
    cleanup = mountShell(shell, {
      onClose: performClose,
      boundaryPushed: pushed,
      onReady: () => dismissSkeleton(skeleton),
    });
  };

  if (cachedHtml) {
    mount(cachedHtml);
    return;
  }

  const init = { headers: { 'X-Requested-With': 'XMLHttpRequest' } };
  if (controller) {
    init.signal = controller.signal;
    // Tope de espera: sin él, un servidor colgado dejaba el esqueleto
    // «Cargando árbol…» girando para siempre. El catch navega al fallback.
    window.setTimeout(() => {
      if (!cancelled && !teardownReal) {
        controller.abort();
      }
    }, 20000);
  }

  fetch(url, init)
    .then((response) => {
      if (!response.ok) {
        throw new Error(`HTTP ${response.status}`);
      }
      return response.text();
    })
    .then(mount)
    .catch((error) => {
      if (cancelled) {
        return;
      }
      dismissSkeleton(skeleton);
      unlockScroll();
      activeModal = null;
      // eslint-disable-next-line no-console
      console.error('Improved Tree modal:', error);
      if (fallbackHref) {
        window.location.href = fallbackHref;
      }
    });
}

/**
 * Delegate clicks on any [data-itree-modal-url] trigger (menu, block, injected
 * button) to the overlay. Modifier/middle clicks are left alone so "open in new
 * tab" still works against the href fallback.
 */
function attachModalDelegation() {
  if (document.documentElement.hasAttribute('data-itree-modal-delegated')) {
    return;
  }
  document.documentElement.setAttribute('data-itree-modal-delegated', '1');

  document.addEventListener('click', (e) => {
    const trigger = e.target.closest('[data-itree-modal-url]');
    if (!trigger) {
      return;
    }
    if (e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) {
      return;
    }
    e.preventDefault();
    openModal(
      trigger.getAttribute('data-itree-modal-url'),
      trigger.getAttribute('href') || null,
    );
  });
}

// ────────────────────────────────────────────────────────────────
//  Injected "open the tree" button above the individual-page tabs
// ────────────────────────────────────────────────────────────────

/**
 * Swap the module + action of an existing tab link, keeping its routing format
 * (pretty URLs or index.php?route=…) and its xref. Returns null when no
 * substitution was possible.
 */
function swapTabAction(tabHref, action) {
  const swapped = tabHref
    .replace(/module%2F[^%]+%2FTab/i, `module%2F_improved-tree_%2F${action}`)
    .replace(/module\/[^/]+\/Tab/i, `module/_improved-tree_/${action}`);

  return swapped === tabHref ? null : swapped;
}

/**
 * Place a persistent "open the tree" button above the individual-page tabs.
 * Works with any theme: it keys off the standard #individual-tabs markup and
 * reuses a tab link's URL, so no server-side view override is needed.
 */
function injectOpenTreeButton() {
  const tabs = document.getElementById('individual-tabs');

  if (!tabs || document.querySelector('.itree-open')) {
    return;
  }

  const tabLink = tabs.querySelector('.nav-link[data-wt-href]');

  if (!tabLink) {
    return;
  }

  const tabHref = tabLink.getAttribute('data-wt-href') || '';
  const href = swapTabAction(tabHref, 'Tree');
  const modalHref = swapTabAction(tabHref, 'Modal');

  if (!href) {
    return;
  }

  const isEs = (document.documentElement.getAttribute('lang') || '').toLowerCase().startsWith('es');
  const title = isEs ? 'Abrir árbol genealógico' : 'Open family tree';
  const lead = isEs
    ? 'A pantalla completa: desplázate, amplía y salta entre familiares.'
    : 'Full screen: pan, zoom and jump between relatives.';

  const link = document.createElement('a');
  link.className = 'itree-open';
  link.href = href;
  link.setAttribute('rel', 'nofollow');
  if (modalHref) {
    link.setAttribute('data-itree-modal-url', modalHref);
  }
  link.innerHTML = ''
    + '<span class="itree-open__glyph" aria-hidden="true">'
    + '<svg viewBox="0 0 24 24" width="24" height="24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">'
    + '<rect x="9" y="2.5" width="6" height="4.5" rx="1"></rect>'
    + '<rect x="3" y="17" width="6" height="4.5" rx="1"></rect>'
    + '<rect x="15" y="17" width="6" height="4.5" rx="1"></rect>'
    + '<path d="M12 7v4M6 17v-2.5a1.5 1.5 0 0 1 1.5-1.5h9a1.5 1.5 0 0 1 1.5 1.5V17"></path>'
    + '</svg>'
    + '</span>'
    + '<span class="itree-open__body">'
    + `<span class="itree-open__title">${title}</span>`
    + `<span class="itree-open__lead">${lead}</span>`
    + '</span>'
    + '<span class="itree-open__go" aria-hidden="true">'
    + '<svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round">'
    + '<path d="M5 12h14M13 6l6 6-6 6"></path>'
    + '</svg>'
    + '</span>';

  tabs.parentNode.insertBefore(link, tabs);
}

function observeAjaxTabs() {
  const tabRoot = document.getElementById('individual-tabs');

  if (!tabRoot || tabRoot.hasAttribute('data-itree-observer')) {
    return;
  }

  tabRoot.setAttribute('data-itree-observer', '1');

  const observer = new MutationObserver(() => {
    initAllContainers(tabRoot);
  });

  observer.observe(tabRoot, { childList: true, subtree: true });
  initAllContainers(tabRoot);
}

function onReady(callback) {
  if (document.readyState !== 'loading') {
    callback();
  } else {
    document.addEventListener('DOMContentLoaded', callback);
  }
}

// Export for global access
window.ImprovedTree = {
  TreeRenderer,
  edit: editService,
  toasts: toastCenter,

  /**
   * Initialize tree visualization
   */
  init(graphUrl, svgElement, options = {}) {
    const renderer = new TreeRenderer(svgElement, options);
    renderer.loadGraph(graphUrl);
    return renderer;
  },

  initAllContainers,
  mountAllShells,
  openModal,
};

onReady(() => {
  initAllContainers();
  observeAjaxTabs();
  injectOpenTreeButton();
  mountAllShells();
  attachModalDelegation();
});
