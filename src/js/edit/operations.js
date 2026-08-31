import t from '../i18n';
import {
  relativeForm, messageContent, confirmContent, tabbedPanes, linkForm,
  addFactForm, mediaForm,
} from './forms';
import { buildIndi, buildFam } from './payloads';
import {
  factFieldSpec, composeNameValue, newFactFields,
  nameEditFields, sexEditFields, eventEditFields,
} from './factEdit';

/**
 * Orchestrates "add relative": fetches the person's EditContext, picks the
 * right core endpoint per the operation matrix (which parent slot is free,
 * how many families the person has, …), opens the local form popup, and
 * queues the POST on the EditService. Tree refresh is driven separately by
 * the shell's op:settled subscriber.
 */

const OPPOSITE_SEX = { M: 'F', F: 'M' };

// ── Vitals helpers (NAME/SEX/BIRT/DEAT from the enriched detail) ──
// Named exports: the advanced editor (advancedEdit.js) reuses them for its
// "Datos" tab instead of duplicating the fact-to-fields logic.

// Field specs for the facts that exist, plus the form's prefill values.
export function vitalsSpecs(vitals) {
  const name = vitals.name ? factFieldSpec(vitals.name.lines) : null;
  const sex = vitals.sex ? factFieldSpec(vitals.sex.lines) : null;
  const birt = vitals.birt ? factFieldSpec(vitals.birt.lines) : null;
  const deat = vitals.deat ? factFieldSpec(vitals.deat.lines) : null;
  return {
    name,
    sex,
    birt,
    deat,
    values: {
      given: name ? name.given : '',
      surname: name ? name.surname : '',
      sex: sex ? sex.value : 'U',
      birthDate: birt ? birt.dateValue : '',
      birthPlace: birt ? birt.placValue : '',
      deathDate: deat ? deat.dateValue : '',
      deathPlace: deat ? deat.placValue : '',
    },
  };
}

// Each *Op returns { url, fields } for one changed fact, or null. Existing
// facts go through update-fact/{fact_id}; missing ones through /new.
export function nameOp(vitals, newFactUrl, spec, values) {
  const given = values.given.trim();
  const surname = values.surname.trim();
  if (spec.name) {
    const fields = nameEditFields(vitals.name.lines, spec.name, given, surname);
    return fields ? { url: vitals.name.updateUrl, fields } : null;
  }
  if (given === '' && surname === '') {
    return null;
  }
  const subs = [];
  if (given !== '') {
    subs.push({ tag: 'GIVN', value: given });
  }
  if (surname !== '') {
    subs.push({ tag: 'SURN', value: surname });
  }
  return {
    url: newFactUrl,
    fields: newFactFields('NAME', composeNameValue(given, surname, ''), subs),
  };
}

export function sexOp(vitals, newFactUrl, spec, values) {
  if (spec.sex) {
    const fields = sexEditFields(vitals.sex.lines, spec.sex, values.sex);
    return fields ? { url: vitals.sex.updateUrl, fields } : null;
  }
  if (values.sex === 'U') {
    return null;
  }
  return { url: newFactUrl, fields: newFactFields('SEX', values.sex, []) };
}

export function eventOp(fact, newFactUrl, tag, spec, date, place) {
  if (fact) {
    const fields = eventEditFields(fact.lines, spec, { value: '', date, place });
    return fields ? { url: fact.updateUrl, fields } : null;
  }
  const dateVal = (date || '').trim();
  const placeVal = (place || '').trim();
  if (dateVal === '' && placeVal === '') {
    return null;
  }
  const subs = [];
  if (dateVal !== '') {
    subs.push({ tag: 'DATE', value: dateVal });
  }
  if (placeVal !== '') {
    subs.push({ tag: 'PLAC', value: placeVal });
  }
  return { url: newFactUrl, fields: newFactFields(tag, '', subs) };
}

// ── Unlink helpers (change-family-members payloads) ──

// The family, within the panel person's EditContext, that links them to the
// relative — located by the relative's panel role (labels are localised, the
// role key is not).
function findFamilyFor(ctx, relXref, role) {
  const inSlot = (family) => (family.husb && family.husb.xref === relXref)
    || (family.wife && family.wife.xref === relXref);
  const inChildren = (family) => (family.children || []).some((c) => c.xref === relXref);
  if (role === 'parents') {
    return ctx.famc.find(inSlot) || null;
  }
  if (role === 'siblings') {
    return ctx.famc.find(inChildren) || null;
  }
  if (role === 'spouses') {
    return ctx.fams.find(inSlot) || null;
  }
  if (role === 'children') {
    return ctx.fams.find(inChildren) || null;
  }
  return null;
}

