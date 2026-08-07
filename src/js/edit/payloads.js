/**
 * Builders for the parallel GEDCOM line arrays the core's *Action handlers
 * expect (GedcomEditService::editLinesToGedcom): ilevels[]/itags[]/ivalues[]
 * for a new INDI, flevels[]/ftags[]/fvalues[] for the new FAM's facts.
 *
 * Parent lines go before their children. Lines with no value of their own and
 * no valued descendant are omitted client-side (max_input_vars is 1000) —
 * except the single MARR line in buildFam: the two add-spouse endpoints
 * require the f* keys to exist, and the core drops empty lines itself.
 */

function makeLines() {
  const levels = [];
  const tags = [];
  const values = [];
  return {
    add(level, tag, value) {
      levels.push(String(level));
      tags.push(tag);
      values.push(value);
    },
    fields(prefix) {
      return {
        [`${prefix}levels[]`]: levels,
        [`${prefix}tags[]`]: tags,
        [`${prefix}values[]`]: values,
      };
    },
  };
}

function addEvent(lines, tag, date, place) {
  const dateVal = (date || '').trim();
  const placeVal = (place || '').trim();
  if (dateVal === '' && placeVal === '') {
    return;
  }
  lines.add(1, tag, '');
  if (dateVal !== '') {
    lines.add(2, 'DATE', dateVal);
  }
  if (placeVal !== '') {
    lines.add(2, 'PLAC', placeVal);
  }
}

/**
 * values = { given, surname, sex, birthDate, birthPlace, deathDate, deathPlace }
 * Returns the i* fields for a new individual. NAME is always sent
 * ("Given /Surname/" plus GIVN/SURN subtags, the shape webtrees' own form posts).
 */
export function buildIndi(values) {
  const given = (values.given || '').trim();
  const surname = (values.surname || '').trim();
  const sex = values.sex === 'M' || values.sex === 'F' ? values.sex : '';

  const lines = makeLines();
  lines.add(1, 'NAME', `${given} /${surname}/`.trim());
  if (given !== '') {
    lines.add(2, 'GIVN', given);
  }
  if (surname !== '') {
    lines.add(2, 'SURN', surname);
  }
  if (sex !== '') {
    lines.add(1, 'SEX', sex);
  }
  addEvent(lines, 'BIRT', values.birthDate, values.birthPlace);
  addEvent(lines, 'DEAT', values.deathDate, values.deathPlace);
  return lines.fields('i');
}

/**
 * values = { marrDate, marrPlace }
 * Returns the f* fields for the new/updated family. The MARR line is always
 * present so the keys exist; empty, the core omits it.
 */
export function buildFam(values) {
  const lines = makeLines();
  lines.add(1, 'MARR', '');
  const date = (values.marrDate || '').trim();
  const place = (values.marrPlace || '').trim();
  if (date !== '') {
    lines.add(2, 'DATE', date);
  }
  if (place !== '') {
    lines.add(2, 'PLAC', place);
  }
  return lines.fields('f');
}
