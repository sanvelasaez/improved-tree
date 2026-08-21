import t from '../i18n';
import {
  factFieldSpec, nameEditFields, sexEditFields, eventEditFields,
} from './factEdit';
import { dateField, normalizeGedcomDate } from './DateField';
import mountPersonSearch from './PersonSearch';

/**
 * Local form templates for the edit popups — plain DOM builders, no HTML
 * strings and no fetching of webtrees' own forms. Each builder returns
 * { el, getValues, isDirty } (plus extras noted per builder); the caller
 * wires submit/cancel through the returned form element's events.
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

let fieldSeq = 0;

function textField(labelText, opts = {}) {
  fieldSeq += 1;
  const wrap = el('label', 'itree-form__field');
  wrap.setAttribute('for', `itree-ff-${fieldSeq}`);
  wrap.appendChild(el('span', 'itree-form__label', labelText));
  const input = el('input', 'itree-form__input');
  input.type = 'text';
  input.id = `itree-ff-${fieldSeq}`;
  input.autocomplete = 'off';
  input.spellcheck = false;
  if (opts.placeholder) {
    input.placeholder = opts.placeholder;
  }
  if (opts.value) {
    input.value = opts.value;
  }
  wrap.appendChild(input);
  return { wrap, input };
}

function selectField(labelText, options, selected) {
  fieldSeq += 1;
  const wrap = el('label', 'itree-form__field');
  wrap.setAttribute('for', `itree-ff-${fieldSeq}`);
  wrap.appendChild(el('span', 'itree-form__label', labelText));
  const select = el('select', 'itree-form__input');
  select.id = `itree-ff-${fieldSeq}`;
  options.forEach(([value, label]) => {
    const opt = el('option', null, label);
    opt.value = value;
    if (value === selected) {
      opt.selected = true;
    }
    select.appendChild(opt);
  });
  wrap.appendChild(select);
  return { wrap, select };
}

function eventFields(date, place) {
  const row = el('div', 'itree-form__row');
  row.appendChild(date.wrap);
  row.appendChild(place.wrap);
  return row;
}

// Shared error line + Cancel/Save footer appended to every form.
function formChrome(form) {
  const errorEl = el('p', 'itree-form__error');
  errorEl.hidden = true;
  form.appendChild(errorEl);

  const footer = el('div', 'itree-form__footer');
  const cancelBtn = el('button', 'itree-form__btn', t('cancel'));
  cancelBtn.type = 'button';
  cancelBtn.setAttribute('data-itree-form-cancel', '');
  footer.appendChild(cancelBtn);
  const saveBtn = el('button', 'itree-form__btn itree-form__btn--primary', t('save'));
  saveBtn.type = 'submit';
  footer.appendChild(saveBtn);
  form.appendChild(footer);

  return { errorEl, cancelBtn, saveBtn };
}

function familyLabel(family) {
  const husb = family.husb ? family.husb.label : t('unknown');
  const wife = family.wife ? family.wife.label : t('unknown');
  let label = `${husb} × ${wife}`;
  // Dos familias «× Desconocido» eran literalmente idénticas en el selector:
  // los hijos ya registrados son lo único que las separa a ojos del usuario.
  const kids = (family.children || []).map((c) => c && c.label).filter(Boolean);
  if (kids.length > 0) {
    const shown = kids.slice(0, 2).join(', ');
    label += ` — ${t('familyOf')} ${shown}${kids.length > 2 ? '…' : ''}`;
  }
  return label;
}

/**
 * Creation form for a new relative.
 * opts = {
 *   fixedSex: 'M'|'F'|null, defaultSex, surname (prefill),
 *   withMarriage: bool, notice: string|null,
 *   families: [familyEditContext]|null  (shown as a selector when > 1),
 * }
 * getValues() → { given, surname, sex, birthDate, birthPlace, deathDate,
 *                 deathPlace, marrDate, marrPlace, famId }
 */