// change-family-members payload = the family's CURRENT members minus the one
// being removed; the core diffs old vs new and deletes just that link. An
// empty CHIL list is simply omitted (the handler defaults to []).
function unlinkFields(family, relXref, role) {
  const spouseSlot = role === 'parents' || role === 'spouses';
  const keep = (stub) => (stub && !(spouseSlot && stub.xref === relXref) ? stub.xref : '');
  const children = (family.children || [])
    .map((c) => c.xref)
    .filter((childXref) => spouseSlot || childXref !== relXref);
  return {
    xref: family.famId,
    HUSB: keep(family.husb),
    WIFE: keep(family.wife),
    'CHIL[]': children,
  };
}

// ── Relation-line helpers (edit/remove a link picked on an edge) ──

// The family entry (fams or famc) with a given famId inside an EditContext.
function findFamilyById(ctx, famId) {
  return (ctx.fams || []).find((family) => family.famId === famId)
    || (ctx.famc || []).find((family) => family.famId === famId)
    || null;
}

// Which slot of the family a member occupies: 'husb' | 'wife' | 'child'.
function memberSlot(family, xref) {
  if (family.husb && family.husb.xref === xref) {
    return 'husb';
  }
  if (family.wife && family.wife.xref === xref) {
    return 'wife';
  }
  if ((family.children || []).some((c) => c.xref === xref)) {
    return 'child';
  }
  return null;
}

// change-family-members payload with any number of members swapped at once:
// changes = { oldXref: newXref }. Untouched slots re-post their current xref.
function replaceManyFields(family, changes) {
  const swap = (xref) => (changes[xref] != null ? changes[xref] : xref);
  const slot = (stub) => (stub ? swap(stub.xref) : '');
  return {
    xref: family.famId,
    HUSB: slot(family.husb),
    WIFE: slot(family.wife),
    'CHIL[]': (family.children || []).map((c) => swap(c.xref)),
  };
}

// ── Link-existing helpers (operation-matrix rows 11-14) ──

const slotXref = (stub) => (stub ? stub.xref : '');

/**
 * Link plan for father/mother: fill the empty HUSB/WIFE slot of an existing
 * parents' family (fill-slot), or — when there is no parents' family at all —
 * add THIS person as a child of the chosen one's family (child-of-chosen).
 * With every slot taken the native edit is the only safe path (unsupported).
 */
function parentLinkPlan(ctx, kind) {
  const slotKey = kind === 'father' ? 'husb' : 'wife';
  const gap = ctx.famc.find((family) => family[slotKey] === null && family.actions);
  if (gap) {
    return { mode: 'fill-slot', family: gap, slotKey };
  }
  if (ctx.famc.length === 0) {
    return { mode: 'child-of-chosen' };
  }
  return { mode: 'unsupported', notice: t('linkParentsFull') };
}

// { url, fields } for one link submit, or null when a needed family is
// missing (child-of-chosen before any editable family was found).
function linkSubmit(linkPlan, ctx, values) {
  if (linkPlan.mode === 'link-spouse') {
    return {
      url: ctx.actions.linkSpouse,
      fields: { spid: values.xref, ...buildFam(values) },
    };
  }
  if (linkPlan.mode === 'link-child') {
    const chosen = values.famId
      ? linkPlan.families.find((family) => family.famId === values.famId)
      : linkPlan.families[0];
    if (!chosen) {
      return null;
    }
    return {
      url: ctx.actions.linkChildTemplate.replace('XREFPLACEHOLDER', values.xref),
      fields: { famid: chosen.famId, PEDI: 'birth' },
    };
  }
  if (linkPlan.mode === 'fill-slot') {
    const { family, slotKey } = linkPlan;
    return {
      url: ctx.actions.changeFamilyMembers,
      fields: {
        xref: family.famId,
        HUSB: slotKey === 'husb' ? values.xref : slotXref(family.husb),
        WIFE: slotKey === 'wife' ? values.xref : slotXref(family.wife),
        'CHIL[]': (family.children || []).map((c) => c.xref),
      },
    };
  }
  // child-of-chosen: the anchor becomes a child of the chosen one's family.
  if (!values.chosenFamId) {
    return null;
  }
  return {
    url: ctx.actions.linkChildTemplate.replace('XREFPLACEHOLDER', ctx.xref),
    fields: { famid: values.chosenFamId, PEDI: 'birth' },
  };
}

