import t from '../i18n';

/**
 * Minimal modal dialog for the edit forms, mounted on document.body so it
 * layers over both the fullscreen overlay and the standalone chart page.
 * One popup per instance; instances stack: opening a second instance layers
 * it above the first (the advanced editor opens sub-forms/confirmations on
 * top of itself). Escape, backdrop and Tab-trapping only act on the topmost
 * instance. Re-opening an already-open instance replaces its content in
 * place without changing its stack position.
 *
 * Escape or the backdrop closes it (via onRequestClose so callers can
 * confirm when the form is dirty); focus is trapped inside and returned to
 * the trigger.
 */

const FOCUSABLE = 'button, [href], input, select, textarea, [tabindex]:not([tabindex="-1"])';

// Base z-index: above the fullscreen overlay (1055), below the toasts (1060).
const BASE_Z = 1058;

// Stack of currently-open instances (module-level: airbnb dislikes static
// class fields, and the stack is shared state anyway).
const openStack = [];

// Native fullscreen puts the shell in the browser's top layer: a backdrop
// mounted on <body> can never paint above it, so popups mount on the
// fullscreen element when there is one, and re-anchor when fullscreen flips
// (appendChild moves the node, keeping listeners and form state intact).
const mountRoot = () => document.fullscreenElement || document.body;
document.addEventListener('fullscreenchange', () => {
  const root = mountRoot();
  openStack.forEach((p) => {
    if (p.backdrop && p.backdrop.parentNode !== root) {
      root.appendChild(p.backdrop);
    }
  });
});

// Aviso nativo del navegador antes de abandonar la página con un formulario
// a medio escribir (Atrás, recarga, cierre de pestaña).
window.addEventListener('beforeunload', (e) => {
  const dirty = openStack.some((p) => p.isDirtyCheck && p.isDirtyCheck());
  if (dirty) {
    e.preventDefault();
    e.returnValue = '';
  }
});

// Cierra todas las instancias abiertas. Lo llama el teardown del shell: los
// popups se montan en <body>, así que desmontar el árbol sin esto dejaba un
// formulario huérfano flotando sobre la página normal de webtrees.
export function closeAllPopups() {
  [...openStack].forEach((p) => p.close());
}

export default class FormPopup {
  constructor() {
    this.backdrop = null;
    this.dialog = null;
    this.trigger = null;
    this.onRequestClose = null;
    this.keyHandler = null;
  }

  isOpen() {
    return this.backdrop !== null;
  }

  isTop() {
    return openStack[openStack.length - 1] === this;
  }