export function relativeForm(opts) {
  const form = el('form', 'itree-form');
  form.noValidate = true;

  if (opts.notice) {
    form.appendChild(el('p', 'itree-form__notice', opts.notice));
  }

  let familySelect = null;
  if (opts.families && opts.families.length > 1) {
    const field = selectField(
      t('family'),
      opts.families.map((family) => [family.famId, familyLabel(family)]),
      opts.families[0].famId,
    );
    familySelect = field.select;
    form.appendChild(field.wrap);
  }

  const given = textField(t('given'));
  const surname = textField(t('surname'), { value: opts.surname || '' });
  const nameRow = el('div', 'itree-form__row');
  nameRow.appendChild(given.wrap);
  nameRow.appendChild(surname.wrap);
  form.appendChild(nameRow);

  let sexSelect = null;
  if (!opts.fixedSex) {
    const field = selectField(t('sex'), [
      ['U', t('sexU')], ['M', t('sexM')], ['F', t('sexF')],
    ], opts.defaultSex || 'U');
    sexSelect = field.select;
    form.appendChild(field.wrap);
  }

  const dateFields = [];
  const birthDate = dateField(t('date'), {
    placeholder: t('datePlaceholder'),
    // Nacimiento de un antepasado: el calendario vacío abre ~80 años atrás.
    emptyStartYear: new Date().getFullYear() - 80,
  });
  dateFields.push(birthDate);
  const birthPlace = textField(t('place'));
  const birthSet = el('fieldset', 'itree-form__group');
  birthSet.appendChild(el('legend', 'itree-form__legend', t('birth')));
  birthSet.appendChild(eventFields(birthDate, birthPlace));
  form.appendChild(birthSet);

  const deathDate = dateField(t('date'), {
    placeholder: t('datePlaceholder'),
    emptyStartYear: new Date().getFullYear() - 30,
  });
  dateFields.push(deathDate);
  const deathPlace = textField(t('place'));
  const deathDetails = el('details', 'itree-form__collapse');
  deathDetails.appendChild(el('summary', 'itree-form__legend', t('death')));
  deathDetails.appendChild(eventFields(deathDate, deathPlace));
  form.appendChild(deathDetails);

  let marrDate = null;
  let marrPlace = null;
  if (opts.withMarriage) {
    marrDate = dateField(t('date'), { placeholder: t('datePlaceholder') });
    dateFields.push(marrDate);
    marrPlace = textField(t('place'));
    const marrSet = el('fieldset', 'itree-form__group');
    marrSet.appendChild(el('legend', 'itree-form__legend', t('marriage')));
    marrSet.appendChild(eventFields(marrDate, marrPlace));
    form.appendChild(marrSet);
  }

  const { errorEl, cancelBtn, saveBtn } = formChrome(form);

  // Secondary submit: create AND open the advanced editor on the new person.
  // operations.js tells the two submitters apart via the data attribute.
  const detailBtn = el('button', 'itree-form__btn itree-form__btn--outline', t('saveAndDetail'));
  detailBtn.type = 'submit';
  detailBtn.setAttribute('data-itree-save-detail', '');
  saveBtn.parentNode.appendChild(detailBtn);

  const getValues = () => ({
    given: given.input.value,
    surname: surname.input.value,
    sex: opts.fixedSex || (sexSelect ? sexSelect.value : 'U'),
    birthDate: normalizeGedcomDate(birthDate.input.value),
    birthPlace: birthPlace.input.value,
    deathDate: normalizeGedcomDate(deathDate.input.value),
    deathPlace: deathPlace.input.value,
    marrDate: marrDate ? normalizeGedcomDate(marrDate.input.value) : '',
    marrPlace: marrPlace ? marrPlace.input.value : '',
    famId: familySelect ? familySelect.value : null,
  });

  const initial = JSON.stringify(getValues());

  return {
    el: form,
    getValues,
    isDirty: () => JSON.stringify(getValues()) !== initial,
    datesValid: () => dateFields.every((field) => field.isValid()),
    showError(message) {
      errorEl.textContent = message;
      errorEl.hidden = false;
    },
    setBusy(busy) {
      saveBtn.disabled = busy;
      cancelBtn.disabled = busy;
      detailBtn.disabled = busy;
      // Classic loop: assigning through a forEach parameter trips
      // no-param-reassign, and for...of is banned by airbnb.
      for (let i = 0; i < dateFields.length; i += 1) {
        dateFields[i].button.disabled = busy;
      }
    },
  };
}

