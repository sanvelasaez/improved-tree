/**
 * Pure GEDCOM-line logic for editing one existing fact: what is editable in
 * the fact's lines ({levels, tags, values}, as served by the enriched detail
 * endpoint) and how to rebuild the FULL parallel arrays that the core's
 * update-fact handler expects. Every original line is re-sent — including the
 * SOUR/NOTE substructures we never display — so an edit cannot drop them; the
 * core itself prunes lines left empty with no valued descendant.
 */

import { normalizeGedcomDate } from './DateField';

const NAME_RE = /^(.*?)\s*\/([^/]*)\/\s*(.*)$/;

export function parseNameValue(value) {
  const match = NAME_RE.exec(value || '');
  if (!match) {
    return { given: (value || '').trim(), surname: '', suffix: '' };
  }
  return { given: match[1].trim(), surname: match[2].trim(), suffix: match[3].trim() };
}

export function composeNameValue(given, surname, suffix) {
  return `${given} /${surname}/ ${suffix || ''}`.replace(/\s+/g, ' ').trim();
}

// Index of the first direct sub-line (parent level + 1) with this tag, or -1.
// Deeper occurrences (e.g. a DATE inside SOUR/DATA) are never touched.
function findSub(lines, tag) {
  const subLevel = Number(lines.levels[0]) + 1;
  for (let i = 1; i < lines.tags.length; i += 1) {
    if (Number(lines.levels[i]) === subLevel && lines.tags[i] === tag) {
      return i;
    }
  }
  return -1;
}

/**
 * Describe the editable parts of one fact.
 * kind 'name'  → { given, surname, suffix, givnIndex, surnIndex }
 * kind 'sex'   → { value }
 * kind 'event' → { value, valueEditable, dateIndex, dateValue, placIndex, placValue }
 * (events proper have no value of their own — '' or 'Y' — while attributes
 * such as OCCU do, hence valueEditable).
 */
export function factFieldSpec(lines) {
  const tag = lines.tags[0];
  const value = lines.values[0] || '';
  if (tag === 'NAME') {
    return {
      kind: 'name',
      ...parseNameValue(value),
      givnIndex: findSub(lines, 'GIVN'),
      surnIndex: findSub(lines, 'SURN'),
    };
  }
  if (tag === 'SEX') {
    return { kind: 'sex', value: value === 'M' || value === 'F' ? value : 'U' };
  }
  const dateIndex = findSub(lines, 'DATE');
  const placIndex = findSub(lines, 'PLAC');
  return {
    kind: 'event',
    value,
    valueEditable: value !== '' && value !== 'Y',
    dateIndex,
    dateValue: dateIndex === -1 ? '' : lines.values[dateIndex] || '',
    placIndex,
    placValue: placIndex === -1 ? '' : lines.values[placIndex] || '',
  };
}

// Full parallel arrays with edits {originalIndex: newValue} applied and
// `inserts` = [{tag, value}] added as direct sub-lines right after the fact's
// first line. keep_chan is NOT sent, so the record's CHAN updates as it does
// when editing through the core's own forms.
function buildFactFields(lines, edits, inserts) {
  const levels = [];
  const tags = [];
  const values = [];
  const subLevel = String(Number(lines.levels[0]) + 1);

  lines.tags.forEach((tag, i) => {
    levels.push(String(lines.levels[i]));
    tags.push(tag);
    values.push(Object.prototype.hasOwnProperty.call(edits, i) ? edits[i] : lines.values[i]);
    if (i === 0) {
      inserts.forEach((line) => {
        levels.push(subLevel);
        tags.push(line.tag);
        values.push(line.value);
      });
    }
  });

  return {
    'levels[]': levels, 'tags[]': tags, 'values[]': values,
  };
}

/** Fields for a brand-new level-1 fact (posted to update-fact/{xref}/new). */
export function newFactFields(tag, value, subs) {
  const levels = ['1'];
  const tags = [tag];
  const values = [value];
  (subs || []).forEach((line) => {
    levels.push('2');
    tags.push(line.tag);
    values.push(line.value);
  });
  return {
    'levels[]': levels, 'tags[]': tags, 'values[]': values,
  };
}

/** Update-fact fields for a NAME edit, or null when nothing changed. */
export function nameEditFields(lines, spec, given, surname) {
  const givenVal = given.trim();
  const surnameVal = surname.trim();
  if (givenVal === spec.given && surnameVal === spec.surname) {
    return null;
  }
  const edits = { 0: composeNameValue(givenVal, surnameVal, spec.suffix) };
  const inserts = [];
  if (spec.givnIndex !== -1) {
    edits[spec.givnIndex] = givenVal;
  } else if (givenVal !== '') {
    inserts.push({ tag: 'GIVN', value: givenVal });
  }
  if (spec.surnIndex !== -1) {
    edits[spec.surnIndex] = surnameVal;
  } else if (surnameVal !== '') {
    inserts.push({ tag: 'SURN', value: surnameVal });
  }
  return buildFactFields(lines, edits, inserts);
}

/** Update-fact fields for a SEX edit, or null when nothing changed. */
export function sexEditFields(lines, spec, sex) {
  if (sex === spec.value) {
    return null;
  }
  return buildFactFields(lines, { 0: sex }, []);
}

/**
 * Update-fact fields for an event/attribute edit ({value, date, place} from
 * the inputs; value is ignored unless the spec says it is editable), or null
 * when nothing changed. Emptying an existing DATE/PLAC deletes that line
 * (the core drops it); a new value on a missing line inserts it.
 */
export function eventEditFields(lines, spec, values) {
  const edits = {};
  const inserts = [];

  if (spec.valueEditable && (values.value || '').trim() !== spec.value) {
    edits[0] = (values.value || '').trim();
  }
  // Compare (and send) the canonical GEDCOM form: '05/05/1955', '5 MAY 1955'
  // and '05 MAY 1955' are the same date and must not produce an edit.
  const dateVal = normalizeGedcomDate(values.date || '');
  if (spec.dateIndex !== -1) {
    if (dateVal !== normalizeGedcomDate(spec.dateValue)) {
      edits[spec.dateIndex] = dateVal;
    }
  } else if (dateVal !== '') {
    inserts.push({ tag: 'DATE', value: dateVal });
  }
  const placeVal = (values.place || '').trim();
  if (spec.placIndex !== -1) {
    if (placeVal !== spec.placValue) {
      edits[spec.placIndex] = placeVal;
    }
  } else if (placeVal !== '') {
    inserts.push({ tag: 'PLAC', value: placeVal });
  }

  if (Object.keys(edits).length === 0 && inserts.length === 0) {
    return null;
  }
  return buildFactFields(lines, edits, inserts);
}