// hooks.onCreateDetail(label) is bound AFTER construction (by the shell, to
// the advanced editor) to avoid an operations ↔ advancedEdit circular import.
export default function createOperations({
  editService, popup, editContextUrl, hooks = {},
}) {
  function showMessage(title, text) {
    const content = messageContent(text);
    content.addEventListener('click', (e) => {
      if (e.target.closest('[data-itree-form-cancel]')) {
        popup.close();
      }
    });
    popup.open({ title, content });
  }

  // Danger confirmation popup; runs onConfirm after closing.
  function openConfirm(title, text, confirmLabel, onConfirm) {
    const content = confirmContent(text, confirmLabel);
    content.addEventListener('click', (e) => {
      if (e.target.closest('[data-itree-form-confirm]')) {
        popup.close();
        onConfirm();
        return;
      }
      if (e.target.closest('[data-itree-form-cancel]')) {
        popup.close();
      }
    });
    popup.open({ title, content });
  }

  function wireCancel(node) {
    node.addEventListener('click', (e) => {
      if (e.target.closest('[data-itree-form-cancel]')) {
        popup.requestClose();
      }
    });
  }

  // El formulario queda en «Guardando…» hasta conocer el resultado del POST:
  // antes se cerraba ANTES de enviar y un fallo perdía todo lo tecleado. En
  // error, los valores siguen en pantalla y el mensaje aparece inline.
  function submitKeepingForm(form, op) {
    form.setBusy(true);
    return editService.submit(op).then((result) => {
      if (result.status === 'accepted' || result.status === 'pending') {
        popup.close();
        return result;
      }
      form.setBusy(false);
      let msg = result.message || '';
      if (/^HTTP \d+$/.test(msg)) {
        msg = t('serverError');
      } else if (msg === 'op-timeout') {
        msg = t('opTimeout');
      } else if (result.status === 'csrf') {
        msg = t('opCsrf');
      } else if (result.status === 'auth-lost') {
        msg = t('opAuthLost');
      } else if (msg === '') {
        msg = t('opError');
      }
      form.showError(msg);
      return result;
    });
  }

  function wireCreateSubmit(form, plan) {
    // Fallback for engines without SubmitEvent.submitter: the detail button
    // flags itself just before the submit event it triggers.
    let detailClicked = false;
    const detailBtn = form.el.querySelector('[data-itree-save-detail]');
    if (detailBtn) {
      detailBtn.addEventListener('click', () => {
        detailClicked = true;
        window.setTimeout(() => {
          detailClicked = false;
        }, 0);
      });
    }
    form.el.addEventListener('submit', (e) => {
      e.preventDefault();
      const openDetail = detailClicked
        || !!(e.submitter && e.submitter.hasAttribute('data-itree-save-detail'));
      detailClicked = false;
      const values = form.getValues();
      if (values.given.trim() === '' && values.surname.trim() === '') {
        form.showError(t('nameRequired'));
        return;
      }
      if (!form.datesValid()) {
        form.showError(t('badDate'));
        return;
      }
      const url = plan.resolveUrl(values);
      if (!url) {
        form.showError(t('ctxError'));
        return;
      }
      const fields = {
        ...buildIndi(values),
        ...(plan.withMarriage ? buildFam(values) : {}),
      };
      const op = {
        label: plan.opLabel,
        url,
        fields,
        expect: 'redirect',
        affected: plan.affected,
      };
      if (openDetail) {
        // advancedEdit's op:settled subscriber opens the new person from
        // these extra fields once the create settles with a newXref. The
        // placeholder popup opens BEFORE the submit so its token can be
        // stamped on the op: the handoff only fires for a matching pair.
        op.openAdvanced = true;
        op.personLabel = `${values.given.trim()} ${values.surname.trim()}`.trim();
        if (hooks.onCreateDetail) {
          op.createToken = hooks.onCreateDetail(op.personLabel);
        }
      }
      submitKeepingForm(form, op);
    });
  }

  // The "link an existing person" pane next to the creation form. Row 14
  // (child-of-chosen) needs the CHOSEN person's editable families, fetched
  // right after the pick.
  function buildLinkPane(linkPlan, ctx, title) {
    if (linkPlan.mode === 'unsupported') {
      const content = messageContent(linkPlan.notice);
      wireCancel(content);
      return { el: content, isDirty: () => false };
    }

    let pickSeq = 0;
    const form = linkForm({
      searchUrl: ctx.actions.search,
      withMarriage: linkPlan.mode === 'link-spouse',
      families: linkPlan.mode === 'link-child' ? linkPlan.families : null,
      chosenFamilySelect: linkPlan.mode === 'child-of-chosen',
      onPick: async (person) => {
        form.clearError();
        if (linkPlan.mode !== 'child-of-chosen') {
          return;
        }
        pickSeq += 1;
        const seq = pickSeq;
        if (!person) {
          form.setChosenFamilies([]);
          return;
        }
        let chosenCtx = null;
        try {
          chosenCtx = await editService.fetchEditContext(editContextUrl, person.xref);
        } catch (err) {
          chosenCtx = null;
        }
        if (seq !== pickSeq) {
          return;
        }
        if (!chosenCtx) {
          form.setChosenFamilies([]);
          form.showError(t('ctxError'));
          return;
        }
        const editable = (chosenCtx.fams || []).filter((family) => family.actions);
        form.setChosenFamilies(editable);
        if (editable.length === 0) {
          form.showError(t('linkNoFamily'));
        }
      },
    });
    wireCancel(form.el);

    form.el.addEventListener('submit', (e) => {
      e.preventDefault();
      const values = form.getValues();
      if (!values.xref) {
        form.showError(t('linkPersonRequired'));
        return;
      }
      if (!form.datesValid()) {
        form.showError(t('badDate'));
        return;
      }
      const submit = linkSubmit(linkPlan, ctx, values);
      if (!submit) {
        form.showError(t('linkNoFamily'));
        return;
      }
      submitKeepingForm(form, {
        label: title,
        url: submit.url,
        fields: submit.fields,
        expect: 'redirect',
        affected: [ctx.xref, values.xref],
      });
    });

    return form;
  }

  /**
   * plan = { title, opLabel, affected, formOpts, resolveUrl(values) → url,
   *          withMarriage } — resolveUrl runs at submit time so the family
   * selector (multiple FAMS/FAMC) can pick the endpoint. With a linkPlan the
   * creation form and the link pane share the popup as tabs.
   */
  function openCreateForm(plan, linkPlan, ctx) {
    const form = relativeForm({ ...plan.formOpts, withMarriage: plan.withMarriage });
    wireCancel(form.el);
    wireCreateSubmit(form, plan);

    if (!linkPlan) {
      popup.open({
        title: plan.title,
        content: form.el,
        onRequestClose: () => !form.isDirty() || window.confirm(t('discardChanges')),
        isDirty: () => form.isDirty(),
      });
      return;
    }

    const link = buildLinkPane(linkPlan, ctx, plan.title);
    popup.open({
      title: plan.title,
      content: tabbedPanes([
        { label: t('tabCreate'), el: form.el },
        { label: t('tabLink'), el: link.el },
      ]),
      onRequestClose: () => (!form.isDirty() && !link.isDirty())
        || window.confirm(t('discardChanges')),
    });
  }

  // Sello por apertura: el popup es COMPARTIDO, y «popup.isOpen()» solo no
  // distingue de quién es — cerrar el «Cargando…» de A y abrir B antes de que
  // resolviera el fetch de A pintaba el formulario de A dentro del popup de B.
  let ctxSeq = 0;

  async function loadContext(title, xref) {
    ctxSeq += 1;
    const mySeq = ctxSeq;
    popup.open({ title, content: messageContent(t('loading')) });
    let ctx = null;
    try {
      ctx = await editService.fetchEditContext(editContextUrl, xref);
    } catch (err) {
      if (mySeq === ctxSeq && popup.isOpen()) {
        showMessage(title, t('ctxError'));
      }
      return null;
    }
    // Closing the "loading" popup is a cancel: the resolved fetch must not
    // resurrect the form (nor leave an orphan overlay). El sello descarta
    // además respuestas de un flujo YA sustituido por otro.
    if (mySeq !== ctxSeq || !popup.isOpen()) {
      return null;
    }
    if (!ctx || ctx.canEdit === false) {
      showMessage(title, t('notEditable'));
      return null;
    }
    return ctx;
  }

  /**
   * Resolve the editable family behind a relation line, silently (no popup):
   * tries each candidate anchor in turn until one yields an editable context
   * that lists famId. One locked endpoint must not veto an action that only
   * needs the FAMILY's permission (change-family-members checks the family,
   * not the clicked person). Returns { ctx, family } or { error: i18nKey }.
   */
  async function resolveFamilyCore(anchors, famId) {
    let fetched = false;
    for (let i = 0; i < anchors.length; i += 1) {
      let ctx = null;
      try {
        // Sequential on purpose: the first editable anchor wins and the
        // fallbacks are only needed when the previous one was locked.
        // eslint-disable-next-line no-await-in-loop
        ctx = await editService.fetchEditContext(editContextUrl, anchors[i]);
      } catch (err) {
        ctx = null;
      }
      if (ctx) {
        fetched = true;
        if (ctx.canEdit !== false) {
          const family = findFamilyById(ctx, famId);
          if (family) {
            return { ctx, family };
          }
        }
      }
    }
    return { error: fetched ? 'notEditable' : 'ctxError' };
  }

  /**
   * resolveFamilyCore wrapped in the popup chrome, for the flows that DO run
   * inside a popup (remove member, delete union): shows "Cargando…" while
   * resolving and the right message on failure. Returns { ctx, family }|null.
   */
  async function loadFamilyContext(title, anchors, famId) {
    ctxSeq += 1;
    const mySeq = ctxSeq;
    popup.open({ title, content: messageContent(t('loading')) });
    const resolved = await resolveFamilyCore(anchors, famId);
    // Same cancel semantics as loadContext: user closed while resolving.
    if (mySeq !== ctxSeq || !popup.isOpen()) {
      return null;
    }
    if (resolved.error) {
      showMessage(title, t(resolved.error));
      return null;
    }
    return resolved;
  }

  function parentPlan(ctx, kind, title) {
    const sex = kind === 'father' ? 'M' : 'F';
    const slotKey = kind === 'father' ? 'husb' : 'wife';
    const gap = ctx.famc.find((family) => family[slotKey] === null
      && family.actions && family.actions.addSpouse);
    if (gap) {
      // Fill the empty HUSB/WIFE slot of the existing parents' family.
      return {
        title,
        opLabel: title,
        affected: [ctx.xref],
        withMarriage: true,
        formOpts: { fixedSex: sex, surname: kind === 'father' ? ctx.names.surname : '' },
        resolveUrl: () => gap.actions.addSpouse,
      };
    }
    // No parents' family yet, or both slots taken (→ a second family).
    return {
      title,
      opLabel: title,
      affected: [ctx.xref],
      withMarriage: false,
      // Con ambos padres ya registrados, el flujo pide confirmación previa
      // (ver addRelative): un párrafo dentro del formulario no bastaba para
      // evitar padres duplicados por despiste.
      secondFamily: ctx.famc.length > 0,
      formOpts: {
        fixedSex: sex,
        surname: kind === 'father' ? ctx.names.surname : '',
        notice: ctx.famc.length > 0 ? t('secondFamilyNotice') : null,
      },
      resolveUrl: () => ctx.actions.addParent,
    };
  }

  function childPlan(ctx, title) {
    const editable = ctx.fams.filter((family) => family.actions && family.actions.addChild);
    const surname = ctx.sex === 'M' ? ctx.names.surname : '';
    if (editable.length === 0) {
      // No family yet: the core creates a one-parent family around the anchor.
      return {
        title,
        opLabel: title,
        affected: [ctx.xref],
        withMarriage: false,
        formOpts: { surname },
        resolveUrl: () => ctx.actions.addChildToIndividual,
      };
    }
    return {
      title,
      opLabel: title,
      affected: [ctx.xref],
      withMarriage: false,
      formOpts: { surname, families: editable },
      resolveUrl: (values) => {
        const chosen = values.famId
          ? editable.find((family) => family.famId === values.famId)
          : editable[0];
        return chosen ? chosen.actions.addChild : null;
      },
    };
  }

  function siblingPlan(ctx, title) {
    const editable = ctx.famc.filter((family) => family.actions && family.actions.addChild);
    if (editable.length === 0) {
      return null;
    }
    return {
      title,
      opLabel: title,
      affected: [ctx.xref],
      withMarriage: false,
      formOpts: { surname: ctx.names.surname, families: editable },
      resolveUrl: (values) => {
        const chosen = values.famId
          ? editable.find((family) => family.famId === values.famId)
          : editable[0];
        return chosen ? chosen.actions.addChild : null;
      },
    };
  }

  return {
    /** kind: 'father' | 'mother' | 'spouse' | 'child' | 'sibling' */
    async addRelative(xref, kind, personLabel) {
      const key = `add${kind.charAt(0).toUpperCase()}${kind.slice(1)}`;
      const title = personLabel ? `${t(key)} — ${personLabel}` : t(key);

      const ctx = await loadContext(title, xref);
      if (!ctx) {
        return;
      }

      let plan;
      let linkPlan = null;
      if (kind === 'father' || kind === 'mother') {
        plan = parentPlan(ctx, kind, title);
        linkPlan = parentLinkPlan(ctx, kind);
      } else if (kind === 'spouse') {
        plan = {
          title,
          opLabel: title,
          affected: [ctx.xref],
          withMarriage: true,
          formOpts: { defaultSex: OPPOSITE_SEX[ctx.sex] || 'U' },
          resolveUrl: () => ctx.actions.addSpouseToIndividual,
        };
        linkPlan = { mode: 'link-spouse' };
      } else if (kind === 'sibling') {
        plan = siblingPlan(ctx, title);
        if (!plan) {
          showMessage(title, t('needParentFirst'));
          return;
        }
      } else {
        plan = childPlan(ctx, title);
        const editable = ctx.fams.filter((family) => family.actions);
        linkPlan = editable.length > 0
          ? { mode: 'link-child', families: editable }
          : { mode: 'unsupported', notice: t('linkChildNeedsFamily') };
      }

      if (plan.secondFamily) {
        // Paso de confirmación con Cancelar como salida natural: crear una
        // segunda familia es legítimo (adopción) pero casi siempre es un
        // despiste cuando ambos padres ya existen.
        openConfirm(title, t('secondFamilyConfirm'), t('continueAnyway'), () => {
          openCreateForm(plan, linkPlan, ctx);
        });
        return;
      }
      openCreateForm(plan, linkPlan, ctx);
    },

    /**
     * Marca la unión como divorciada añadiendo un hecho DIV a la familia
     * (estado de pareja, paridad MyHeritage). La línea pasa a discontinua y
     * la insignia a tachada en el siguiente refresco.
     */
    async markDivorce(anchors, famId, coupleLabel) {
      const title = coupleLabel ? `${t('markDivorce')} — ${coupleLabel}` : t('markDivorce');
      const resolved = await loadFamilyContext(title, anchors, famId);
      if (!resolved) {
        return;
      }
      const { family } = resolved;
      if (!family || !family.newFactUrl) {
        showMessage(title, t('notEditable'));
        return;
      }
      popup.close();
      editService.submit({
        label: title,
        url: family.newFactUrl,
        fields: newFactFields('DIV', '', []),
        expect: 'redirect',
        // El estado viaja en families[].marriage: hace falta recarga completa.
        topology: true,
      });
    },

    /** Fill a phantom spouse: anchorXref is the family's existing parent. */
    async completePhantom(anchorXref, famId) {
      const title = t('completeSpouse');
      const ctx = await loadContext(title, anchorXref);
      if (!ctx) {
        return;
      }
      const family = ctx.fams.find((f) => f.famId === famId);
      const url = family && family.actions ? family.actions.addSpouse : null;
      if (!url) {
        showMessage(title, t('slotTaken'));
        return;
      }
      const missing = family.husb === null ? 'M' : 'F';
      openCreateForm({
        title,
        opLabel: title,
        affected: [anchorXref],
        withMarriage: true,
        formOpts: { fixedSex: missing },
        resolveUrl: () => url,
      });
    },

    /**
     * Add a brand-new fact through the panel section "+" buttons.
     * group: 'EVEN' (timeline) | 'FACT' (attributes). Posts to the person's
     * update-fact/new endpoint with the tag chosen in the local form.
     */
    async addFact(xref, group, personLabel) {
      const base = group === 'FACT' ? t('addFactTitle') : t('addEventTitle');
      const title = personLabel ? `${base} — ${personLabel}` : base;
      const ctx = await loadContext(title, xref);
      if (!ctx) {
        return;
      }
      const form = addFactForm(group);
      wireCancel(form.el);
      form.el.addEventListener('submit', (e) => {
        e.preventDefault();
        if (!form.datesValid()) {
          form.showError(t('badDate'));
          return;
        }
        const values = form.getValues();
        // A completely empty fact would be pruned by the core anyway.
        if (values.type === '' && values.value === ''
            && values.date === '' && values.place === '') {
          form.showError(t('factEmpty'));
          return;
        }
        const subs = [];
        if ((values.tag === 'EVEN' || values.tag === 'FACT') && values.type !== '') {
          subs.push({ tag: 'TYPE', value: values.type });
        }
        if (values.date !== '') {
          subs.push({ tag: 'DATE', value: values.date });
        }
        if (values.place !== '') {
          subs.push({ tag: 'PLAC', value: values.place });
        }
        submitKeepingForm(form, {
          label: title,
          url: ctx.actions.newFactUrl,
          fields: newFactFields(values.tag, values.value, subs),
          expect: 'redirect',
          affected: [xref],
        });
      });
      popup.open({
        title,
        content: form.el,
        onRequestClose: () => !form.isDirty() || window.confirm(t('discardChanges')),
        isDirty: () => form.isDirty(),
      });
    },

    /**
     * Upload one image (camera button on the card): create the media object
     * through the core's JSON endpoint, then link it with a new OBJE fact.
     * The media record itself is auto-accepted server-side; only the OBJE
     * link goes through moderation.
     */
    async addMedia(xref, personLabel) {
      const title = personLabel ? `${t('addImage')} — ${personLabel}` : t('addImage');
      const ctx = await loadContext(title, xref);
      if (!ctx) {
        return;
      }
      if (!ctx.actions.createMedia) {
        showMessage(title, t('mediaUnavailable'));
        return;
      }
      const form = mediaForm();
      wireCancel(form.el);
      form.el.addEventListener('submit', (e) => {
        e.preventDefault();
        const values = form.getValues();
        if (!values.file) {
          form.showError(t('imageRequired'));
          return;
        }
        // create-media-object contract (core modal fields): a multipart body
        // with file_location=upload, the binary under `file`, auto=1 (let the
        // server pick a unique filename) and the remaining fields present but
        // empty. It answers JSON whose `value` is the '@X…@' pointer.
        const body = new FormData();
        body.append('file_location', 'upload');
        body.append('file', values.file);
        body.append('auto', '1');
        body.append('folder', '');
        body.append('new_file', '');
        body.append('title', values.title);
        body.append('type', '');
        body.append('media-note', '');
        body.append('restriction', '');
        // El popup espera al resultado de la subida (submitKeepingForm): si
        // falla, el fichero elegido y el título siguen en el formulario.
        submitKeepingForm(form, {
          label: personLabel ? `${t('addImage')} · ${personLabel}` : t('addImage'),
          url: ctx.actions.createMedia,
          fields: body,
          expect: 'json',
          affected: [],
        }).then((result) => {
          if (result.status !== 'accepted') {
            return; // El formulario ya muestra el error inline.
          }
          const pointer = result.json && result.json.value ? result.json.value : '';
          if (pointer === '') {
            // Defensive: classifyJson already turns value==='' into an error
            // toast; this only fires on an unexpected JSON shape (no value).
            showMessage(title, t('opError'));
            return;
          }
          editService.submit({
            label: title,
            url: ctx.actions.newFactUrl,
            fields: newFactFields('OBJE', pointer, []),
            expect: 'redirect',
            affected: [xref],
          });
        });
      });
      popup.open({
        title,
        content: form.el,
        onRequestClose: () => !form.isDirty() || window.confirm(t('discardChanges')),
        isDirty: () => form.isDirty(),
      });
    },

    /**
     * Delete the person outright (DeleteRecord, 204 — the core unlinks them
     * from every family first). fallback = { xref, label } tells the shell
     * where to land when the deleted person was the selected one.
     */
    async deletePerson(xref, personLabel, fallback) {
      const title = personLabel ? `${t('deletePerson')} — ${personLabel}` : t('deletePerson');
      const ctx = await loadContext(title, xref);
      if (!ctx) {
        return;
      }
      openConfirm(title, t('confirmDelete'), t('deletePerson'), () => {
        editService.submit({
          label: title,
          url: ctx.actions.delete,
          fields: {},
          expect: 'nocontent',
          topology: true,
          affected: [xref],
          deletedXref: xref,
          fallbackXref: fallback ? fallback.xref : null,
          fallbackLabel: fallback ? fallback.label : '',
        });
      });
    },

    /**
     * Delete one existing fact (DeleteFact endpoint, empty 204 response)
     * after a stacked confirmation. label doubles as the confirm title and
     * the toast label ('{fact} — {person}'). Callers with in-flight
     * accounting (advanced editor, panel inline editor) pass `track`, a
     * submit-like function, so the delete counts against their gates and a
     * concurrent re-edit cannot post a fact_id that is being deleted.
     */
    deleteFact({
      url, label, affected, track,
    }) {
      openConfirm(label, t('confirmDeleteFact'), t('delete'), () => {
        const submit = track || ((op) => editService.submit(op));
        submit({
          label,
          url,
          fields: {},
          expect: 'nocontent',
          affected,
        });
      });
    },

    /**
     * Remove the family link between the panel's person (xref) and one of
     * their displayed relatives (relXref, shown under `role`). Re-posts the
     * family's members minus that one to change-family-members.
     */
    async unlink(xref, relXref, relLabel, role) {
      const title = relLabel ? `${t('unlink')} — ${relLabel}` : t('unlink');
      const ctx = await loadContext(title, xref);
      if (!ctx) {
        return;
      }
      const family = findFamilyFor(ctx, relXref, role);
      if (!family) {
        showMessage(title, t('ctxError'));
        return;
      }
      if (!family.actions) {
        showMessage(title, t('notEditable'));
        return;
      }
      const fields = unlinkFields(family, relXref, role);
      openConfirm(title, t('confirmUnlink'), t('unlink'), () => {
        editService.submit({
          label: title,
          url: ctx.actions.changeFamilyMembers,
          fields,
          expect: 'redirect',
          topology: true,
          affected: [xref, relXref],
        });
      });
    },

    /**
     * Resolve the editable family behind a relation line WITHOUT any popup —
     * the in-menu inline editor drives its own UI. The menu prefetches this
     * as soon as it opens so the picker is ready by the time the pencil is
     * clicked. Returns { ctx, family } or { error: i18nKey }.
     */
    resolveFamily(anchors, famId) {
      return resolveFamilyCore(anchors, famId);
    },

    /**
     * Submit one inline member swap (oldXref → newXref) against a family
     * already obtained from resolveFamily. Validates synchronously; returns
     * null on success (op queued, toasts/refresh take over) or the i18n key
     * of the rejection for the inline error line. Picking the same person
     * counts as "keep" and succeeds without posting anything.
     */
    swapMember(resolved, oldXref, newXref, label) {
      const { ctx, family } = resolved;
      if (!family.actions) {
        return 'notEditable';
      }
      if (memberSlot(family, oldXref) === null) {
        return 'ctxError';
      }
      if (newXref === oldXref) {
        return null;
      }
      if (memberSlot(family, newXref) !== null) {
        return 'replaceAlreadyMember';
      }
      editService.submit({
        label: label ? `${t('editRelation')} — ${label}` : t('editRelation'),
        url: ctx.actions.changeFamilyMembers,
        fields: replaceManyFields(family, { [oldXref]: newXref }),
        expect: 'redirect',
        topology: true,
        affected: [ctx.xref, oldXref, newXref],
      });
      return null;
    },

    /**
     * Sever one family link picked on a relation line: re-posts the family's
     * members minus that person. Same payload as the panel's unlink, but the
     * family is located by its xref rather than by a panel role.
     */
    async removeMember(anchors, famId, relXref, relLabel) {
      const title = relLabel ? `${t('removePerson')} ${relLabel}` : t('deleteRelation');
      const found = await loadFamilyContext(title, anchors, famId);
      if (!found) {
        return;
      }
      const { ctx, family } = found;
      if (!family.actions) {
        showMessage(title, t('notEditable'));
        return;
      }
      const slot = memberSlot(family, relXref);
      if (!slot) {
        showMessage(title, t('ctxError'));
        return;
      }
      const fields = unlinkFields(family, relXref, slot === 'child' ? 'children' : 'spouses');
      openConfirm(title, t('confirmUnlink'), t('unlink'), () => {
        editService.submit({
          label: title,
          url: ctx.actions.changeFamilyMembers,
          fields,
          expect: 'redirect',
          topology: true,
          affected: [ctx.xref, relXref],
        });
      });
    },

    /**
     * Delete a childless union outright (DeleteRecord on the FAM record; the
     * core cleans the partners' FAMS pointers). Only offered when the family
     * has no children, so no filiation link can be silently lost.
     */
    async deleteUnion(anchors, famId) {
      const title = t('deleteRelation');
      const found = await loadFamilyContext(title, anchors, famId);
      if (!found) {
        return;
      }
      const { ctx, family } = found;
      if ((family.children || []).length > 0) {
        // The rendered graph said childless but the fresh context disagrees
        // (the tree can lag behind an edit): refuse rather than orphan kids.
        showMessage(title, t('unionHasChildren'));
        return;
      }
      if (!family.actions || !family.actions.delete) {
        // The server withholds the delete route both on missing permission
        // and on children hidden by privacy — either way, not deletable.
        showMessage(title, t('notEditable'));
        return;
      }
      openConfirm(title, t('confirmDeleteUnion'), t('deleteRelation'), () => {
        editService.submit({
          label: title,
          url: family.actions.delete,
          fields: {},
          expect: 'nocontent',
          topology: true,
          affected: [ctx.xref],
        });
      });
    },
  };
}