  /**
   * content: a DOM node. onRequestClose (optional) is called on Escape /
   * backdrop / × — return false to veto (e.g. unsaved changes).
   * wide: broader dialog for the multi-tab advanced editor.
   */
  open({
    title, content, onRequestClose = null, wide = false, isDirty = null,
  }) {
    if (this.isOpen()) {
      // Replace content in place: keep the stack position and the original
      // trigger so focus still lands right when the popup finally closes.
      const keepTrigger = this.trigger;
      this.unmount();
      this.trigger = keepTrigger;
    } else {
      this.trigger = document.activeElement;
      openStack.push(this);
    }
    this.onRequestClose = onRequestClose;
    // Consulta de «sucio» sin efectos (el beforeunload global la usa; a
    // diferencia de onRequestClose nunca abre un confirm).
    this.isDirtyCheck = isDirty;

    this.backdrop = document.createElement('div');
    this.backdrop.className = 'itree-form-popup';
    this.backdrop.style.zIndex = String(BASE_Z + openStack.indexOf(this));
    this.backdrop.addEventListener('pointerdown', (e) => {
      if (e.target === this.backdrop && this.isTop()) {
        this.requestClose();
      }
    });

    this.dialog = document.createElement('div');
    this.dialog.className = wide
      ? 'itree-form-popup__dialog itree-form-popup__dialog--wide'
      : 'itree-form-popup__dialog';
    this.dialog.setAttribute('role', 'dialog');
    this.dialog.setAttribute('aria-modal', 'true');
    this.dialog.setAttribute('aria-label', title);

    const head = document.createElement('div');
    head.className = 'itree-form-popup__head';
    const heading = document.createElement('h2');
    heading.className = 'itree-form-popup__title';
    heading.textContent = title;
    head.appendChild(heading);
    const closeBtn = document.createElement('button');
    closeBtn.type = 'button';
    closeBtn.className = 'itree-form-popup__close';
    closeBtn.textContent = '×';
    closeBtn.title = t('close');
    closeBtn.setAttribute('aria-label', t('close'));
    closeBtn.addEventListener('click', () => this.requestClose());
    head.appendChild(closeBtn);
    this.dialog.appendChild(head);

    const body = document.createElement('div');
    body.className = 'itree-form-popup__body';
    body.appendChild(content);
    this.dialog.appendChild(body);

    this.backdrop.appendChild(this.dialog);
    mountRoot().appendChild(this.backdrop);

    this.keyHandler = (e) => {
      // Only the topmost popup reacts: every open instance has a capture
      // listener on document, so lower ones must stay inert.
      if (!this.isTop()) {
        return;
      }
      if (e.key === 'Escape') {
        // stopImmediatePropagation: every open popup listens on document,
        // and a replace-in-place open() re-registers a lower popup AFTER the
        // one stacked above it — plain stopPropagation would let that lower
        // handler consume the SAME Escape (isTop turns true once this one
        // closes) and collapse two layers with one key press. It also still
        // beats the shell's own Escape handlers.
        e.stopImmediatePropagation();
        // An open date-picker inside this dialog owns the Escape: close just
        // the calendar (DateField listens for this event), keep the popup.
        const dpick = this.dialog.querySelector('.itree-dpick.is-open');
        if (dpick) {
          dpick.dispatchEvent(new CustomEvent('itree-dpick-close'));
          return;
        }
        this.requestClose();
      } else if (e.key === 'Tab') {
        this.trapFocus(e);
      }
    };
    // Capture phase: beat the shell's own Escape handlers (panel, overlay).
    document.addEventListener('keydown', this.keyHandler, true);

    // Only the topmost popup may take focus: a background re-render of a
    // lower instance (advanced editor refresh after an op settles) must not
    // steal the focus from — and break the focus trap of — the popup above.
    if (this.isTop()) {
      const first = this.dialog.querySelector(FOCUSABLE);
      if (first) {
        // preventScroll: focusing must never scroll an ancestor (the tree
        // stage is a clipped viewport that would shift and stay shifted).
        first.focus({ preventScroll: true });
      }
    }
  }

  requestClose() {
    if (this.onRequestClose && this.onRequestClose() === false) {
      return;
    }
    this.close();
  }

  close() {
    if (!this.backdrop) {
      return;
    }
    const { trigger } = this;
    const wasTop = this.isTop();
    const hadFocus = this.dialog && this.dialog.contains(document.activeElement);
    const index = openStack.indexOf(this);
    if (index !== -1) {
      openStack.splice(index, 1);
    }
    this.unmount();
    // Closing a non-top instance shifts stack positions: renumber so a popup
    // opened later never reuses a z-index still held by one above it.
    openStack.forEach((instance, i) => {
      const { backdrop } = instance;
      if (backdrop) {
        backdrop.style.zIndex = String(BASE_Z + i);
      }
    });
    // Restore focus only when this popup actually owned it (it was the top,
    // or the focus sat inside its dialog): a background close must not yank
    // the focus out of a popup still open above. The trigger may live inside
    // the popup below in the stack — isConnected still holds there, so focus
    // returns into that popup.
    if ((wasTop || hadFocus) && trigger && trigger.isConnected && trigger.focus) {
      // preventScroll: the trigger often lives inside the SVG stage; a plain
      // focus() scroll-into-views the stage and knocks the whole shell off.
      trigger.focus({ preventScroll: true });
    }
  }

  // Remove DOM + listeners without touching the stack (shared by close()
  // and the replace-content path of open()).
  unmount() {
    if (!this.backdrop) {
      return;
    }
    document.removeEventListener('keydown', this.keyHandler, true);
    this.keyHandler = null;
    this.backdrop.remove();
    this.backdrop = null;
    this.dialog = null;
    this.onRequestClose = null;
    this.isDirtyCheck = null;
    this.trigger = null;
  }

  trapFocus(e) {
    const nodes = [...this.dialog.querySelectorAll(FOCUSABLE)]
      .filter((el) => !el.disabled && el.offsetParent !== null);
    if (nodes.length === 0) {
      return;
    }
    const first = nodes[0];
    const last = nodes[nodes.length - 1];
    if (e.shiftKey && document.activeElement === first) {
      e.preventDefault();
      last.focus();
    } else if (!e.shiftKey && document.activeElement === last) {
      e.preventDefault();
      first.focus();
    }
  }
}
