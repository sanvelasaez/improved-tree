import t from '../i18n';

/**
 * Date input with live GEDCOM validation and a mini calendar popover. Same
 * visual structure as forms.js' textField ({ wrap, input }) plus isValid()
 * and the calendar toggle button (exposed so setBusy can disable it).
 * The field always DISPLAYS the everyday dd/MM/yyyy form when the value has
 * one (simple dates); GEDCOM stays internal (payloads) and is only shown for
 * values with no slash equivalent (ABT/BEF prefixes, BET/FROM ranges).
 */

const GEDCOM_MONTHS = ['JAN', 'FEB', 'MAR', 'APR', 'MAY', 'JUN', 'JUL', 'AUG', 'SEP', 'OCT', 'NOV', 'DEC'];

// Month names and weekday initials come from the page locale via Intl, so
// they never need translating by hand. Intl lowercases Spanish months
// ('enero'); the calendar shows them capitalised.
function localeFormatter(options) {
  const lang = document.documentElement.getAttribute('lang') || 'en';
  try {
    return new Intl.DateTimeFormat(lang, options);
  } catch (err) {
    return new Intl.DateTimeFormat('en', options);
  }
}

let monthNamesCache = null;
function monthNames() {
  if (monthNamesCache === null) {
    const fmt = localeFormatter({ month: 'long' });
    monthNamesCache = Array.from({ length: 12 }, (_, m) => {
      const name = fmt.format(new Date(2000, m, 1));
      return name.charAt(0).toUpperCase() + name.slice(1);
    });
  }
  return monthNamesCache;
}

let weekdayCache = null;
function weekdayInitials() {
  if (weekdayCache === null) {
    const fmt = localeFormatter({ weekday: 'narrow' });
    // 3 Jan 2000 was a Monday (the grid is Monday-first).
    weekdayCache = Array.from({ length: 7 }, (_, i) => fmt.format(new Date(2000, 0, 3 + i)));
  }
  return weekdayCache;
}

const CAL_SVG = '<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor"'
  + ' stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">'
  + '<rect x="3" y="4" width="18" height="17" rx="2"></rect>'
  + '<path d="M16 2v4M8 2v4M3 10h18"></path></svg>';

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

// SIMPLE := YYYY | MMM YYYY | DD MMM YYYY (input already normalised).
function isSimple(str) {
  const parts = str.split(' ');
  if (parts.length === 1) {
    return /^\d{1,4}$/.test(parts[0]);
  }
  if (parts.length === 2) {
    return GEDCOM_MONTHS.indexOf(parts[0]) !== -1 && /^\d{1,4}$/.test(parts[1]);
  }
  if (parts.length === 3) {
    const day = Number(parts[0]);
    return /^\d{1,2}$/.test(parts[0]) && day >= 1 && day <= 31
      && GEDCOM_MONTHS.indexOf(parts[1]) !== -1 && /^\d{1,4}$/.test(parts[2]);
  }
  return false;
}

/**
 * Rewrite every slash token in the string to GEDCOM: d/m/y → 'D MMM YYYY'
 * and m/y → 'MMM YYYY'. Day-first (European): '8/2026' is AUG 2026.
 * Returns null when any token names an impossible date (month 13,
 * 31/02/2020...) so the whole string is rejected, never passed as text.
 */
