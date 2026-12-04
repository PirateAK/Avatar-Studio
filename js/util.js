/* util.js — DOM helpers, dialogs, toasts, IndexedDB persistence, file helpers */

export const $ = (sel, root = document) => root.querySelector(sel);
export const $$ = (sel, root = document) => Array.from(root.querySelectorAll(sel));

export function el(tag, attrs = {}, ...children) {
  const node = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v == null || v === false) continue;
    if (k === 'class') node.className = v;
    else if (k === 'text') node.textContent = v;
    else if (k === 'html') node.innerHTML = v;
    else if (k.startsWith('on') && typeof v === 'function') node.addEventListener(k.slice(2), v);
    else if (k === 'dataset') Object.assign(node.dataset, v);
    else if (v === true) node.setAttribute(k, '');
    else node.setAttribute(k, v);
  }
  for (const c of children.flat()) {
    if (c == null || c === false) continue;
    node.append(c.nodeType ? c : document.createTextNode(String(c)));
  }
  return node;
}

export const uid = (p = 'id') => `${p}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
export const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
export const fmtBytes = n => n < 1024 ? `${n} B` : n < 1048576 ? `${(n / 1024).toFixed(1)} KB` : `${(n / 1048576).toFixed(1)} MB`;

/* ------------------------------------------------------------------ toasts */
let toastTimer = null;
/* notification centre — EVERY toast is logged here with its live action
   closures, so nothing is lost when the popup fades (see js/alerts.js) */
const notifications = [];            // newest first: { id, message, type, ts, actions, used }
const notifSubs = new Set();
export function subscribeNotifications(fn) { notifSubs.add(fn); fn(notifications); return () => notifSubs.delete(fn); }
export function refreshNotifications() { for (const fn of notifSubs) fn(notifications); }
export function clearNotifications() { notifications.length = 0; refreshNotifications(); }

export function toast(message, type = 'info', actions = null, timeout = 5200) {
  const host = $('#toasts');
  const entry = { id: uid('n'), message, type, ts: Date.now(), actions: actions || [], used: false };
  notifications.unshift(entry);
  if (notifications.length > 100) notifications.length = 100;
  refreshNotifications();
  const t = el('div', { class: `toast ${type}` }, el('span', { text: message }));
  if (actions?.length) {
    const wrap = el('div', { class: 'toast-act' });
    for (const a of actions) {
      wrap.append(el('button', {
        class: 'btn btn-tiny', text: a.label,
        onclick: () => { a.run?.(); entry.used = true; refreshNotifications(); t.remove(); }
      }));
    }
    t.append(wrap);
    /* action toasts fade too now — the bell keeps them with live buttons */
    setTimeout(() => t.remove(), timeout === 5200 ? 9000 : timeout);
  } else if (timeout > 0) {
    setTimeout(() => t.remove(), timeout);
  }
  const close = el('button', { class: 'btn btn-tiny', title: 'Dismiss', text: '✕', onclick: () => t.remove() });
  t.append(close);
  host.append(t);
  while (host.children.length > 3) host.firstChild.remove();   // never bury the tools
  return t;
}

/* ---------------------------------------------------------------- dialogs */
const stack = [];
/* one paint counter for static and dynamic dialogs, so the newest always wins */
let zTop = 100;
const overlay = () => $('#overlay');
const FOCUSABLE = 'a[href],button:not([disabled]),input:not([disabled]),select:not([disabled]),textarea:not([disabled]),[tabindex]:not([tabindex="-1"])';

export function showDialog(id, opts = {}) {
  const dlg = typeof id === 'string' ? $(id.startsWith('#') ? id : `#${id}`) : id;
  if (!dlg) return null;
  if (!stack.includes(dlg)) {
    dlg._returnFocus = opts.returnFocus || document.activeElement;
    stack.push(dlg);
  }
  /* all dialogs share one overlay grid cell (.overlay > .dialog), so stacked
     dialogs need an explicit paint order: the top of the stack must cover the
     dialogs under it (confirm over the manager, editor over the manager) */
  dlg.style.zIndex = String(++zTop);
  overlay().hidden = false;
  dlg.hidden = false;
  const first = dlg.querySelector('[data-autofocus]') || dlg.querySelector(FOCUSABLE);
  requestAnimationFrame(() => first?.focus());
  return dlg;
}

export function closeDialog(dlg = null) {
  const target = typeof dlg === 'string'
    ? $(dlg.startsWith('#') ? dlg : `#${dlg}`)
    : dlg;
  const top = target || stack[stack.length - 1];
  if (!top) return;
  top.hidden = true;
  top.style.zIndex = '';
  const i = stack.indexOf(top);
  if (i >= 0) stack.splice(i, 1);
  if (!stack.length) overlay().hidden = true;
  top._returnFocus?.focus?.();
}

