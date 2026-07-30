/**
 * Improved Tree Module - Main Entry Point
 * Webpack entry point for all JavaScript and CSS
 */

import '../scss/improved-tree.scss';
import TreeRenderer from './TreeRenderer';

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

/**
 * Derive the full-screen tree URL from an existing tab link. Reusing a
 * server-generated URL means we inherit its routing format (pretty URLs or
 * index.php?route=…) verbatim and only swap the module + action, keeping the
 * xref. Returns null when no substitution was possible.
 */
function buildTreeHref(tabHref) {
  const swapped = tabHref
    .replace(/module%2F[^%]+%2FTab/i, 'module%2F_improved-tree_%2FTree')
    .replace(/module\/[^/]+\/Tab/i, 'module/_improved-tree_/Tree');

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

  const href = buildTreeHref(tabLink.getAttribute('data-wt-href') || '');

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
};

onReady(() => {
  initAllContainers();
  observeAjaxTabs();
  injectOpenTreeButton();
});