function convertSlashTokens(str) {
  let bad = false;
  const out = str.replace(/(\d+)\/(\d+)(?:\/(\d+))?/g, (tok, a, b, c) => {
    const dayStr = c === undefined ? null : a;
    const monthStr = c === undefined ? a : b;
    const yearStr = c === undefined ? b : c;
    const month = Number(monthStr);
    // Two-part m/y with a 1-2 digit year ('12/01') is indistinguishable from
    // d/m typed without the year: reject it so the hint shows instead of
    // silently saving 'DEC 0001'. '8/2026' (year >= 3 digits) still works.
    if (monthStr.length > 2 || yearStr.length > 4
      || (c === undefined && yearStr.length < 3)
      || month < 1 || month > 12 || Number(yearStr) < 1) {
      bad = true;
      return tok;
    }
    if (dayStr === null) {
      return `${GEDCOM_MONTHS[month - 1]} ${yearStr}`;
    }
    const day = Number(dayStr);
    // Date rolls impossible days over (31 Feb → 2 Mar): reject unless the
    // round-trip preserves all three parts (setFullYear avoids the 0-99
    // → 19xx constructor mapping).
    const probe = new Date(2000, month - 1, day);
    probe.setFullYear(Number(yearStr));
    if (dayStr.length > 2 || probe.getFullYear() !== Number(yearStr)
      || probe.getMonth() !== month - 1 || probe.getDate() !== day) {
      bad = true;
      return tok;
    }
    return `${day} ${GEDCOM_MONTHS[month - 1]} ${yearStr}`;
  });
  return bad ? null : out;
}

// Calificadores en lenguaje natural (es/en) → GEDCOM. La abuela escribe
// «hacia 1900» o «antes de la guerra»… bueno, «antes de 1936» — y funciona;
// antes solo se aceptaban los literales ingleses ABT/BEF/AFT.
const NATURAL_PREFIXES = [
  [/^(?:hacia|aprox\.?|aproximadamente|sobre|about|around|circa|c\.)\s+/i, 'ABT '],
  [/^(?:antes de|antes del|antes|before)\s+/i, 'BEF '],
  [/^(?:despu[eé]s de|despu[eé]s del|despu[eé]s|after)\s+/i, 'AFT '],
];

function applyNaturalPrefixes(str) {
  const s = (str || '').trim();
  const between = s.match(/^(?:entre|between)\s+(.+?)\s+(?:y|and)\s+(.+)$/i);
  if (between) {
    return `BET ${between[1]} AND ${between[2]}`;
  }
  for (let i = 0; i < NATURAL_PREFIXES.length; i += 1) {
    const [re, gedcom] = NATURAL_PREFIXES[i];
    if (re.test(s)) {
      return s.replace(re, gedcom);
    }
  }
  // Qualifiers from the translation catalogue: whatever words the page
  // language's .po uses for about/before/after are accepted on input too.
  const localized = [[t('kwAbout'), 'ABT '], [t('kwBefore'), 'BEF '], [t('kwAfter'), 'AFT ']];
  const lower = s.toLowerCase();
  for (let i = 0; i < localized.length; i += 1) {
    const [word, gedcom] = localized[i];
    const prefix = `${word.toLowerCase()} `;
    if (word && lower.startsWith(prefix)) {
      return gedcom + s.slice(prefix.length);
    }
  }
  return s;
}

/**
 * Canonical GEDCOM form: natural-language qualifiers mapped, slash tokens
 * converted, trimmed, single spaces, uppercase. The core's Date parser only
 * recognises uppercase qualifiers/months ('abt 1850' would lose its
 * qualifier), so payload builders must send this form. An invalid slash token
 * is left as-is on purpose: no GEDCOM production accepts '/', so validation
 * rejects it.
 */
export function normalizeGedcomDate(str) {
  const natural = applyNaturalPrefixes(str || '');
  const converted = convertSlashTokens(natural);
  return (converted === null ? natural : converted)
    .trim().replace(/\s+/g, ' ').toUpperCase()
    // Canonical day: '05 MAY 1955' and '5 MAY 1955' are the same date, so a
    // zero-padded day must not read as a change (no-op edit detection).
    .replace(/\b0(\d (?:JAN|FEB|MAR|APR|MAY|JUN|JUL|AUG|SEP|OCT|NOV|DEC)\b)/g, '$1');
}

/**
 * Validate the GEDCOM date grammar subset the module accepts: '' is valid;
 * otherwise SIMPLE with an optional ABT|CAL|EST|BEF|AFT prefix, or the
 * compounds BET..AND.., FROM..[TO..], TO.. — case-insensitive, extra
 * whitespace tolerated.
 */
