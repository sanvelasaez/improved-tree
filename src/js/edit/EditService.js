/**
 * Serialized transport for webtrees edit endpoints.
 *
 * Every mutation goes through submit(): POSTs run strictly one at a time
 * (PHP's session lock serializes them server-side anyway; queueing here keeps
 * latency predictable and ordering deterministic) and are never retried
 * automatically, so a flaky network cannot duplicate a person.
 *
 * The core answers edit POSTs with a 302 to a full HTML page, so success or
 * failure is inferred from the *followed* response: its final URL and a
 * DOMParser pass over the HTML (see classifyRedirect). DeleteRecord and
 * accept-changes answer 204 instead (expect: 'nocontent').
 */

const XREF_RE = /\/individual\/([A-Za-z0-9_.:-]+)\//;
const ACCEPT_RE = /\/accept\/([A-Za-z0-9_.:-]+)/i;
const ACCEPT_ENCODED_RE = /%2Faccept%2F([A-Za-z0-9_.:-]+)/i;

function toFormData(fields) {
  if (fields instanceof FormData) {
    return fields;
  }
  const body = new FormData();
  Object.entries(fields).forEach(([key, value]) => {
    if (Array.isArray(value)) {
      // Parallel GEDCOM arrays: callers use PHP-style keys ("ilevels[]", …).
      value.forEach((item) => body.append(key, String(item)));
    } else if (value instanceof Blob) {
      // File uploads (create-media-object) must not be stringified.
      body.append(key, value);
    } else if (value !== null && value !== undefined) {
      body.append(key, String(value));
    }
  });
  return body;
}

function postForm(url, fields) {
  const body = toFormData(fields);
  if (window.webtrees && typeof window.webtrees.httpPost === 'function') {
    return window.webtrees.httpPost(url, body);
  }
  // Fallback: read the CSRF meta at send time (webtrees rotates it on login).
  const meta = document.querySelector('meta[name=csrf]');
  const headers = { 'X-Requested-With': 'XMLHttpRequest' };
  if (meta) {
    headers['X-CSRF-TOKEN'] = meta.getAttribute('content') || '';
  }
  return fetch(url, {
    method: 'POST', headers, body, credentials: 'same-origin', redirect: 'follow',
  });
}

function absoluteUrl(url) {
  try {
    return new URL(url, window.location.href).href.split('#')[0];
  } catch (e) {
    return url;
  }
}

function extractNewXref(finalUrl) {
  let decoded = finalUrl;
  try {
    decoded = decodeURIComponent(finalUrl);
  } catch (e) {
    // Malformed escape sequence: match against the raw URL instead.
  }
  const match = XREF_RE.exec(decoded);
  return match ? match[1] : null;
}

async function classifyRedirect(response, requestUrl) {
  const finalUrl = absoluteUrl(response.url || '');

  // A CSRF failure redirects back to the URL we posted to (with a flash).
  if (response.redirected && finalUrl === absoluteUrl(requestUrl)) {
    return { status: 'csrf' };
  }
  if (!response.redirected && !response.ok) {
    return { status: 'error', message: `HTTP ${response.status}` };
  }

  const html = await response.text();
  const doc = new DOMParser().parseFromString(html, 'text/html');

  if (doc.querySelector('input[type=password]')) {
    return { status: 'auth-lost' };
  }
  const alert = doc.querySelector('.alert-danger');
  if (alert) {
    return { status: 'error', message: alert.textContent.trim() };
  }

  const newXref = extractNewXref(finalUrl);

  // Pending markers: the record page shows an accept widget (moderators) or
  // a link to the pending-changes list (editors without approval rights).
  const acceptEl = doc.querySelector('[data-wt-post-url*="/accept/"]');
  if (acceptEl) {
    const match = ACCEPT_RE.exec(acceptEl.getAttribute('data-wt-post-url') || '');
    return {
      status: 'pending', acceptXref: match ? match[1] : newXref, newXref,
    };
  }
  const encodedMatch = ACCEPT_ENCODED_RE.exec(html);
  if (encodedMatch) {
    return { status: 'pending', acceptXref: encodedMatch[1], newXref };
  }
  if (doc.querySelector('[data-wt-href*="pending_changes"]')) {
    return { status: 'pending', acceptXref: null, newXref };
  }

  return { status: 'accepted', newXref };
}