export function closeAllDialogs() { while (stack.length) closeDialog(); }
export const topDialog = () => stack[stack.length - 1];

/* ---- dynamic dialogs (built in code, not present in index.html) ----
   CWA's showDialog only unhides dialogs that already live inside #overlay.
   Avatar Studio builds several dialogs at runtime, so openDialog APPENDS the
   node into #overlay, paints it above anything already open, and returns a
   { close } handle. Escape and backdrop clicks close the topmost one. */
const dynStack = [];
document.addEventListener('keydown', e => {
  if (e.key !== 'Escape' || !dynStack.length) return;
  /* CWA's own capture handler runs first for its static stack; when it did
     not consume the key (static stack empty) close our topmost instead. */
  if (topDialog()) return;
  e.preventDefault(); e.stopPropagation();
  dynStack[dynStack.length - 1].close();
}, true);
document.addEventListener('mousedown', e => {
  const ov = $('#overlay');
  if (!dynStack.length || e.target !== ov) return;
  dynStack[dynStack.length - 1].close();
});

export function openDialog(node) {
  const ov = $('#overlay');
  node.classList.add('dialog');
  node.hidden = false;
  node._returnFocus = document.activeElement;
  node.style.zIndex = String(++zTop);
  ov.append(node);
  ov.hidden = false;
  const handle = {
    node,
    close() {
      if (node.hidden) return;
      node.hidden = true;
      node.remove();
      const i = dynStack.indexOf(handle);
      if (i >= 0) dynStack.splice(i, 1);
      const stillOpen = [...ov.querySelectorAll('.dialog:not([hidden])')].length;
      if (!stillOpen && !stack.length) ov.hidden = true;
      node._returnFocus?.focus?.();
    },
  };
  dynStack.push(handle);
  const first = node.querySelector('[data-autofocus]') || node.querySelector(FOCUSABLE);
  requestAnimationFrame(() => first?.focus());
  return handle;
}

document.addEventListener('keydown', e => {
  const top = topDialog();
  if (!top) return;
  if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); closeDialog(top); }
  else if (e.key === 'Tab') {
    const nodes = $$(FOCUSABLE, top).filter(n => n.offsetParent !== null);
    if (!nodes.length) return;
    const first = nodes[0], last = nodes[nodes.length - 1];
    if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last.focus(); }
    else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); }
    else if (!top.contains(document.activeElement)) { e.preventDefault(); first.focus(); }
  }
}, true);

document.addEventListener('mousedown', e => {
  const top = topDialog();
  if (top && e.target === overlay()) closeDialog(top);
});

/* every [data-close] button closes the dialog that contains it */
document.addEventListener('click', e => {
  const btn = e.target.closest?.('[data-close]');
  if (!btn) return;
  const dlg = btn.closest('.dialog');
  if (dlg) closeDialog(dlg);
});

/** Generic confirm/prompt dialog. buttons: [{label, value, kind}] → resolves with value (default last). */
export function confirmDialog({ title = 'Confirm', body = '', buttons = [{ label: 'OK', value: true, kind: 'btn-primary' }] }) {
  return new Promise(resolve => {
    const done = v => { closeDialog('#confirmDialog'); resolve(v); };
    $('#confirmTitle').textContent = title;
    const b = $('#confirmBody');
    b.innerHTML = '';
    if (body instanceof Node) b.append(body); else b.innerHTML = body;
    const foot = $('#confirmFoot');
    foot.innerHTML = '';
    buttons.forEach((btn, i) => {
      foot.append(el('button', {
        class: `btn ${btn.kind || ''}`, text: btn.label,
        'data-autofocus': i === 0 ? true : null,
        onclick: () => done(btn.value)
      }));
    });
    $('#confirmDialog')._resolve = done;
    showDialog('#confirmDialog');
  });
}

/** Unsaved-changes guard: returns true when it is OK to proceed. */
export async function guardUnsaved(hasDirty, saveFn) {
  if (!hasDirty()) return true;
  const choice = await confirmDialog({
    title: 'Unsaved changes',
    body: `<p>Your design has unsaved changes. Save before continuing?</p>
           <p class="muted small">“Save draft” keeps it editable inside the app.</p>`,
    buttons: [
      { label: 'Save draft & continue', value: 'save', kind: 'btn-primary' },
      { label: 'Discard changes', value: 'discard', kind: 'btn-danger' },
      { label: 'Keep editing', value: 'cancel' },
    ]
  });
  if (choice === 'save') {
    /* Save as a NEW draft, never as an update: state.doc.id may already point
       at a draft record the caller is about to OPEN (File→Open / Gallery open
       pass their target through here). Updating in place would overwrite that
       record with the CURRENT canvas — then loadDocument reads the clobbered
       record and the draft comes back empty/flat, which looked like "the draft
       saved as an uneditable image". A new-id save keeps both: the user's
       unsaved work lands on its own card, the record being opened keeps its
       original editable doc. */
    await saveFn?.(null, { asNew: true });
    return true;
  }
  return choice === 'discard';
}