/**
 * Prefilled NAME/SEX form for the advanced editor's "Datos" tab. prefill =
 * { given, surname, sex }. No Cancel button: the tab lives inside the
 * advanced popup, which has its own close affordances.
 */
export function personDataForm(prefill) {
  const form = el('form', 'itree-form');
  form.noValidate = true;

  const given = textField(t('given'), { value: prefill.given });
  const surname = textField(t('surname'), { value: prefill.surname });
  const nameRow = el('div', 'itree-form__row');
  nameRow.appendChild(given.wrap);
  nameRow.appendChild(surname.wrap);
  form.appendChild(nameRow);

  const sexField = selectField(t('sex'), [
    ['U', t('sexU')], ['M', t('sexM')], ['F', t('sexF')],
  ], prefill.sex || 'U');
  form.appendChild(sexField.wrap);

  const errorEl = el('p', 'itree-form__error');
  errorEl.hidden = true;
  form.appendChild(errorEl);

  const footer = el('div', 'itree-form__footer');
  const saveBtn = el('button', 'itree-form__btn itree-form__btn--primary', t('save'));
  saveBtn.type = 'submit';
  footer.appendChild(saveBtn);
  form.appendChild(footer);

  const getValues = () => ({
    given: given.input.value,
    surname: surname.input.value,
    sex: sexField.select.value,
  });

  const initial = JSON.stringify(getValues());

  return {
    el: form,
    getValues,
    isDirty: () => JSON.stringify(getValues()) !== initial,
    showError(message) {
      errorEl.textContent = message;
      errorEl.hidden = false;
    },
    setBusy(busy) {
      saveBtn.disabled = busy;
    },
  };
}

/**
 * In-place editor for one fact row of the panel (timeline / attributes).
 * row = { label, lines, deleteUrl? }; handlers = { onSave(fields),
 * onCancel(), onDelete()? }. Escape cancels. onSave receives the complete
 * update-fact arrays; when the inputs are unchanged the editor just cancels
 * (no POST). The Delete button only shows for existing, deletable facts
 * (row.deleteUrl present — synthetic "add" rows never carry one).
 */