export function gedcomDateValid(str) {
  const norm = normalizeGedcomDate(str);
  if (norm === '') {
    return true;
  }
  const bet = norm.match(/^BET (.+) AND (.+)$/);
  if (bet) {
    return isSimple(bet[1]) && isSimple(bet[2]);
  }
  const from = norm.match(/^FROM (.+?)(?: TO (.+))?$/);
  if (from) {
    return isSimple(from[1]) && (from[2] === undefined || isSimple(from[2]));
  }
  const to = norm.match(/^TO (.+)$/);
  if (to) {
    return isSimple(to[1]);
  }
  return isSimple(norm.replace(/^(?:ABT|CAL|EST|BEF|AFT) /, ''));
}

const pad2 = (str) => String(str).padStart(2, '0');

/**
 * Everyday display form of a SIMPLE GEDCOM date: 'D MMM YYYY' → 'dd/MM/yyyy',
 * 'MMM YYYY' → 'MM/yyyy', 'YYYY' → as-is. Returns null for everything else
 * (empty, ABT/BEF... prefixes, BET/FROM ranges, invalid) — those have no
 * everyday equivalent and are displayed in normalised GEDCOM instead.
 */
export function gedcomToSlash(str) {
  const norm = normalizeGedcomDate(str);
  if (!isSimple(norm)) {
    return null;
  }
  const parts = norm.split(' ');
  let out;
  if (parts.length === 1) {
    [out] = parts;
  } else if (parts.length === 2) {
    out = `${pad2(GEDCOM_MONTHS.indexOf(parts[0]) + 1)}/${parts[1]}`;
  } else {
    out = `${pad2(parts[0])}/${pad2(GEDCOM_MONTHS.indexOf(parts[1]) + 1)}/${parts[2]}`;
  }
  // isSimple does not check day-per-month ('31 FEB 1900') and m/y needs a
  // 3+ digit year: never return a slash form the validator would reject.
  return gedcomDateValid(out) ? out : null;
}

// Forma amable de un GEDCOM con calificador simple: 'ABT 1900' → «hacia 1900»
// (o "about 1900"). Devuelve null cuando no hay equivalente amable.
export function gedcomToFriendly(str) {
  const norm = normalizeGedcomDate(str);
  const m = norm.match(/^(ABT|BEF|AFT) (.+)$/);
  if (!m || !isSimple(m[2])) {
    return null;
  }
  const words = { ABT: t('kwAbout'), BEF: t('kwBefore'), AFT: t('kwAfter') };
  const rest = gedcomToSlash(m[2]);
  return `${words[m[1]]} ${rest === null ? m[2] : rest}`;
}

// {year, month} of a (possibly prefixed) simple date, or null — only used to
// pick the calendar's opening view, so it is deliberately lenient.
function parseSimple(value) {
  const norm = normalizeGedcomDate(value).replace(/^(?:ABT|CAL|EST|BEF|AFT) /, '');
  const match = norm.match(/^(?:(\d{1,2}) )?(?:([A-Z]{3}) )?(\d{1,4})$/);
  if (!match || Number(match[3]) < 1) {
    return null;
  }
  if (match[2] && GEDCOM_MONTHS.indexOf(match[2]) === -1) {
    return null;
  }
  return {
    year: Number(match[3]),
    month: match[2] ? GEDCOM_MONTHS.indexOf(match[2]) : 0,
  };
}

// new Date(y, ...) maps years 0-99 to 19xx: set the full year explicitly.
function firstWeekday(year, month) {
  const date = new Date(2000, month, 1);
  date.setFullYear(year);
  return (date.getDay() + 6) % 7; // Monday-first
}

