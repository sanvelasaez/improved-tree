import t from '../i18n';

/**
 * Bottom-right toast stack for edit operations. Mounted on document.body so
 * it works both inside the fullscreen overlay and on the standalone chart
 * page. All copy is set via textContent — never innerHTML — because some
 * strings (error messages, person names) come from server responses.
 *
 * States: 'loading' (op in flight/queued), 'success' (auto-dismiss),
 * 'pending' and 'error' (persist, manual close).
 */

const MAX_TOASTS = 5;
const SUCCESS_DISMISS_MS = 4000;

function svgIcon(paths) {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('width', '16');
  svg.setAttribute('height', '16');
  svg.setAttribute('fill', 'none');
  svg.setAttribute('stroke', 'currentColor');
  svg.setAttribute('stroke-width', '2.2');
  svg.setAttribute('stroke-linecap', 'round');
  svg.setAttribute('stroke-linejoin', 'round');
  svg.setAttribute('aria-hidden', 'true');
  paths.forEach((d) => {
    const path = document.createElementNS('http://www.w3.org/2000/svg', 'path');
    path.setAttribute('d', d);
    svg.appendChild(path);
  });
  return svg;
}

function stateIcon(state) {
  if (state === 'loading') {
    const el = document.createElement('span');
    el.className = 'itree-toasts__spinner';
    return el;
  }
  if (state === 'success') {
    return svgIcon(['M5 13l4 4L19 7']);
  }
  if (state === 'pending') {
    return svgIcon(['M12 8v4l3 3', 'M21 12a9 9 0 1 1-9-9 9 9 0 0 1 9 9z']);
  }
  return svgIcon(['M12 9v4', 'M12 17h.01', 'M10.3 3.9L1.8 18a2 2 0 0 0 1.7 3h17a2 2 0 0 0 1.7-3L13.7 3.9a2 2 0 0 0-3.4 0z']);
}

export default class ToastCenter {
  constructor() {
    this.host = null;
    this.toasts = new Map();
    // Native fullscreen puts the shell in the browser's top layer, where
    // nothing mounted on <body> can paint above it: re-anchor a live host
    // whenever fullscreen flips so toasts stay visible either way.
    document.addEventListener('fullscreenchange', () => {
      if (this.host && this.host.isConnected) {
        (document.fullscreenElement || document.body).appendChild(this.host);
      }
    });
  }

  ensureHost() {
    const root = document.fullscreenElement || document.body;
    if (this.host && this.host.isConnected) {
      if (this.host.parentNode !== root) {
        root.appendChild(this.host);
      }
      return this.host;
    }
    this.host = document.createElement('div');
    this.host.className = 'itree-toasts';
    this.host.setAttribute('role', 'status');
    this.host.setAttribute('aria-live', 'polite');
    // Canal aparte para errores: role=alert se anuncia de inmediato, mientras
    // que el host polite puede quedar sin leer si el usuario está navegando.
    this.alertEl = document.createElement('div');
    this.alertEl.className = 'itree-toasts__sr-alert';
    this.alertEl.setAttribute('role', 'alert');
    this.host.appendChild(this.alertEl);
    root.appendChild(this.host);
    return this.host;
  }

  show({ id, text, state = 'loading' }) {
    const host = this.ensureHost();

    const el = document.createElement('div');
    el.className = `itree-toasts__item itree-toasts__item--${state}`;

    const icon = document.createElement('span');
    icon.className = 'itree-toasts__icon';
    icon.appendChild(stateIcon(state));
    el.appendChild(icon);

    const textEl = document.createElement('span');
    textEl.className = 'itree-toasts__text';
    textEl.textContent = text;
    el.appendChild(textEl);

    const actionsEl = document.createElement('span');
    actionsEl.className = 'itree-toasts__actions';
    el.appendChild(actionsEl);

    const closeBtn = document.createElement('button');
    closeBtn.type = 'button';
    closeBtn.className = 'itree-toasts__close';
    closeBtn.textContent = '×';
    closeBtn.title = t('close');
    closeBtn.setAttribute('aria-label', t('close'));
    closeBtn.addEventListener('click', () => this.dismiss(id));
    el.appendChild(closeBtn);

    host.appendChild(el);
    this.toasts.set(id, {
      el, textEl, actionsEl, state, timer: null,
    });
    this.evict();
    return id;
  }

  update(id, {
    state, text, actions = [],
  }) {
    const toast = this.toasts.get(id);
    if (!toast) {
      return;
    }
    if (state && state !== toast.state) {
      toast.el.classList.remove(`itree-toasts__item--${toast.state}`);
      toast.el.classList.add(`itree-toasts__item--${state}`);
      toast.state = state;
      const icon = toast.el.querySelector('.itree-toasts__icon');
      icon.replaceChildren(stateIcon(state));
    }
    if (typeof text === 'string') {
      toast.textEl.textContent = text;
    }
    if (state === 'error' && this.alertEl) {
      this.alertEl.textContent = typeof text === 'string' ? text : toast.textEl.textContent;
    }
    toast.actionsEl.replaceChildren();
    actions.forEach((action) => {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'itree-toasts__action';
      btn.textContent = action.label;
      btn.addEventListener('click', () => action.onClick(id));
      toast.actionsEl.appendChild(btn);
    });
    if (toast.timer) {
      clearTimeout(toast.timer);
      toast.timer = null;
    }
    if (toast.state === 'success' && actions.length === 0) {
      toast.timer = setTimeout(() => this.dismiss(id), SUCCESS_DISMISS_MS);
    }
  }

  dismiss(id) {
    const toast = this.toasts.get(id);
    if (!toast) {
      return;
    }
    if (toast.timer) {
      clearTimeout(toast.timer);
    }
    toast.el.remove();
    this.toasts.delete(id);
    // El host queda montado aunque no tenga toasts: muchas tecnologías de
    // asistencia no anuncian el contenido de una live region recién insertada,
    // así que destruirlo y recrearlo silenciaba el primer toast de cada tanda.
  }

  // Keep at most MAX_TOASTS stacked: drop the oldest settled one first, or
  // the oldest overall if every toast is still loading.
  evict() {
    while (this.toasts.size > MAX_TOASTS) {
      const entries = [...this.toasts.entries()];
      const settled = entries.find(([, toast]) => toast.state !== 'loading');
      const [victimId] = settled || entries[0];
      this.dismiss(victimId);
    }
  }
}
