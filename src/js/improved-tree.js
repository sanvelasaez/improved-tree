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
});
