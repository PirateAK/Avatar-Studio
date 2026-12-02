/* viewports.js — the six-view column (front/back/left/right/top/bottom).
   Each viewport holds one image on its own canvas. Click selects (accent
   border); a double-click lifts the image to the main stage for editing.
   fill order for blending is fixed: front, back, left, right, top, bottom. */

import { $, el, toast, openDialog } from './util.js';

const ORDER = ['front', 'back', 'left', 'right', 'top', 'bottom'];
const recs = new Map();          // view → { view, dataUrl, width, height, updatedAt }
let selected = null;
const listeners = { select: [], change: [] };
let lift = null;                 // fn(dataUrl) — set by main.js

function emit(name, ...args) { for (const f of listeners[name] || []) f(...args); }

function canvasOf(vp) { return vp.querySelector('.vp-canvas'); }

function draw(vp) {
  const canvas = canvasOf(vp);
  const rec = recs.get(vp.dataset.view);
  const dpr = window.devicePixelRatio || 1;
  const w = canvas.clientWidth, h = canvas.clientHeight;
  if (!w || !h) return;
  if (canvas.width !== w * dpr || canvas.height !== h * dpr) {
    canvas.width = w * dpr; canvas.height = h * dpr;
  }
  const g = canvas.getContext('2d');
  g.setTransform(dpr, 0, 0, dpr, 0, 0);
  g.clearRect(0, 0, w, h);
  if (!rec) return;
  /* contain-fit the image into the viewport */
  const s = Math.min(w / rec.width, h / rec.height);
  const dw = rec.width * s, dh = rec.height * s;
  g.imageSmoothingQuality = 'high';
  g.drawImage(rec.img, (w - dw) / 2, (h - dh) / 2, dw, dh);
}

function drawAll() { for (const vp of document.querySelectorAll('.vp')) draw(vp); }

export const viewports = {
  has: v => recs.has(v),
  filledCount: () => recs.size,
  selected: () => selected,

  record(v) { return recs.get(v) ? { ...recs.get(v), img: undefined } : null; },

  /** records in blend order, as layer data URLs (front…bottom) */
  filledRecords() {
    return ORDER.filter(v => recs.has(v)).map(v => recs.get(v).dataUrl);
  },

  async setImage(v, dataUrl) {
    const im = await new Promise((res, rej) => {
      const i = new Image();
      i.onload = () => res(i);
      i.onerror = () => rej(new Error('That image could not be displayed.'));
      i.src = dataUrl;
    });
    recs.set(v, { view: v, dataUrl, width: im.naturalWidth, height: im.naturalHeight, updatedAt: Date.now(), img: im });
    const vp = document.querySelector(`.vp[data-view="${v}"]`);
    vp.classList.add('filled');
    draw(vp);
    emit('change');
  },

  select(v) {
    selected = v;
    for (const vp of document.querySelectorAll('.vp')) {
      vp.classList.toggle('selected', vp.dataset.view === v);
    }
    emit('select', v);
  },

  clear(v) {
    recs.delete(v);
    const vp = document.querySelector(`.vp[data-view="${v}"]`);
    vp.classList.remove('filled');
    draw(vp);
    emit('change');
  },

  serialize() {
    const out = {};
    for (const v of ORDER) {
      const r = recs.get(v);
      if (r) out[v] = { dataUrl: r.dataUrl, width: r.width, height: r.height, updatedAt: r.updatedAt };
    }
    return out;
  },

  async deserialize(data) {
    recs.clear();
    for (const vp of document.querySelectorAll('.vp')) {
      vp.classList.remove('filled');
    }
    if (data) {
      for (const v of ORDER) {
        if (data[v]?.dataUrl) await viewports.setImage(v, data[v].dataUrl);
      }
    }
    drawAll();
  },

  setLift(fn) { lift = fn; },

  onSelect(fn) { listeners.select.push(fn); },
  onChange(fn) { listeners.change.push(fn); },
};

/* ------------------------------------------------------- interaction */
function initEvents() {
  window.addEventListener('resize', drawAll);

  for (const vp of document.querySelectorAll('.vp')) {
    vp.addEventListener('click', () => viewports.select(vp.dataset.view));
    vp.addEventListener('dblclick', () => {
      const rec = recs.get(vp.dataset.view);
      if (rec && lift) {
        lift(rec.dataUrl);
        toast(`${vp.dataset.view} view lifted to the main window.`, 'ok');
      }
    });
    vp.addEventListener('contextmenu', e => {
      e.preventDefault();
      const v = vp.dataset.view;
      if (!recs.has(v)) return;
      viewports.select(v);
      const dlg = openDialog(el('div', { style: 'min-width:240px' },
        el('h3', { text: `${v} view` }),
        el('div', { class: 'dlg-actions', style: 'flex-direction:column' },
          el('button', { class: 'btn wide', type: 'button', text: 'Lift to main window', onclick: () => { dlg.close(); if (lift) lift(recs.get(v).dataUrl); } }),
          el('button', { class: 'btn wide', type: 'button', text: 'Clear this viewport', onclick: () => { dlg.close(); viewports.clear(v); } }),
          el('button', { class: 'btn wide', type: 'button', text: 'Cancel', onclick: () => dlg.close() }))));
    });
  }
}

initEvents();
