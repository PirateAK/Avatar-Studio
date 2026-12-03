/* sockets.js — attachment sockets on a beast side. A socket is a metal ring on
   the side image marking where a part can attach. Sockets are kept per view
   (front, back, left, right, top, bottom) and saved with the project.
   Works on the main window image, for the currently selected view.
   Click empty space → new socket (drag to size the ring).
   Click a ring → select it; drag it to move it. */

import { $, toast } from './util.js';
import { stage, tool, render } from './stage.js';

const byView = {};                 // view -> [{ id, x, y, radius }]
const st = { active: false, sel: null, drag: null };
let ctx = { getView: () => null, onChange: () => {} };
const changeListeners = new Set();
function emitChange() { for (const fn of changeListeners) fn(); }

const listFor = v => (byView[v] ||= []);
const dist = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);
const toScr = p => stage.toScreen(p.x, p.y);

function currentList() {
  const v = ctx.getView();
  return v ? listFor(v) : null;
}

/* hit test in screen space so the grab area is the same at any zoom */
function hitSocket(sp) {
  const list = currentList() || [];
  let best = null, bestD = Infinity;
  for (const s of list) {
    const c = toScr(s);
    const edge = toScr({ x: s.x + s.radius, y: s.y });
    const rr = dist(edge, c);
    const d = dist(c, sp);
    if (d <= rr + 8 && d < bestD) { best = s; bestD = d; }
  }
  return best;
}

function refreshUi() {
  const v = ctx.getView();
  const n = v ? listFor(v).length : 0;
  $('#socketInfo').textContent = v
    ? `${v} side · ${n} socket${n === 1 ? '' : 's'}`
    : 'Select a side view first.';
  $('#socketDelete').disabled = !st.sel || !stage.hasImage();
  $('#socketToggle').disabled = !v || !stage.hasImage();
}

function onDown(sp) {
  const v = ctx.getView();
  if (!v) { toast('Select a side view first.', 'err'); return; }
  const hit = hitSocket(sp);
  if (hit) {
    st.sel = hit.id;
    st.drag = { kind: 'move', id: hit.id };
  } else {
    const p = stage.toImage(sp.x, sp.y);
    if (!p) return;
    const src = stage.source();
    const size = Math.min(src.naturalWidth || src.width, src.naturalHeight || src.height);
    const s = { id: `sk-${Date.now()}`, x: p.x, y: p.y, radius: Math.max(6, 0.03 * size) };
    listFor(v).push(s);
    st.sel = s.id;
    st.drag = { kind: 'size', id: s.id };
  }
  refreshUi(); render();
}

function onMove(sp) {
  if (!st.drag) return;
  const list = currentList();
  const s = list && list.find(x => x.id === st.drag.id);
  const p = stage.toImage(sp.x, sp.y);
  if (!s || !p) return;
  if (st.drag.kind === 'move') { s.x = p.x; s.y = p.y; }
  if (st.drag.kind === 'size') s.radius = Math.max(2, dist(p, s));
  render();
}

function onUp() {
  if (!st.drag) return;
  st.drag = null;
  ctx.onChange(); emitChange();
  refreshUi(); render();
}

function draw(g) {
  const list = currentList();
  if (!list || !stage.hasImage()) return;
  g.save();
  for (const s of list) {
    const c = toScr(s);
    const rr = dist(toScr({ x: s.x + s.radius, y: s.y }), c);
    g.beginPath(); g.arc(c.x, c.y, rr, 0, Math.PI * 2);
    g.strokeStyle = '#2b2f36'; g.lineWidth = 6; g.stroke();
    g.beginPath(); g.arc(c.x, c.y, rr, 0, Math.PI * 2);
    g.strokeStyle = s.id === st.sel ? '#ffb347' : '#d7dde5'; g.lineWidth = 2.5; g.stroke();
    g.beginPath(); g.arc(c.x, c.y, 2.5, 0, Math.PI * 2);
    g.fillStyle = '#ffb347'; g.fill();
  }
  g.restore();
}

function setActive(on) {
  st.active = on;
  tool.down = on ? onDown : null;
  tool.move = on ? onMove : null;
  tool.up = on ? onUp : null;
  tool.draw = on ? draw : null;
  $('#socketToggle').textContent = on ? 'Stop socket tool' : 'Start socket tool';
  $('#socketHint').hidden = !on;
  if (!on) st.sel = null;
  refreshUi(); render();
}

function deleteSelected() {
  const list = currentList();
  if (!list || !st.sel) return;
  const i = list.findIndex(x => x.id === st.sel);
  if (i >= 0) list.splice(i, 1);
  st.sel = null;
  ctx.onChange(); emitChange();
  refreshUi(); render();
}

export const sockets = {
  /** called when the selected view changes or the project loads */
  refresh() { if (st.active && !ctx.getView()) setActive(false); refreshUi(); render(); },
  list(v) { return listFor(v).map(s => ({ ...s })); },
  add(v, point, radius = 8) {
    if (!v || !point) return null;
    const s = { id: `sk-${Date.now()}-${Math.random().toString(36).slice(2,6)}`, x: point.x, y: point.y, radius };
    listFor(v).push(s); ctx.onChange(); emitChange(); refreshUi(); render();
    return { ...s };
  },
  onChange(fn) { changeListeners.add(fn); },

  serialize() {
    const out = {};
    for (const [v, list] of Object.entries(byView)) {
      if (list.length) out[v] = list.map(s => ({ ...s }));
    }
    return out;
  },

  deserialize(data) {
    for (const k of Object.keys(byView)) delete byView[k];
    for (const [v, list] of Object.entries(data || {})) {
      byView[v] = (list || []).map(s => ({ id: s.id, x: s.x, y: s.y, radius: s.radius }));
    }
    st.sel = null;
    refreshUi(); render();
  },
};

export function initSockets(callbacks) {
  ctx = { ...ctx, ...callbacks };
  $('#socketToggle').addEventListener('click', () => setActive(!st.active));
  $('#socketDelete').addEventListener('click', deleteSelected);
  stage.onImage(() => { st.sel = null; refreshUi(); });
  setActive(false);
}