export function inlineFactEditor(row, handlers) {
  const spec = factFieldSpec(row.lines);
  const form = el('form', 'itree-form itree-inline');
  form.noValidate = true;

  const fieldsRow = el('div', 'itree-form__row');
  let given = null;
  let surname = null;
  let sexSelect = null;
  let valueInput = null;
  let dateInput = null;
  let placeInput = null;

  if (spec.kind === 'name') {
    given = textField(t('given'), { value: spec.given });
    surname = textField(t('surname'), { value: spec.surname });
    fieldsRow.appendChild(given.wrap);
    fieldsRow.appendChild(surname.wrap);
  } else if (spec.kind === 'sex') {
    const field = selectField(t('sex'), [
      ['U', t('sexU')], ['M', t('sexM')], ['F', t('sexF')],
    ], spec.value);
    sexSelect = field.select;
    fieldsRow.appendChild(field.wrap);
  } else {
    if (spec.valueEditable) {
      valueInput = textField(row.label || '', { value: spec.value });
      fieldsRow.appendChild(valueInput.wrap);
    }
    dateInput = dateField(t('date'), {
      placeholder: t('datePlaceholder'), value: spec.dateValue,
    });
    placeInput = textField(t('place'), { value: spec.placValue });
    fieldsRow.appendChild(dateInput.wrap);
    fieldsRow.appendChild(placeInput.wrap);
  }
  form.appendChild(fieldsRow);

  const { errorEl, cancelBtn } = formChrome(form);
  cancelBtn.addEventListener('click', () => handlers.onCancel());

  if (row.deleteUrl && handlers.onDelete) {
    const deleteBtn = el('button', 'itree-form__btn itree-form__btn--danger', t('delete'));
    deleteBtn.type = 'button';
    deleteBtn.addEventListener('click', () => handlers.onDelete());
    cancelBtn.parentNode.insertBefore(deleteBtn, cancelBtn);
  }

  form.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') {
      e.stopPropagation();
      // With the mini calendar open, Escape only closes the calendar (the
      // popup path is handled earlier by FormPopup's capture listener).
      const dpick = form.querySelector('.itree-dpick.is-open');
      if (dpick) {
        dpick.dispatchEvent(new CustomEvent('itree-dpick-close'));
        return;
      }
      handlers.onCancel();
    }
  });

  form.addEventListener('submit', (e) => {
    e.preventDefault();
    if (dateInput && !dateInput.isValid()) {
      errorEl.textContent = t('badDate');
      errorEl.hidden = false;
      return;
    }
    let fields;
    if (spec.kind === 'name') {
      fields = nameEditFields(row.lines, spec, given.input.value, surname.input.value);
    } else if (spec.kind === 'sex') {
      fields = sexEditFields(row.lines, spec, sexSelect.value);
    } else {
      fields = eventEditFields(row.lines, spec, {
        value: valueInput ? valueInput.input.value : '',
        date: normalizeGedcomDate(dateInput.input.value),
        place: placeInput.input.value,
      });
    }
    if (!fields) {
      handlers.onCancel();
      return;
    }
    handlers.onSave(fields);
  });

  return {
    el: form,
    focus() {
      const input = form.querySelector('input, select');
      if (input) {
        input.focus();
      }
    },
  };
}

/**
 * Confirmation content for destructive operations: explanatory text plus a
 * Cancel / danger-confirm footer. The caller listens for clicks on
 * [data-itree-form-confirm] / [data-itree-form-cancel].
 */
export function confirmContent(text, confirmLabel) {
  const wrap = el('div', 'itree-form');
  wrap.appendChild(el('p', 'itree-form__notice', text));
  const footer = el('div', 'itree-form__footer');
  const cancelBtn = el('button', 'itree-form__btn', t('cancel'));
  cancelBtn.type = 'button';
  cancelBtn.setAttribute('data-itree-form-cancel', '');
  footer.appendChild(cancelBtn);
  const confirmBtn = el('button', 'itree-form__btn itree-form__btn--danger', confirmLabel);
  confirmBtn.type = 'button';
  confirmBtn.setAttribute('data-itree-form-confirm', '');
  footer.appendChild(confirmBtn);
  wrap.appendChild(footer);
  return wrap;
}

/** Plain informational content (e.g. "add a parent first"). */
export function messageContent(text) {
  const wrap = el('div', 'itree-form');
  wrap.appendChild(el('p', 'itree-form__notice', text));
  const footer = el('div', 'itree-form__footer');
  const closeBtn = el('button', 'itree-form__btn', t('close'));
  closeBtn.type = 'button';
  closeBtn.setAttribute('data-itree-form-cancel', '');
  footer.appendChild(closeBtn);
  wrap.appendChild(footer);
  return wrap;
}

/**
 * Two-or-more panes under a tab bar; panes = [{ label, el, tabClass? }].
 * tabClass is appended to that pane's tab button (e.g. the red Delete tab).
 * Inactive panes are `hidden`, which also keeps their controls out of the
 * popup's focus trap (it filters on offsetParent).
 * opts = { active: initial index (default 0), onChange(i) } — onChange lets
 * the advanced editor remember the active tab across re-renders.
 */
