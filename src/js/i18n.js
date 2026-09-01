/**
 * UI strings for the bundle. The English source texts live in
 * resources/lang/js-labels.json (key → text), bundled here as the fallback.
 * headContent() injects the page-language texts as a JSON <script> element
 * (#itree-l10n) built from the same .po catalogue the PHP strings use — so
 * translators only ever touch resources/lang/*.po, never this code.
 */

import LABELS from '../../resources/lang/js-labels.json';

let injected = null;

function dictionary() {
  if (injected === null) {
    const holder = document.getElementById('itree-l10n');
    if (!holder) {
      // Not cached: the element could appear later (bundle parsed in <head>).
      return {};
    }
    try {
      injected = JSON.parse(holder.textContent) || {};
    } catch (err) {
      injected = {};
    }
  }
  return injected;
}

export default function t(key) {
  return dictionary()[key] || LABELS[key] || key;
}