/* ------------------------------------------------------------------ IndexedDB */
/* The database is opened at whatever version is already on disk rather than at a
   fixed number. A library written by a newer build (or a newer copy of this app
   on the same origin) used to fail outright with “the stored database is a higher
   version than the version requested”, which made existing work look lost. Opening
   without a version attaches to the existing schema; only a genuinely missing
   store forces an upgrade. Records are plain objects keyed by `id`, so a newer
   build's extra fields are carried along untouched. */
const DB_NAME = 'avatar-studio';
const STORES = ['projects', 'library', 'session', 'models'];
let _db = null;
let _boot = null;                                  // first attach in flight
let _upgrade = null;                               // in-flight version change, if any

/* `blocked` is informational: the request stays queued and completes as soon
   as the other connection finishes closing (a just-closed connection still
   counts as open until its last transaction ends, which happens on cold boot).
   Only give up if it is still blocked after a grace period. */
function graceBlocked(req, reject) {
  let t = null;
  req.addEventListener('blocked', () => {
    t = setTimeout(() => reject(new Error('The library is open in another tab. Close it and try again.')), 8000);
  });
  req.addEventListener('success', () => clearTimeout(t));
}

function openDb(version) {
  return new Promise((resolve, reject) => {
    const req = version ? indexedDB.open(DB_NAME, version) : indexedDB.open(DB_NAME);
    req.onupgradeneeded = () => {
      const d = req.result;
      for (const name of STORES)
        if (!d.objectStoreNames.contains(name)) d.createObjectStore(name, { keyPath: 'id' });
    };
    req.onsuccess = () => { req.result.onversionchange = () => req.result.close(); resolve(req.result); };
    req.onerror = () => reject(req.error);
    graceBlocked(req, reject);
  });
}

export function db() {
  /* A version change is in flight: hand back its connection rather than
     opening a second one at the old version, which would block the upgrade
     and hang every caller behind it. */
  if (_upgrade) return _upgrade;
  if (_db) return Promise.resolve(_db);
  /* Memoize the FIRST attach. Without this, two callers that arrive before
     the connection resolves each open their own connection; the loser is
     never closed and its leaked handle blocks every later version upgrade
     with "the library is open in another tab". */
  if (!_boot) {
    _boot = (async () => {
      let d = await openDb();                     // attach at the version already on disk
      const missing = STORES.filter(s => !d.objectStoreNames.contains(s));
      if (missing.length) {
        /* A store this build needs is absent. That is the only case that may
           upgrade — and only by one step above the version actually present. */
        const next = d.version + 1;
        d.close();
        d = await openDb(next);
      }
      _db = d;
      return _db;
    })().finally(() => { _boot = null; });
  }
  return _boot;
}

async function tx(store, mode, fn) {
  const d = await db();
  return new Promise((resolve, reject) => {
    const t = d.transaction(store, mode);
    const out = fn(t.objectStore(store));
    /* An IDBRequest whose result is undefined (a get() miss) must resolve to
       undefined, not to the request object (which is truthy). */
    t.oncomplete = () => resolve(out && typeof out === 'object' && 'result' in out ? out.result : out);
    t.onerror = () => reject(t.error);
    t.onabort = () => reject(t.error || new Error('IndexedDB transaction aborted'));
  });
}

export const idbPut = (store, value) => tx(store, 'readwrite', s => s.put(value));
export const idbGet = (store, key) => tx(store, 'readonly', s => s.get(key));
export const idbAll = store => tx(store, 'readonly', s => s.getAll());
export const idbDelete = (store, key) => tx(store, 'readwrite', s => s.delete(key));
export async function idbClear(store) { await tx(store, 'readwrite', s => s.clear()); }
export const idbKeys = store => tx(store, 'readonly', s => s.getAllKeys());

/** Walk a store one record at a time. The gallery once held gigabytes of inline
    images and `getAll()` on it materialised every one at once, which could
    freeze the whole machine — so nothing here reads a whole store of images.
    Returning false from fn stops the walk. */
