import t from '../i18n';
import {
  messageContent, tabbedPanes, personDataForm, inlineFactEditor,
} from './forms';
import { vitalsSpecs, nameOp, sexOp } from './operations';
import { factFieldSpec } from './factEdit';
import { gedcomToSlash } from './DateField';

/**
 * Advanced multi-tab edit popup for one individual (Datos / Eventos /
 * Familia / Eliminar). It owns a DEDICATED FormPopup instance, distinct from
 * the one used by createOperations: the sub-flows it delegates to (add
 * relative, unlink/delete confirmations) therefore stack ON TOP of it.
 *
 * Saves go through the shared editService queue; after each settled op that
 * touches the open person, the popup re-fetches both JSONs and re-renders in
 * place (keeping the active tab). It only closes itself when the person was
 * deleted — the shell's own op:settled subscriber then moves the selection.
 */

function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) {
    node.className = className;
  }
  if (text !== undefined) {
    node.textContent = text;
  }
  return node;
}

const PENCIL_SVG = '<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor"'
  + ' stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">'
  + '<path d="M12 20h9"></path><path d="M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4z"></path></svg>';

const PLUS_SVG = '<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor"'
  + ' stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">'
  + '<path d="M12 5v14M5 12h14"></path></svg>';

function iconButton(isAdd, title) {
  const btn = el('button', isAdd ? 'itree-edit itree-edit--add' : 'itree-edit');
  btn.type = 'button';
  btn.title = title;
  btn.setAttribute('aria-label', title);
  btn.innerHTML = isAdd ? PLUS_SVG : PENCIL_SVG;
  return btn;
}

// Marriage row label: "Matrimonio · Husband × Wife".
function marriageLabel(family) {
  const husb = family.husb ? family.husb.label : t('unknown');
  const wife = family.wife ? family.wife.label : t('unknown');
  return `${t('marriage')} · ${husb} × ${wife}`;
}

// Synthetic lines for a fact that does not exist yet: inlineFactEditor +
// eventEditFields then produce exactly the newFactFields payload (the level-1
// line with '' value plus non-empty DATE/PLAC inserts) for /new.
function syntheticLines(tag) {
  return { levels: ['1'], tags: [tag], values: [''] };
}

