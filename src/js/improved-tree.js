/**
 * Improved Tree Module - Main Entry Point
 * Webpack entry point for all JavaScript and CSS
 */

import '../scss/improved-tree.scss';
import TreeRenderer from './TreeRenderer';

const NOOP = () => {};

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

  const graphUrl = shellEl.dataset.graphUrl || '';
  const svg = shellEl.querySelector('[data-itree-svg]');

  if (!svg || !graphUrl) {
    return NOOP;
  }

  const consanguinityDeg = shellEl.querySelector('[data-itree-consanguinity-degree]');
  const levelControls = shellEl.querySelector('[data-itree-level-controls]');
  const ancestorDepth = shellEl.querySelector('[data-itree-ancestor-depth]');
  const descendantDepth = shellEl.querySelector('[data-itree-descendant-depth]');
  const includeSiblings = shellEl.querySelector('[data-itree-include-siblings]');
  const includeSpouses = shellEl.querySelector('[data-itree-include-spouses]');
  const showPhotos = shellEl.querySelector('[data-itree-show-photos]');
  const refreshBtn = shellEl.querySelector('[data-itree-refresh]');
  const centerBtn = shellEl.querySelector('[data-itree-center]');
  const zoomInBtn = shellEl.querySelector('[data-itree-zoom-in]');
  const zoomOutBtn = shellEl.querySelector('[data-itree-zoom-out]');
  const toggleBtn = shellEl.querySelector('[data-itree-toggle]');
  const closeBtn = shellEl.querySelector('[data-itree-close]');

  const renderer = new TreeRenderer(svg);

  const isConsanguinityMode = () => parseInt(consanguinityDeg.value, 10) > 0;

  const updateLevelControlsVisibility = () => {
    levelControls.style.display = isConsanguinityMode() ? 'none' : '';
  };

  const currentParams = () => {
    const params = {
      consanguinity_degree: consanguinityDeg.value,
      include_spouses: includeSpouses.checked ? '1' : '0',
      show_photos: showPhotos.checked ? '1' : '0',
    };
    if (!isConsanguinityMode()) {
      params.ancestor_depth = ancestorDepth.value;
      params.descendant_depth = descendantDepth.value;
      params.include_siblings = includeSiblings.checked ? '1' : '0';
    }
    return params;
  };

  const loadGraph = () => renderer.loadGraph(graphUrl, currentParams());

  consanguinityDeg.addEventListener('change', () => {
    updateLevelControlsVisibility();
    loadGraph();
  });
  refreshBtn.addEventListener('click', loadGraph);
  ancestorDepth.addEventListener('change', loadGraph);
  descendantDepth.addEventListener('change', loadGraph);
  includeSiblings.addEventListener('change', loadGraph);
  includeSpouses.addEventListener('change', loadGraph);
  showPhotos.addEventListener('change', loadGraph);

  centerBtn.addEventListener('click', () => renderer.centerOnRoot());
  zoomInBtn.addEventListener('click', () => renderer.zoomIn());
  zoomOutBtn.addEventListener('click', () => renderer.zoomOut());

  toggleBtn.addEventListener('click', () => {
    const open = shellEl.classList.toggle('itree-fs--options-open');
    toggleBtn.setAttribute('aria-expanded', open ? 'true' : 'false');
  });

  const onKeydown = (e) => {
    if (e.key !== 'Escape') {
      return;
    }
    if (onClose) {
      onClose();
    } else {
      closeBtn.click();
    }
  };
  document.addEventListener('keydown', onKeydown);

  if (onClose) {
    closeBtn.addEventListener('click', (e) => {
      e.preventDefault();
      onClose();
    });
  } else {
    // Standalone page: it owns the viewport, so keep the background from scrolling.
    lockScroll();
  }

  updateLevelControlsVisibility();
  const ready = loadGraph();
  if (options.onReady) {
    ready.then(options.onReady);
  }

  return () => document.removeEventListener('keydown', onKeydown);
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
    + '<button type="button" class="itree-fs__close" data-itree-skeleton-close aria-label="close">'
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

    const performClose = () => {
      if (!activeModal) {
        return;
      }
      activeModal = null;
      window.removeEventListener('popstate', performClose);
      cleanup();
      shell.remove();
      unlockScroll();
    };

    const requestClose = () => {
      if (pushed) {
        window.history.back(); // fires popstate → performClose
      } else {
        performClose();
      }
    };

    window.addEventListener('popstate', performClose);
    activeModal = { close: performClose };
    teardownReal = requestClose;

    // Keep the skeleton up until the graph has actually rendered, then fade it out.
    cleanup = mountShell(shell, {
      onClose: requestClose,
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