export async function idbEach(store, fn) {
  const keys = await idbKeys(store);
  for (const k of keys) {
    let rec;
    try { rec = await idbGet(store, k); } catch { continue; }
    if (rec == null) continue;
    if (await fn(rec, k) === false) return;
  }
}

/** Create an object store this build never opened (e.g. a `fonts` store from
    an older copy of the app) so an import has somewhere to put its records.
    A store can only be created inside a version-change transaction, so this
    closes the cached connection, opens one version higher, adds the store and
    re-caches. Calls are serialized: two imports in a row cannot race for the
    same version number. Everything else about the library is untouched. */
let _upgradeChain = Promise.resolve();

export function idbEnsureStore(name) {
  const run = _upgradeChain.then(async () => {
    const d = await db();
    if (d.objectStoreNames.contains(name)) return;
    const next = d.version + 1;
    _db = null;
    d.close();
    /* Publish the in-flight upgrade BEFORE opening, so any db() call made
       while the version change is pending waits for it instead of opening a
       second connection at the old version (which would block the upgrade). */
    _upgrade = new Promise((resolve, reject) => {
      const req = indexedDB.open(DB_NAME, next);
      req.onupgradeneeded = () => {
        const up = req.result;
        for (const s of [...STORES, name])
          if (!up.objectStoreNames.contains(s)) up.createObjectStore(s, { keyPath: 'id' });
      };
      req.onsuccess = () => { req.result.onversionchange = () => req.result.close(); _db = req.result; resolve(_db); };
      req.onerror = () => reject(req.error);
      graceBlocked(req, reject);
    });
    try {
      await _upgrade;
    } finally {
      _upgrade = null;
    }
  });
  /* Keep the chain usable after a failure — one blocked upgrade must not
     poison every later import. */
  _upgradeChain = run.catch(() => {});
  return run;
}



export async function storageProbe() {
  try {
    const d = await db();
    const names = Array.from(d.objectStoreNames);
    if (!names.length) throw new Error('no stores');
    return { ok: true, detail: `IndexedDB ready (${names.length} stores)` };
  } catch (err) {
    return { ok: false, detail: `IndexedDB unavailable: ${err.message}` };
  }
}

/* ------------------------------------------------------------ file helpers */
export function downloadBlob(blob, filename) {
  const url = URL.createObjectURL(blob);
  const a = el('a', { href: url, download: filename });
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 4000);
}

export const MAX_UPLOAD_BYTES = 25 * 1024 * 1024;
export const ACCEPTED_IMAGE_TYPES = ['image/png', 'image/jpeg', 'image/webp', 'image/gif', 'image/svg+xml', 'image/bmp'];

export function validateImageFile(file) {
  if (!file) return 'No file selected.';
  if (!ACCEPTED_IMAGE_TYPES.includes(file.type))
    return `“${file.name}” is not a supported image. Use PNG, JPEG, WebP, GIF, BMP or SVG.`;
  if (file.size > MAX_UPLOAD_BYTES)
    return `“${file.name}” is too large (${fmtBytes(file.size)}). The limit is ${fmtBytes(MAX_UPLOAD_BYTES)}.`;
  if (file.size === 0) return `“${file.name}” is empty (0 bytes).`;
  return null;
}

export function readAsDataURL(file) {
  return new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(r.result);
    r.onerror = () => reject(r.error || new Error('Could not read the file.'));
    r.readAsDataURL(file);
  });
}

export function loadImage(src) {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error('The image could not be decoded.'));
    img.src = src;
  });
}

export function canvasToBlob(canvas, type = 'image/png', quality) {
  return new Promise(resolve => canvas.toBlob(b => resolve(b), type, quality));
}

/* ---------------------------------------------------------------- settings */
const SETTINGS_KEY = 'cwi.settings.v1';
export function loadSettings() {
  try { return JSON.parse(localStorage.getItem(SETTINGS_KEY)) || {}; }
  catch { return {}; }
}
export function saveSettings(patch) {
  const cur = loadSettings();
  const next = { ...cur, ...patch };
  localStorage.setItem(SETTINGS_KEY, JSON.stringify(next));
  return next;
}

/* ------------------------------------------------------- small DOM niceties */
export function debounce(fn, ms = 150) {
  let t;
  return (...a) => { clearTimeout(t); t = setTimeout(() => fn(...a), ms); };
}

export function setBusy(node, busy, label = 'Working…') {
  if (busy) { node.dataset.prevText = node.textContent; node.disabled = true; node.textContent = label; }
  else { node.disabled = false; if (node.dataset.prevText) node.textContent = node.dataset.prevText; }
}
