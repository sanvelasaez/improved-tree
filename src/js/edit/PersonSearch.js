import t from '../i18n';

/**
 * Incremental person picker over the core's tom-select-individual endpoint
 * (GET ?query=&page=N → { data: [{text, value}], nextUrl }). The server's
 * `text` field is an HTML snippet — it is NEVER inserted into the page; only
 * its textContent, extracted inside a detached <template>, is rendered.
 * nextUrl carries tree/at/page but NOT the query, so it is re-appended.
 *
 * mountPersonSearch(container, { searchUrl, onPick }) →
 *   { getPicked, clear, focus }; onPick(person|null) fires on pick and clear.
 */

const DEBOUNCE_MS = 300;
const MIN_QUERY = 2;

function textOnly(html) {
  const tpl = document.createElement('template');
  tpl.innerHTML = html;
  return (tpl.content.textContent || '').replace(/\s+/g, ' ').trim();
}

function make(tag, className, text) {
  const node = document.createElement(tag);
  if (className) {
    node.className = className;
  }
  if (text !== undefined) {
    node.textContent = text;
  }
  return node;
}

export default function mountPersonSearch(container, { searchUrl, onPick }) {
  const wrap = make('div', 'itree-psearch');

  const input = make('input', 'itree-form__input');
  input.type = 'text';
  input.placeholder = t('searchPlaceholder');
  input.autocomplete = 'off';
  input.spellcheck = false;
  wrap.appendChild(input);

  const list = make('ul', 'itree-psearch__list');
  list.hidden = true;
  wrap.appendChild(list);

  const status = make('p', 'itree-psearch__status');
  status.hidden = true;
  wrap.appendChild(status);

  // Once picked, the input collapses into a "chosen person" chip.
  const picked = make('div', 'itree-psearch__picked');
  picked.hidden = true;
  const pickedName = make('span', 'itree-psearch__picked-name');
  picked.appendChild(pickedName);
  const changeBtn = make('button', 'itree-psearch__change', t('searchChange'));
  changeBtn.type = 'button';
  picked.appendChild(changeBtn);
  wrap.appendChild(picked);

  container.appendChild(wrap);

  let items = []; // [{ xref, label }]
  let nextUrl = null;
  let active = -1;
  let current = null;
  let timer = null;
  let seq = 0; // discards responses of superseded requests

  const renderList = () => {
    list.replaceChildren();
    items.forEach((person, i) => {
      const li = make('li');
      const btn = make('button', i === active ? 'itree-psearch__item is-active' : 'itree-psearch__item');
      btn.type = 'button';
      btn.textContent = person.label;
      btn.setAttribute('data-psearch-index', String(i));
      li.appendChild(btn);
      list.appendChild(li);
    });
    if (nextUrl) {
      const li = make('li');
      const btn = make('button', 'itree-psearch__more', t('searchMore'));
      btn.type = 'button';
      btn.setAttribute('data-psearch-more', '');
      li.appendChild(btn);
      list.appendChild(li);
    }
    list.hidden = items.length === 0 && !nextUrl;
    const activeEl = list.querySelector('.is-active');
    if (activeEl) {
      activeEl.scrollIntoView({ block: 'nearest' });
    }
  };

  const showStatus = (text) => {
    status.textContent = text;
    status.hidden = false;
  };

  const applyResults = (json, append) => {
    const batch = (json.data || [])
      .map((row) => ({
        xref: String(row.value || '').replace(/@/g, ''),
        label: textOnly(String(row.text || '')),
      }))
      .filter((person) => person.xref !== '');
    items = append ? items.concat(batch) : batch;
    nextUrl = json.nextUrl || null;
    if (!append || active === -1) {
      active = items.length ? 0 : -1;
    }
    renderList();
    if (items.length === 0) {
      showStatus(t('searchNoResults'));
    } else {
      status.hidden = true;
    }
  };

  const request = (url) => fetch(url, {
    credentials: 'same-origin',
    headers: { 'X-Requested-With': 'XMLHttpRequest' },
  }).then((response) => {
    if (!response.ok) {
      throw new Error(`HTTP ${response.status}`);
    }
    return response.json();
  });

  const runSearch = (query) => {
    seq += 1;
    const mySeq = seq;
    const url = new URL(searchUrl, window.location.href);
    url.searchParams.set('query', query);
    request(url.toString())
      .then((json) => {
        if (mySeq === seq) {
          applyResults(json, false);
        }
      })
      .catch(() => {
        if (mySeq === seq) {
          showStatus(t('ctxError'));
        }
      });
  };

  const loadMore = () => {
    if (!nextUrl) {
      return;
    }
    seq += 1;
    const mySeq = seq;
    const url = new URL(nextUrl, window.location.href);
    url.searchParams.set('query', input.value.trim());
    request(url.toString())
      .then((json) => {
        if (mySeq === seq) {
          applyResults(json, true);
        }
      })
      .catch(() => {
        if (mySeq === seq) {
          showStatus(t('ctxError'));
        }
      });
  };

  const pick = (person) => {
    if (!person) {
      return;
    }
    current = person;
    pickedName.textContent = person.label;
    picked.hidden = false;
    input.hidden = true;
    list.hidden = true;
    status.hidden = true;
    if (onPick) {
      onPick(person);
    }
  };

  const clear = () => {
    current = null;
    picked.hidden = true;
    input.hidden = false;
    input.value = '';
    items = [];
    nextUrl = null;
    active = -1;
    renderList();
    status.hidden = true;
    if (onPick) {
      onPick(null);
    }
    input.focus();
  };

  changeBtn.addEventListener('click', clear);

  list.addEventListener('click', (e) => {
    const more = e.target.closest('[data-psearch-more]');
    if (more) {
      loadMore();
      return;
    }
    const itemBtn = e.target.closest('[data-psearch-index]');
    if (itemBtn) {
      pick(items[Number(itemBtn.getAttribute('data-psearch-index'))]);
    }
  });

  input.addEventListener('input', () => {
    window.clearTimeout(timer);
    const query = input.value.trim();
    seq += 1; // invalidate any in-flight response
    if (query.length < MIN_QUERY) {
      items = [];
      nextUrl = null;
      active = -1;
      renderList();
      status.hidden = true;
      return;
    }
    timer = window.setTimeout(() => runSearch(query), DEBOUNCE_MS);
  });

  input.addEventListener('keydown', (e) => {
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      if (!items.length) {
        return;
      }
      const delta = e.key === 'ArrowDown' ? 1 : -1;
      active = (active + delta + items.length) % items.length;
      renderList();
    } else if (e.key === 'Enter') {
      // Never submit the surrounding form from the search box.
      e.preventDefault();
      if (active >= 0 && items[active]) {
        pick(items[active]);
      }
    }
  });

  return {
    getPicked: () => current,
    clear,
    focus: () => input.focus(),
  };
}