export function tabbedPanes(panes, opts = {}) {
  const wrap = el('div', 'itree-tabs');
  const bar = el('div', 'itree-tabs__bar');
  bar.setAttribute('role', 'tablist');
  const buttons = [];
  const els = panes.map((pane) => pane.el);

  const activate = (index) => {
    els.forEach((_, i) => {
      const active = i === index;
      buttons[i].classList.toggle('is-active', active);
      buttons[i].setAttribute('aria-selected', active ? 'true' : 'false');
      els[i].hidden = !active;
    });
  };

  panes.forEach((pane, i) => {
    const cls = pane.tabClass ? `itree-tabs__tab ${pane.tabClass}` : 'itree-tabs__tab';
    const btn = el('button', cls, pane.label);
    btn.type = 'button';
    btn.setAttribute('role', 'tab');
    btn.addEventListener('click', () => {
      activate(i);
      if (opts.onChange) {
        opts.onChange(i);
      }
    });
    buttons.push(btn);
    bar.appendChild(btn);
  });
  wrap.appendChild(bar);
  panes.forEach((pane) => wrap.appendChild(pane.el));
  activate(Math.min(opts.active || 0, panes.length - 1));

  return wrap;
}

// GEDCOM tags offered by addFactForm, keyed by the panel section that opens
// it ('EVEN' = timeline, 'FACT' = attributes), with their i18n label keys.
const ADD_FACT_TAGS = {
  EVEN: [
    ['BIRT', 'birth'], ['CHR', 'christening'], ['BAPM', 'baptism'],
    ['DEAT', 'death'], ['BURI', 'burial'], ['CREM', 'cremation'],
    ['EVEN', 'customEvent'],
  ],
  FACT: [
    ['OCCU', 'occupation'], ['RESI', 'residence'], ['RELI', 'religion'],
    ['EDUC', 'education'], ['FACT', 'customFact'],
  ],
};

/**
 * "Add event / add fact" form for the panel section "+" buttons.
 * group = 'EVEN' | 'FACT'. Custom tags (EVEN/FACT) reveal an extra "type
 * description" input that becomes the fact's TYPE sub-line; the FACT group
 * also carries a value input (e.g. "OCCU Carpenter").
 * getValues() → { tag, type, value, date (GEDCOM), place }
 */
export function addFactForm(group) {
  const form = el('form', 'itree-form');
  form.noValidate = true;

  const tags = ADD_FACT_TAGS[group] || ADD_FACT_TAGS.EVEN;
  const tagField = selectField(
    t('factType'),
    tags.map(([tag, key]) => [tag, t(key)]),
    tags[0][0],
  );
  form.appendChild(tagField.wrap);

  const customType = textField(t('customType'));
  form.appendChild(customType.wrap);

  let valueField = null;
  if (group === 'FACT') {
    valueField = textField(t('value'));
    form.appendChild(valueField.wrap);
  }

  const date = dateField(t('date'), { placeholder: t('datePlaceholder') });
  const place = textField(t('place'));
  form.appendChild(eventFields(date, place));

  const { errorEl, cancelBtn, saveBtn } = formChrome(form);

  const syncCustom = () => {
    const isCustom = tagField.select.value === 'EVEN' || tagField.select.value === 'FACT';
    customType.wrap.hidden = !isCustom;
    if (!isCustom) {
      customType.input.value = '';
    }
  };
  syncCustom();
  tagField.select.addEventListener('change', syncCustom);

  const getValues = () => ({
    tag: tagField.select.value,
    type: customType.input.value.trim(),
    value: valueField ? valueField.input.value.trim() : '',
    date: normalizeGedcomDate(date.input.value),
    place: place.input.value.trim(),
  });

  const initial = JSON.stringify(getValues());

  return {
    el: form,
    getValues,
    isDirty: () => JSON.stringify(getValues()) !== initial,
    datesValid: () => date.isValid(),
    showError(message) {
      errorEl.textContent = message;
      errorEl.hidden = false;
    },
    setBusy(busy) {
      saveBtn.disabled = busy;
      cancelBtn.disabled = busy;
      date.button.disabled = busy;
    },
  };
}