export default function createAdvancedEdit({
  editService, operations, popup, detailUrl, editContextUrl, rootXref = '',
}) {
  // State of the currently-open person; popup.isOpen() gates every async
  // continuation, openSeq guards against a newer open()/refresh() winning.
  let state = null;
  let openSeq = 0;
  let refreshTimer = null;
  // Ops submitted from this popup that have not settled yet, plus whether the
  // rendered content predates a record change. Fact ids rotate on every
  // accepted edit, so posting a fact_id from stale content would be silently
  // dropped by updateFact(); both flags gate the Save button and the pencils.
  let inFlight = 0;
  let viewStale = false;

  const maybeUnbusy = () => {
    // Re-enable the Datos form only when every op settled WITHOUT changing
    // the record (error/csrf): on success the refresh re-renders a fresh form.
    if (inFlight === 0 && !viewStale && state && state.dataForm) {
      state.dataForm.setBusy(false);
      // The send failed, so the form's content is unsaved input again: the
      // close guard must confirm for it once more.
      state.dataSubmitted = false;
    }
  };

  const submitTracked = (op) => {
    inFlight += 1;
    editService.submit(op).then(() => {
      inFlight -= 1;
      maybeUnbusy();
    });
  };

  const title = () => {
    const base = t('editIndividual');
    return state && state.personLabel ? `${base} — ${state.personLabel}` : base;
  };

  const opLabel = (rowLabel) => (state.personLabel ? `${rowLabel} · ${state.personLabel}` : rowLabel);

  // Only UNSENT user input blocks closing: a Datos form whose values were
  // already enqueued (dataSubmitted) keeps differing from its initial values
  // until the refresh re-renders, but it is not "dirty" for the close guard.
  const isDirty = () => !!(state
    && ((state.dataForm && state.dataForm.isDirty() && !state.dataSubmitted)
      || state.eventEditorOpen));

  const onRequestClose = () => !isDirty() || window.confirm(t('discardChanges'));

  // ── Datos ─────────────────────────────────────────────────────────
  function buildDataPane() {
    const { detail, xref } = state;
    const { vitals } = detail;
    if (!vitals) {
      return messageContent(t('notEditable'));
    }
    const specs = vitalsSpecs(vitals);
    const form = personDataForm({
      given: specs.values.given,
      surname: specs.values.surname,
      sex: specs.values.sex,
    });
    state.dataForm = form;
    form.el.addEventListener('submit', (e) => {
      e.preventDefault();
      const values = form.getValues();
      // Blanking the whole name would delete the NAME line and its sources.
      if (values.given.trim() === '' && values.surname.trim() === '') {
        form.showError(t('nameRequired'));
        return;
      }
      const ops = [];
      const push = (labelKey, op) => {
        if (op) {
          ops.push({ label: opLabel(t(labelKey)), ...op });
        }
      };
      push('given', nameOp(vitals, detail.newFactUrl, specs, values));
      push('sex', sexOp(vitals, detail.newFactUrl, specs, values));
      // Nothing changed → nothing to send; the popup stays open either way
      // (the op:settled refresh re-renders it with the saved values).
      if (ops.length === 0) {
        return;
      }
      // Disable Save until the ops settle and the refresh re-renders: extra
      // clicks would enqueue duplicate POSTs, and against /new each POST
      // would createFact() the same fact twice.
      form.setBusy(true);
      state.dataSubmitted = true;
      ops.forEach((op) => submitTracked({
        ...op, expect: 'redirect', affected: [xref],
      }));
    });
    return form.el;
  }

  // ── Eventos ───────────────────────────────────────────────────────

  // Rows: dated timeline facts + BIRT/DEAT placeholders + one MARR per family.
  function eventRows() {
    const { detail, ctx } = state;
    const rows = [];
    (detail.timeline || []).forEach((entry) => {
      if (entry.updateUrl && entry.lines) {
        rows.push({
          label: entry.label,
          summary: [entry.date, entry.place].filter(Boolean).join(' · '),
          lines: entry.lines,
          url: entry.updateUrl,
          deleteUrl: entry.deleteUrl,
          pending: entry.pending,
          isNew: false,
        });
      }
    });
    const { vitals } = detail;
    if (vitals && !vitals.birt && detail.newFactUrl) {
      rows.push({
        label: t('birth'), summary: '', lines: syntheticLines('BIRT'), url: detail.newFactUrl, isNew: true,
      });
    }
    if (vitals && !vitals.deat && detail.newFactUrl) {
      rows.push({
        label: t('death'), summary: '', lines: syntheticLines('DEAT'), url: detail.newFactUrl, isNew: true,
      });
    }
    ((ctx && ctx.fams) || []).forEach((family) => {
      if (family.marr) {
        const spec = factFieldSpec(family.marr.lines);
        rows.push({
          label: marriageLabel(family),
          // Raw GEDCOM date from lines: display the everyday form when the
          // value has one (unlike timeline e.date, already server-localised).
          summary: [gedcomToSlash(spec.dateValue) || spec.dateValue, spec.placValue]
            .filter(Boolean).join(' · '),
          lines: family.marr.lines,
          url: family.marr.updateUrl,
          deleteUrl: family.marr.deleteUrl,
          pending: family.marr.pending,
          isNew: false,
        });
      } else if (family.newFactUrl) {
        rows.push({
          label: marriageLabel(family), summary: '', lines: syntheticLines('MARR'), url: family.newFactUrl, isNew: true,
        });
      }
    });
    return rows;
  }

  function buildEventsPane() {
    const pane = el('div', 'itree-adv');
    const rows = eventRows();
    if (rows.length === 0) {
      pane.appendChild(el('p', 'itree-adv__hint', t('noEvents')));
      return pane;
    }
    const list = el('div', 'itree-adv__rows');

    // One in-place editor at a time inside the popup.
    const closeEditor = () => {
      const open = state.eventEditorOpen;
      if (open) {
        open.restore();
        state.eventEditorOpen = null;
      }
    };

    rows.forEach((row) => {
      const rowEl = el('div', 'itree-adv__row');

      const paintStatic = () => {
        rowEl.classList.remove('is-editing');
        rowEl.textContent = '';
        rowEl.appendChild(el('span', 'itree-adv__row-label', row.label));
        const summary = row.isNew ? `(${t('addEvent').toLowerCase()})` : row.summary;
        rowEl.appendChild(el('span', 'itree-adv__row-value', summary));
        if (row.pending) {
          rowEl.appendChild(el('span', 'itree-adv__row-pending', `● ${t('pendingMark')}`));
        }
        const btn = iconButton(row.isNew, row.isNew ? t('addEvent') : t('edit'));
        btn.addEventListener('click', () => {
          // While an op is in flight or the content predates a change, the
          // row's updateUrl carries a fact_id that may already have rotated:
          // updateFact() would silently ignore it. Wait for the re-render.
          if (inFlight > 0 || viewStale) {
            return;
          }
          closeEditor();
          const deleteTitle = state.personLabel
            ? `${row.label} — ${state.personLabel}` : row.label;
          const editor = inlineFactEditor(
            { label: row.label, lines: row.lines, deleteUrl: row.deleteUrl },
            {
              onCancel: closeEditor,
              onSave: (fields) => {
                closeEditor();
                submitTracked({
                  label: opLabel(row.label),
                  url: row.url,
                  fields,
                  expect: 'redirect',
                  affected: [state.xref],
                });
              },
              // Confirmation stacks on top (operations' own popup); the
              // op:settled refresh repaints this popup once the 204 lands.
              onDelete: row.deleteUrl ? () => {
                closeEditor();
                operations.deleteFact({
                  url: row.deleteUrl,
                  label: deleteTitle,
                  affected: [state.xref],
                  // Count the delete against inFlight too: while it is on
                  // the wire the row's fact ids are already doomed, so the
                  // pencils must stay gated.
                  track: submitTracked,
                });
              } : null,
            },
          );
          rowEl.classList.add('is-editing');
          rowEl.textContent = '';
          rowEl.appendChild(editor.el);
          state.eventEditorOpen = { restore: paintStatic };
          editor.focus();
        });
        rowEl.appendChild(btn);
      };

      paintStatic();
      list.appendChild(rowEl);
    });
    pane.appendChild(list);
    return pane;
  }

  // ── Familia ───────────────────────────────────────────────────────
  function buildFamilyPane() {
    const pane = el('div', 'itree-adv');

    pane.appendChild(el('h3', 'itree-adv__section-title', t('addRelativesTitle')));
    const grid = el('div', 'itree-adv__grid');
    [
      ['father', t('addFather')],
      ['mother', t('addMother')],
      ['spouse', t('addSpouse')],
      ['child', t('addChild')],
      ['sibling', t('addSibling')],
    ].forEach(([kind, label]) => {
      const btn = el('button', 'itree-form__btn', label);
      btn.type = 'button';
      // Opens the operations popup ON TOP of this one (separate instance).
      btn.addEventListener('click', () => operations.addRelative(state.xref, kind, state.personLabel));
      grid.appendChild(btn);
    });
    pane.appendChild(grid);

    // Unlink section: one pill per displayed relative, styled like the
    // creation grid but in the danger-outline variant.
    const groups = (state.detail.groups || []).filter((g) => (g.people || []).some((p) => p.xref));
    if (groups.length > 0) {
      pane.appendChild(el('h3', 'itree-adv__section-title', t('removeRelativesTitle')));
      groups.forEach((group) => {
        pane.appendChild(el('span', 'itree-adv__row-label', group.label));
        const unlinkGrid = el('div', 'itree-adv__grid');
        group.people.forEach((person) => {
          if (!person.xref) {
            return;
          }
          const btn = el(
            'button',
            'itree-form__btn itree-form__btn--danger-outline',
            `${person.name || '?'} — ${t('unlink')}`,
          );
          btn.type = 'button';
          // Confirmation opens stacked on top (operations' own popup).
          btn.addEventListener('click', () => operations.unlink(state.xref, person.xref, person.name || '', group.role));
          unlinkGrid.appendChild(btn);
        });
        pane.appendChild(unlinkGrid);
      });
    }

    pane.appendChild(el('p', 'itree-adv__hint', t('familyTabHint')));
    return pane;
  }

  // ── Eliminar ──────────────────────────────────────────────────────

  // Where to land if the open person gets deleted: their first clickable
  // relative, or the shell's original root.
  function deleteFallback() {
    let found = null;
    (state.detail.groups || []).some((group) => {
      found = (group.people || []).find((p) => p.clickable && p.xref) || null;
      return found !== null;
    });
    return { xref: found ? found.xref : rootXref, label: found ? found.name : '' };
  }

  function buildDeletePane() {
    const pane = el('div', 'itree-adv');
    pane.appendChild(el('p', 'itree-form__notice', t('dangerZoneIntro')));

    const zone = el('div', 'itree-adv__danger');
    zone.appendChild(el('h3', 'itree-adv__section-title', t('deletePerson')));
    zone.appendChild(el('p', 'itree-adv__hint', t('confirmDelete')));
    const delBtn = el('button', 'itree-form__btn itree-form__btn--danger', t('deletePerson'));
    delBtn.type = 'button';
    delBtn.addEventListener('click', () => {
      operations.deletePerson(state.xref, state.personLabel, deleteFallback());
    });
    zone.appendChild(delBtn);
    pane.appendChild(zone);
    return pane;
  }

  // ── Assembly / refresh ────────────────────────────────────────────
  function render() {
    viewStale = false;
    state.dataForm = null;
    state.dataSubmitted = false;
    state.eventEditorOpen = null;
    const content = tabbedPanes([
      { label: t('tabData'), el: buildDataPane() },
      { label: t('tabEvents'), el: buildEventsPane() },
      { label: t('tabFamily'), el: buildFamilyPane() },
      { label: t('tabDelete'), el: buildDeletePane(), tabClass: 'itree-tabs__tab--danger' },
    ], {
      active: state.activeTab,
      onChange: (i) => {
        state.activeTab = i;
      },
    });
    popup.open({
      title: title(), content, wide: true, onRequestClose,
    });
  }

  function showError(message) {
    const content = messageContent(message);
    content.addEventListener('click', (e) => {
      if (e.target.closest('[data-itree-form-cancel]')) {
        popup.close();
      }
    });
    popup.open({ title: title(), content, wide: true });
  }

  async function refresh() {
    if (!popup.isOpen() || !state) {
      return;
    }
    // Ops from this popup still in flight: rendering now would rebuild the
    // Datos form from pre-op data, re-enabling Save and dropping the user's
    // submitted state. Defer until they settle (they always do).
    if (inFlight > 0) {
      window.clearTimeout(refreshTimer);
      refreshTimer = window.setTimeout(refresh, 350);
      return;
    }
    const { xref } = state;
    const seq = openSeq;
    let detail;
    let ctx;
    try {
      [detail, ctx] = await Promise.all([
        editService.fetchDetail(detailUrl, xref),
        editService.fetchEditContext(editContextUrl, xref),
      ]);
    } catch (err) {
      // Keep the current content rather than blanking it, but retry: leaving
      // it silently stale would lose the next edit (rotated fact ids), and
      // viewStale keeps the editors blocked until a refresh succeeds.
      if (seq === openSeq && popup.isOpen() && state && state.xref === xref) {
        window.clearTimeout(refreshTimer);
        refreshTimer = window.setTimeout(refresh, 2000);
      }
      return;
    }
    if (seq !== openSeq || !popup.isOpen() || !state || state.xref !== xref) {
      return;
    }
    // An op was submitted while the GETs were in flight: this snapshot is
    // already stale, and rendering it would undo the form's busy state.
    if (inFlight > 0) {
      window.clearTimeout(refreshTimer);
      refreshTimer = window.setTimeout(refresh, 350);
      return;
    }
    state.detail = detail;
    state.ctx = ctx;
    render();
  }

  /**
   * detail = the enriched panel detail already loaded by the shell, or null
   * to fetch it here (in parallel with the edit context) — the pending-create
   * flow only knows the new xref.
   */
  async function openPerson(xref, detail, personLabel) {
    openSeq += 1;
    const seq = openSeq;
    state = {
      xref,
      personLabel: personLabel || '',
      detail,
      ctx: null,
      activeTab: 0,
      dataForm: null,
      dataSubmitted: false,
      eventEditorOpen: null,
      pendingCreate: false,
    };
    popup.open({ title: title(), content: messageContent(t('loading')), wide: true });
    let ctx = null;
    let loadedDetail = detail;
    try {
      if (detail) {
        ctx = await editService.fetchEditContext(editContextUrl, xref);
      } else {
        [loadedDetail, ctx] = await Promise.all([
          editService.fetchDetail(detailUrl, xref),
          editService.fetchEditContext(editContextUrl, xref),
        ]);
      }
    } catch (err) {
      ctx = null;
    }
    if (seq !== openSeq || !popup.isOpen()) {
      return;
    }
    if (!ctx || !loadedDetail) {
      showError(t('ctxError'));
      return;
    }
    if (ctx.canEdit === false) {
      showError(t('notEditable'));
      return;
    }
    state.detail = loadedDetail;
    state.ctx = ctx;
    render();
  }

  // Refresh the open popup after every op that touched this person; close it
  // when the person themselves was deleted (the shell moves the selection).
  const onOpSettled = (event) => {
    const { op, result } = event.detail;
    if (!popup.isOpen()) {
      // The popup may be closed with ops still in flight: drop any scheduled
      // refresh so no timer outlives it (refresh() would no-op anyway).
      window.clearTimeout(refreshTimer);
      return;
    }
    if (!state || result.stale) {
      return;
    }
    // Pending-create handoff: a "save and add details" op settled while ITS
    // placeholder popup is still up → morph it into the new person's editor.
    // The token ties op and placeholder together: with two queued creates,
    // the first one settling must not steal the second one's placeholder.
    if (op.openAdvanced && state.pendingCreate) {
      if (op.createToken !== state.createToken) {
        // An older create's handoff; this placeholder awaits a newer op. Its
        // own toast already reported the outcome — nothing to do here.
        return;
      }
      if (result.newXref && (result.status === 'accepted' || result.status === 'pending')) {
        openPerson(result.newXref, null, op.personLabel || state.personLabel);
      } else {
        // The op's own toast already reported the failure.
        popup.close();
      }
      return;
    }
    if (result.status !== 'accepted' && result.status !== 'pending') {
      return;
    }
    // No person open yet (pending create waiting on ANOTHER op): nothing to
    // refresh, and fetching with a null xref would break.
    if (!state.xref) {
      return;
    }
    if (op.deletedXref && op.deletedXref === state.xref) {
      popup.close();
      return;
    }
    if (!(op.affected || []).includes(state.xref) && !result.newXref) {
      return;
    }
    // The record changed: block fact editors until the re-render lands.
    viewStale = true;
    window.clearTimeout(refreshTimer);
    refreshTimer = window.setTimeout(refresh, 350);
  };
  editService.addEventListener('op:settled', onOpSettled);

  return {
    /** Detach from the shared editService (call on shell teardown). */
    dispose() {
      editService.removeEventListener('op:settled', onOpSettled);
      window.clearTimeout(refreshTimer);
    },
    open: openPerson,
    /**
     * Placeholder popup while a "save and add details" create is in flight:
     * onOpSettled swaps it for the real editor once the newXref arrives.
     * Returns a token the caller must stamp on the op (op.createToken) so the
     * settle handoff only fires for the op this placeholder belongs to.
     */
    openPendingCreate(personLabel) {
      openSeq += 1;
      state = {
        xref: null,
        personLabel: personLabel || '',
        detail: null,
        ctx: null,
        activeTab: 0,
        dataForm: null,
        dataSubmitted: false,
        eventEditorOpen: null,
        pendingCreate: true,
        createToken: openSeq,
      };
      // showError = generic message content with a wired Close button; the
      // user may close freely, the create keeps running in the background.
      showError(t('working'));
      return state.createToken;
    },
  };
}