function daysInMonth(year, month) {
  if (month === 1) {
    const leap = (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0;
    return leap ? 29 : 28;
  }
  return [31, 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31][month];
}

let fieldSeq = 0;

/**
 * dateField(labelText, { placeholder, value }) →
 * { wrap, input, button, isValid() }.
 */
export function dateField(labelText, opts = {}) {
  fieldSeq += 1;
  const wrap = el('div', 'itree-form__field');
  const label = el('label', 'itree-form__label', labelText);
  label.setAttribute('for', `itree-df-${fieldSeq}`);
  wrap.appendChild(label);

  const row = el('div', 'itree-form__date');
  const input = el('input', 'itree-form__input');
  input.type = 'text';
  input.id = `itree-df-${fieldSeq}`;
  input.autocomplete = 'off';
  input.spellcheck = false;
  if (opts.placeholder) {
    input.placeholder = opts.placeholder;
  }
  if (opts.value) {
    const slash = gedcomToSlash(opts.value);
    const friendly = slash === null ? gedcomToFriendly(opts.value) : null;
    if (slash !== null) {
      input.value = slash;
    } else {
      input.value = friendly === null ? opts.value : friendly;
    }
  }
  row.appendChild(input);

  const button = el('button', 'itree-form__date-btn');
  button.type = 'button';
  button.title = t('openCalendar');
  button.setAttribute('aria-label', t('openCalendar'));
  button.innerHTML = CAL_SVG;
  row.appendChild(button);

  const pop = el('div', 'itree-dpick');
  row.appendChild(pop);
  wrap.appendChild(row);

  const hint = el('p', 'itree-form__hint-error', t('badDate'));
  hint.hidden = true;
  wrap.appendChild(hint);

  input.addEventListener('input', () => {
    const ok = gedcomDateValid(input.value);
    input.classList.toggle('is-invalid', !ok);
    hint.hidden = ok;
  });

  // Rewrite a valid value to its display form: everyday dd/MM/yyyy when it
  // has one, normalised GEDCOM (prefixes/ranges) otherwise. Invalid input is
  // left untouched so the user can fix what they typed.
  input.addEventListener('blur', () => {
    if (!gedcomDateValid(input.value)) {
      return;
    }
    const slash = gedcomToSlash(input.value);
    let shown = slash;
    if (shown === null) {
      // Calificadores en forma amable («hacia 1900»), GEDCOM solo como
      // último recurso (rangos BET/FROM).
      shown = gedcomToFriendly(input.value);
    }
    if (shown === null) {
      shown = normalizeGedcomDate(input.value);
    }
    if (shown !== input.value) {
      input.value = shown;
      input.dispatchEvent(new Event('input', { bubbles: true }));
    }
  });

  let view = null; // { year, month } currently painted
  let jumpOpen = false; // month/year wheel panel shown instead of the grid
  let outsideHandler = null;

  const close = () => {
    if (!pop.classList.contains('is-open')) {
      return;
    }
    pop.classList.remove('is-open');
    pop.textContent = '';
    jumpOpen = false;
    document.removeEventListener('pointerdown', outsideHandler, true);
    outsideHandler = null;
  };

  const pick = (day) => {
    input.value = `${pad2(day)}/${pad2(view.month + 1)}/${view.year}`;
    input.dispatchEvent(new Event('input', { bubbles: true }));
    close();
  };

  const paint = () => {
    // Rebuilding the popover drops keyboard focus to <body>: remember which
    // control was focused and refocus its recreated equivalent (falling back
    // to the title when it no longer exists, e.g. 'done' closing the panel).
    const active = document.activeElement;
    const focusKey = active && pop.contains(active) ? active.dataset.fkey : null;
    const restoreFocus = () => {
      if (!focusKey) {
        return;
      }
      const next = pop.querySelector(`[data-fkey="${focusKey}"]`)
        || pop.querySelector('[data-fkey="title"]');
      if (next) {
        next.focus();
      }
    };
    pop.textContent = '';

    const head = el('div', 'itree-dpick__head');
    const step = (months) => {
      // Clamp at year 1 (12 = months since year 0 for JAN year 1).
      const total = Math.max(view.year * 12 + view.month + months, 12);
      view = { year: Math.floor(total / 12), month: total % 12 };
      paint();
    };
    const nav = (text, months, labelKey) => {
      const btn = el('button', 'itree-dpick__nav', text);
      btn.type = 'button';
      btn.dataset.fkey = labelKey;
      btn.title = t(labelKey);
      btn.setAttribute('aria-label', t(labelKey));
      btn.addEventListener('click', () => step(months));
      return btn;
    };
    head.appendChild(nav('«', -12, 'prevYear'));
    head.appendChild(nav('‹', -1, 'prevMonth'));
    const names = monthNames();
    // Accessible name must include the visible month/year (WCAG 2.5.3):
    // a plain 'pick month and year' label would hide where the calendar is.
    const titleAria = () => `${names[view.month]} ${view.year} — ${t('pickMonthYear')}`;
    const monthTitle = el('button', 'itree-dpick__title', `${names[view.month]} ${view.year}`);
    monthTitle.type = 'button';
    monthTitle.dataset.fkey = 'title';
    monthTitle.setAttribute('aria-live', 'polite');
    monthTitle.setAttribute('aria-expanded', jumpOpen ? 'true' : 'false');
    monthTitle.setAttribute('aria-label', titleAria());
    monthTitle.title = t('pickMonthYear');
    monthTitle.addEventListener('click', () => {
      jumpOpen = !jumpOpen;
      paint();
    });
    head.appendChild(monthTitle);
    head.appendChild(nav('›', 1, 'nextMonth'));
    head.appendChild(nav('»', 12, 'nextYear'));
    pop.appendChild(head);

    if (jumpOpen) {
      const syncTitle = () => {
        monthTitle.textContent = `${names[view.month]} ${view.year}`;
        monthTitle.setAttribute('aria-label', titleAria());
      };
      const jump = el('div', 'itree-dpick__jump');

      // value → element; wheel/arrow steps mutate `view` immediately so the
      // grid reappears already on the chosen month/year when the panel closes.
      const wheel = (labelKey, valueNode, stepFn, upKey, downKey) => {
        const box = el('div', 'itree-dpick__wheel');
        box.appendChild(el('span', 'itree-dpick__wheel-label', t(labelKey)));
        const arrow = (text, delta, key) => {
          const btn = el('button', 'itree-dpick__wheel-btn', text);
          btn.type = 'button';
          btn.title = t(key);
          btn.setAttribute('aria-label', t(key));
          btn.addEventListener('click', () => stepFn(delta));
          return btn;
        };
        box.appendChild(arrow('▲', 1, upKey));
        box.appendChild(valueNode);
        box.appendChild(arrow('▼', -1, downKey));
        // Scroll up increases, down decreases; keep the popup body still.
        box.addEventListener('wheel', (e) => {
          e.preventDefault();
          stepFn(e.deltaY < 0 ? 1 : -1);
        }, { passive: false });
        box.addEventListener('keydown', (e) => {
          if (e.key === 'ArrowUp' || e.key === 'ArrowDown') {
            e.preventDefault();
            stepFn(e.key === 'ArrowUp' ? 1 : -1);
          }
        });
        return box;
      };

      const monthValue = el('div', 'itree-dpick__wheel-value', names[view.month]);
      const stepMonth = (delta) => {
        view.month = (view.month + delta + 12) % 12; // wraps DEC↔JAN
        monthValue.textContent = names[view.month];
        syncTitle();
      };

      const yearInput = el('input', 'itree-dpick__wheel-value');
      yearInput.type = 'text';
      yearInput.inputMode = 'numeric';
      yearInput.autocomplete = 'off';
      yearInput.value = String(view.year);
      yearInput.setAttribute('aria-label', t('year'));
      // Typing a year jumps straight to it; non-numeric or out-of-range text
      // restores the calendar's current year.
      const commitYear = () => {
        const num = Number(yearInput.value.trim());
        if (Number.isInteger(num) && num >= 1 && num <= 9999) {
          view.year = num;
          syncTitle();
        }
        yearInput.value = String(view.year);
      };
      yearInput.addEventListener('change', commitYear);
      // Enter must confirm the year, not implicitly submit the host form
      // (relativeForm/linkForm would create/save with the current values).
      yearInput.addEventListener('keydown', (e) => {
        if (e.key === 'Enter') {
          e.preventDefault();
          commitYear();
        }
      });
      const stepYear = (delta) => {
        commitYear();
        view.year = Math.min(Math.max(view.year + delta, 1), 9999);
        yearInput.value = String(view.year);
        syncTitle();
      };

      jump.appendChild(wheel('month', monthValue, stepMonth, 'nextMonth', 'prevMonth'));
      jump.appendChild(wheel('year', yearInput, stepYear, 'nextYear', 'prevYear'));

      const doneBtn = el('button', 'itree-dpick__done', `✓ ${t('done')}`);
      doneBtn.type = 'button';
      doneBtn.dataset.fkey = 'done';
      doneBtn.addEventListener('click', () => {
        jumpOpen = false;
        paint();
      });
      jump.appendChild(doneBtn);
      pop.appendChild(jump);
      restoreFocus();
      return;
    }

    const grid = el('div', 'itree-dpick__grid');
    const dows = weekdayInitials();
    dows.forEach((dow) => grid.appendChild(el('span', 'itree-dpick__dow', dow)));
    const offset = firstWeekday(view.year, view.month);
    for (let i = 0; i < offset; i += 1) {
      grid.appendChild(el('span'));
    }
    const now = new Date();
    const thisMonth = now.getFullYear() === view.year && now.getMonth() === view.month;
    const total = daysInMonth(view.year, view.month);
    for (let day = 1; day <= total; day += 1) {
      const cls = thisMonth && now.getDate() === day
        ? 'itree-dpick__day is-today'
        : 'itree-dpick__day';
      const btn = el('button', cls, String(day));
      btn.type = 'button';
      const picked = day;
      btn.addEventListener('click', () => pick(picked));
      grid.appendChild(btn);
    }
    pop.appendChild(grid);
    restoreFocus();
  };

  const open = () => {
    const parsed = parseSimple(input.value);
    const now = new Date();
    // Campo vacío: abrir en una década plausible para el tipo de hecho
    // (opts.emptyStartYear, p. ej. nacimiento → hace ~80 años) en vez del
    // mes actual — retroceder 130 años a golpe de flecha era un castigo.
    const fallbackYear = opts.emptyStartYear || now.getFullYear();
    view = parsed || {
      year: fallbackYear,
      month: opts.emptyStartYear ? 0 : now.getMonth(),
    };
    jumpOpen = false; // reopening always starts on the day grid
    paint();
    pop.classList.remove('itree-dpick--left');
    pop.classList.add('is-open');
    // Right-anchored by default; inside a scroll container (e.g. the side
    // panel's body) overflow past its LEFT edge is unreachable, so flip the
    // anchor when the popover would be clipped there.
    let clipLeft = 0;
    let node = row.parentElement;
    while (node && node !== document.body) {
      const style = window.getComputedStyle(node);
      if (style.overflowX !== 'visible' || style.overflowY !== 'visible') {
        clipLeft = node.getBoundingClientRect().left;
        break;
      }
      node = node.parentElement;
    }
    if (pop.getBoundingClientRect().left < Math.max(clipLeft, 0)) {
      pop.classList.add('itree-dpick--left');
    }
    // Opened on the last field of a scrolling popup body it may land
    // (partially) below the fold: bring it into view.
    if (typeof pop.scrollIntoView === 'function') {
      pop.scrollIntoView({ block: 'nearest' });
    }
    // Capture-phase so a click landing on inert areas still closes it.
    outsideHandler = (e) => {
      if (!wrap.contains(e.target)) {
        close();
      }
    };
    document.addEventListener('pointerdown', outsideHandler, true);
  };

  button.addEventListener('click', () => {
    if (pop.classList.contains('is-open')) {
      close();
    } else {
      open();
    }
  });
  // FormPopup's Escape handling (and any other owner) closes just the
  // calendar through this event instead of closing the whole popup.
  pop.addEventListener('itree-dpick-close', close);

  return {
    wrap,
    input,
    button,
    isValid: () => gedcomDateValid(input.value),
  };
}

export default dateField;