/**
 * "Add image" form: one picture file plus an optional title. The caller
 * uploads it as a multipart POST to the core's create-media-object endpoint.
 * getValues() → { file: File|null, title }
 */
export function mediaForm() {
  const form = el('form', 'itree-form');
  form.noValidate = true;

  // Selector robusto: input file OCULTO + botón que llama a .click().
  // (El patrón anterior — <label for> envolviendo a su propio input — no
  // abría el diálogo en algunos navegadores.) La zona entera admite además
  // arrastrar y soltar una imagen desde el escritorio.
  const field = el('div', 'itree-form__field');
  field.appendChild(el('span', 'itree-form__label', t('imageFile')));

  // Input de archivo NATIVO y VISIBLE — lo más estándar que existe, sin
  // inputs ocultos ni activaciones sintéticas (en algún Chrome esas vías no
  // abrían el diálogo). El navegador pinta su propio botón «Elegir archivo».
  const fileInput = el('input', 'itree-form__input itree-form__input--file');
  fileInput.type = 'file';
  fileInput.accept = 'image/*';
  field.appendChild(fileInput);

  const zone = el('div', 'itree-dropzone');
  const zoneText = el('span', 'itree-dropzone__text', t('dropHint'));
  zone.appendChild(zoneText);
  const fileNameEl = el('span', 'itree-dropzone__file');
  fileNameEl.hidden = true;
  zone.appendChild(fileNameEl);
  field.appendChild(zone);
  form.appendChild(field);

  const title = textField(t('imageTitle'));
  form.appendChild(title.wrap);

  let picked = null;
  const stripExt = (name) => String(name || '').replace(/\.[^.]+$/, '');
  const setFile = (file) => {
    if (!file || (file.type && file.type.indexOf('image/') !== 0)) {
      return;
    }
    picked = file;
    fileNameEl.textContent = file.name;
    fileNameEl.hidden = false;
    // Título por defecto = nombre del archivo (sin extensión) mientras el
    // usuario no haya escrito uno propio.
    if (title.input.value.trim() === '' || title.input.dataset.autofilled === '1') {
      title.input.value = stripExt(file.name);
      title.input.dataset.autofilled = '1';
    }
  };
  title.input.addEventListener('input', () => {
    delete title.input.dataset.autofilled;
  });

  fileInput.addEventListener('change', () => {
    if (fileInput.files && fileInput.files.length > 0) {
      setFile(fileInput.files[0]);
    }
  });
  ['dragenter', 'dragover'].forEach((evt) => zone.addEventListener(evt, (e) => {
    e.preventDefault();
    zone.classList.add('is-over');
  }));
  ['dragleave', 'drop'].forEach((evt) => zone.addEventListener(evt, (e) => {
    e.preventDefault();
    zone.classList.remove('is-over');
  }));
  zone.addEventListener('drop', (e) => {
    const file = e.dataTransfer && e.dataTransfer.files && e.dataTransfer.files[0];
    setFile(file);
  });

  const { errorEl, cancelBtn, saveBtn } = formChrome(form);

  const getValues = () => ({
    file: picked,
    // Con el campo vacío, el título cae al nombre del archivo.
    title: title.input.value.trim() || (picked ? stripExt(picked.name) : ''),
  });

  return {
    el: form,
    getValues,
    isDirty: () => picked !== null || title.input.value.trim() !== '',
    showError(message) {
      errorEl.textContent = message;
      errorEl.hidden = false;
    },
    setBusy(busy) {
      saveBtn.disabled = busy;
      cancelBtn.disabled = busy;
      fileInput.disabled = busy;
    },
  };
}