// JSON endpoints (create-media-object): 200 + JSON body = accepted, with the
// parsed object passed through so the caller can chain on its fields.
// Exception: the endpoint reports upload failures as HTTP 200 with an empty
// `value` and the reason inside an HTML alert (`json.html`) — the same signal
// the core modal checks (createRecordModalSubmit tests `t.value`).
async function classifyJson(response) {
  const type = response.headers.get('Content-Type') || '';
  if (response.ok && type.includes('json')) {
    const json = await response.json();
    if (json && json.value === '') {
      const doc = new DOMParser().parseFromString(json.html || '', 'text/html');
      const alert = doc.querySelector('.alert-danger, .alert') || doc.body;
      const message = (alert && alert.textContent ? alert.textContent : '').trim();
      return { status: 'error', message, json };
    }
    return { status: 'accepted', json };
  }
  if (!response.ok && type.includes('json')) {
    // e.g. {error_message} with a 406 from a failed upload.
    try {
      const json = await response.json();
      if (json && json.error_message) {
        return { status: 'error', message: json.error_message };
      }
    } catch (e) {
      // Fall through to the generic HTTP error.
    }
  }
  return { status: 'error', message: `HTTP ${response.status}` };
}

async function classifyNoContent(response, requestUrl) {
  if (response.status === 204) {
    return { status: 'accepted' };
  }
  if (response.redirected) {
    // 204 endpoints only redirect when the session/CSRF is gone.
    return classifyRedirect(response, requestUrl);
  }
  return { status: 'error', message: `HTTP ${response.status}` };
}

export default class EditService extends EventTarget {
  constructor() {
    super();
    this.queue = Promise.resolve();
    this.generation = 0;
    this.opSeq = 0;
  }

  // Call when the user switches tree/root so late results can be flagged.
  bumpGeneration() {
    this.generation += 1;
  }

  emit(type, detail) {
    this.dispatchEvent(new CustomEvent(type, { detail }));
  }

  /**
   * Queue one edit operation.
   * op = { label, url, fields: Object|FormData,
   *        expect: 'redirect'|'nocontent'|'json', affected: [xref] }
   * Resolves (never rejects) with
   * { status: 'accepted'|'pending'|'error'|'csrf'|'auth-lost',
   *   newXref?, acceptXref?, message?, json?, stale }.
   */
  submit(op) {
    this.opSeq += 1;
    const opId = `op-${this.opSeq}`;
    const { generation } = this;
    this.emit('op:queued', { opId, op });

    const run = async () => {
      this.emit('op:start', { opId, op });
      let result;
      try {
        // Tope de espera: un POST que nunca responde dejaba SU toast girando
        // Y bloqueaba en silencio todas las ediciones encoladas detrás.
        // Ojo: al vencer, el cambio puede haberse guardado igualmente en el
        // servidor — el mensaje pide comprobarlo antes de repetir.
        const deadline = new Promise((_, reject) => {
          setTimeout(() => reject(new Error('op-timeout')), 30000);
        });
        const response = await Promise.race([postForm(op.url, op.fields || {}), deadline]);
        if (op.expect === 'nocontent') {
          result = await classifyNoContent(response, op.url);
        } else if (op.expect === 'json') {
          result = await classifyJson(response);
        } else {
          result = await classifyRedirect(response, op.url);
        }
      } catch (e) {
        result = { status: 'error', message: e.message };
      }
      result.stale = generation !== this.generation;
      this.emit('op:settled', { opId, op, result });
      return result;
    };

    // Chain regardless of the previous op's outcome (run never throws).
    const settled = this.queue.then(run);
    this.queue = settled.then(() => undefined);
    return settled;
  }

  static async fetchJson(url) {
    const response = await fetch(url, {
      cache: 'no-cache',
      credentials: 'same-origin',
      headers: { 'X-Requested-With': 'XMLHttpRequest' },
    });
    // EditContext answers 403 with {canEdit:false} for non-editors; pass it on.
    const type = response.headers.get('Content-Type') || '';
    if (type.includes('json')) {
      return response.json();
    }
    throw new Error(`HTTP ${response.status}`);
  }

  // eslint-disable-next-line class-methods-use-this
  fetchEditContext(baseUrl, xref) {
    const sep = baseUrl.includes('?') ? '&' : '?';
    const url = `${baseUrl}${sep}xref=${encodeURIComponent(xref)}`;
    return EditService.fetchJson(url);
  }

  // Fresh (cache: no-cache) fetch of the enriched individual detail — the
  // advanced editor re-reads it after every settled op, bypassing the
  // shell's own DETAIL_CACHE.
  fetchDetail(baseUrl, xref) {
    return this.fetchEditContext(baseUrl, xref);
  }
}