/**
 * "Link an existing person" form: a PersonSearch picker plus, depending on
 * the mode, a static family selector (linking a child into one of MY
 * families), a dynamic one filled after the pick (linking through the CHOSEN
 * person's family), or marriage fields (linking a spouse).
 * opts = {
 *   searchUrl, withMarriage: bool, notice: string|null,
 *   families: [familyEditContext]|null   (static selector when > 1),
 *   chosenFamilySelect: bool             (dynamic, see setChosenFamilies),
 *   onPick(person|null)                  (fires on pick and on "change"),
 * }
 * getValues() → { xref|null, famId, chosenFamId, marrDate, marrPlace }
 */
export function linkForm(opts) {
  const form = el('form', 'itree-form');
  form.noValidate = true;

  if (opts.notice) {
    form.appendChild(el('p', 'itree-form__notice', opts.notice));
  }

  const searchField = el('div', 'itree-form__field');
  searchField.appendChild(el('span', 'itree-form__label', t('searchPerson')));
  const searchMount = el('div');
  searchField.appendChild(searchMount);
  form.appendChild(searchField);
  const search = mountPersonSearch(searchMount, {
    searchUrl: opts.searchUrl,
    onPick: (person) => {
      if (opts.onPick) {
        opts.onPick(person);
      }
    },
  });

  let familySelect = null;
  if (opts.families && opts.families.length > 1) {
    const field = selectField(
      t('family'),
      opts.families.map((family) => [family.famId, familyLabel(family)]),
      opts.families[0].famId,
    );
    familySelect = field.select;
    form.appendChild(field.wrap);
  }

  let chosenField = null;
  let chosenSelect = null;
  if (opts.chosenFamilySelect) {
    const field = selectField(t('family'), [], null);
    chosenField = field.wrap;
    chosenSelect = field.select;
    chosenField.hidden = true;
    form.appendChild(chosenField);
  }

  let marrDate = null;
  let marrPlace = null;
  if (opts.withMarriage) {
    marrDate = dateField(t('date'), { placeholder: t('datePlaceholder') });
    marrPlace = textField(t('place'));
    const marrSet = el('fieldset', 'itree-form__group');
    marrSet.appendChild(el('legend', 'itree-form__legend', t('marriage')));
    marrSet.appendChild(eventFields(marrDate, marrPlace));
    form.appendChild(marrSet);
  }

  const { errorEl, cancelBtn, saveBtn } = formChrome(form);

  const getValues = () => {
    const picked = search.getPicked();
    return {
      xref: picked ? picked.xref : null,
      famId: familySelect ? familySelect.value : null,
      chosenFamId: chosenSelect && chosenSelect.options.length > 0 ? chosenSelect.value : null,
      marrDate: marrDate ? normalizeGedcomDate(marrDate.input.value) : '',
      marrPlace: marrPlace ? marrPlace.input.value : '',
    };
  };

  return {
    el: form,
    getValues,
    isDirty: () => search.getPicked() !== null
      || (marrDate !== null && marrDate.input.value.trim() !== '')
      || (marrPlace !== null && marrPlace.input.value.trim() !== ''),
    datesValid: () => marrDate === null || marrDate.isValid(),
    // Fill (or clear) the chosen person's family selector; only shown as a
    // control when there is an actual choice to make.
    setChosenFamilies(families) {
      if (!chosenSelect) {
        return;
      }
      chosenSelect.textContent = '';
      families.forEach((family) => {
        const opt = el('option', null, familyLabel(family));
        opt.value = family.famId;
        chosenSelect.appendChild(opt);
      });
      chosenField.hidden = families.length < 2;
    },
    showError(message) {
      errorEl.textContent = message;
      errorEl.hidden = false;
    },
    clearError() {
      errorEl.hidden = true;
    },
    setBusy(busy) {
      saveBtn.disabled = busy;
      cancelBtn.disabled = busy;
      if (marrDate) {
        marrDate.button.disabled = busy;
      }
    },
  };
}
