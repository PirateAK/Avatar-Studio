/* stage.js — the main window: a canvas holding one image with pan (drag),
   zoom (wheel), rotate (right-drag or [ and ]), and an overlay grid with a
   scale readout. The grid sizer in the tool pane drives `setGrid`. */

import { $ } from './util.js';

const view = { x: 0, y: 0, scale: 1, rot: 0 };   // pan offset, zoom, rotation
const grid = { on: true, size: 96, snap: false, scaleNum: 1, scaleDen: 1 };
let img = null;                                   // ImageBitmap or HTMLImageElement
let listeners = { image: [], render: [] };
/* active stage tool (e.g. part cutter). When set, it receives pointer input
   instead of pan, and may draw an overlay on top of the image. */
export const tool = { down: null, move: null, up: null, draw: null };

function emit(name, ...args) { for (const f of listeners[name] || []) f(...args); }

function fitToScreen(canvas, im) {
  /* initial placement: centered, scaled to ~80% of the canvas */
  const s = Math.min(
    (canvas.width * 0.8) / im.width,
    (canvas.height * 0.8) / im.height,
  );
  view.scale = s;
  view.x = (canvas.width - im.width * s) / 2;
  view.y = (canvas.height - im.height * s) / 2;
  view.rot = 0;
}

export const stage = {
  hasImage: () => !!img,
  image: () => (img ? img._src : null),

  onImage(fn) { listeners.image.push(fn); },
  onRender(fn) { listeners.render.push(fn); },

  async setImage(dataUrl) {
    const bmp = await new Promise((res, rej) => {
      const im = new Image();
      im.onload = () => res(im);
      im.onerror = () => rej(new Error('That image could not be displayed.'));
      im.src = dataUrl;
    });
    bmp._src = dataUrl;
    img = bmp;
    const canvas = $('#stage');
    fitToScreen(canvas, bmp);
    $('#stageEmpty').style.display = 'none';
    emit('image');
    render();
  },

  clear() {
    img = null;
    view.x = 0; view.y = 0; view.scale = 1; view.rot = 0;
    $('#stageEmpty').style.display = '';
    emit('image');
    render();
  },

  source: () => img,

  /* screen (CSS px, canvas-relative) → image pixel coords, honouring pan/zoom/rotate */
  toImage(sx, sy) {
    if (!img) return null;
    const cx = view.x + (img.width * view.scale) / 2;
    const cy = view.y + (img.height * view.scale) / 2;
    const r = (-view.rot * Math.PI) / 180;
    const dx = sx - cx, dy = sy - cy;
    const ux = dx * Math.cos(r) - dy * Math.sin(r) + cx;
    const uy = dx * Math.sin(r) + dy * Math.cos(r) + cy;
    return { x: (ux - view.x) / view.scale, y: (uy - view.y) / view.scale };
  },

  /* image pixel coords → screen (CSS px) */
  toScreen(ix, iy) {
    const cx = view.x + (img.width * view.scale) / 2;
    const cy = view.y + (img.height * view.scale) / 2;
    const r = (view.rot * Math.PI) / 180;
    const dx = view.x + ix * view.scale - cx, dy = view.y + iy * view.scale - cy;
    return { x: dx * Math.cos(r) - dy * Math.sin(r) + cx, y: dx * Math.sin(r) + dy * Math.cos(r) + cy };
  },

  setGrid(next) {
    Object.assign(grid, next);
    render();
  },

  serialize() {
    return img ? { src: img._src, view: { ...view } } : null;
  },

  async deserialize(rec) {
    if (!rec || !rec.src) {
      img = null;
      $('#stageEmpty').style.display = '';
      render();
      return;
    }
    await stage.setImage(rec.src);
    Object.assign(view, rec.view || {});
    render();
  },
};

/* ------------------------------------------------------- rendering */
export function render() {
  const canvas = $('#stage');
  const dpr = window.devicePixelRatio || 1;
  const w = canvas.clientWidth, h = canvas.clientHeight;
  if (!w || !h) return;
  if (canvas.width !== w * dpr || canvas.height !== h * dpr) {
    canvas.width = w * dpr; canvas.height = h * dpr;
  }
  const g = canvas.getContext('2d');
  g.setTransform(dpr, 0, 0, dpr, 0, 0);
  g.clearRect(0, 0, w, h);

  /* grid first (under the image) */
  if (grid.on) drawGrid(g, w, h);

  if (img) {
    g.save();
    const cx = view.x + (img.width * view.scale) / 2;
    const cy = view.y + (img.height * view.scale) / 2;
    g.translate(cx, cy);
    g.rotate((view.rot * Math.PI) / 180);
    g.translate(-cx, -cy);
    g.imageSmoothingQuality = 'high';
    g.drawImage(img, view.x, view.y, img.width * view.scale, img.height * view.scale);
    g.restore();
  }
  if (tool.draw) tool.draw(g);
  emit('render');
}

function drawGrid(g, w, h) {
  g.save();
  g.strokeStyle = 'rgba(255,255,255,.10)';
  g.lineWidth = 1;
  const size = grid.size;
  g.beginPath();
  for (let x = 0.5 + (w % size) / 2; x < w; x += size) { g.moveTo(x, 0); g.lineTo(x, h); }
  for (let y = 0.5 + (h % size) / 2; y < h; y += size) { g.moveTo(0, y); g.lineTo(w, y); }
  g.stroke();
  /* scale readout, bottom-left */
  g.fillStyle = 'rgba(255,255,255,.55)';
  g.font = '11px system-ui, sans-serif';
  const ratio = simplify(grid.scaleNum, grid.scaleDen);
  g.fillText(`grid ${ratio} — ${grid.size} px cell`, 10, h - 10);
  g.restore();
}

function simplify(a, b) {
  if (!isFinite(a) || !isFinite(b) || a <= 0 || b <= 0) return '1:1';
  const gcd = (x, y) => (y ? gcd(y, x % y) : Math.abs(x));
  const d = gcd(Math.round(a * 100), Math.round(b * 100)) || 1;
  return `${Math.round(a * 100 / d)}:${Math.round(b * 100 / d)}`;
}

/* ------------------------------------------------------- interaction */
function initEvents() {
  const canvas = $('#stage');
  let dragging = null;

  canvas.addEventListener('contextmenu', e => e.preventDefault());

  const localPt = e => {
    const r = canvas.getBoundingClientRect();
    return { x: e.clientX - r.left, y: e.clientY - r.top };
  };

  canvas.addEventListener('pointerdown', e => {
    if (tool.down) {
      canvas.setPointerCapture(e.pointerId);
      tool.down(localPt(e));
      return;
    }
    dragging = {
      id: e.pointerId,
      mode: e.button === 2 ? 'rotate' : 'pan',
      x: e.clientX, y: e.clientY,
      vx: view.x, vy: view.y, vr: view.rot,
    };
    canvas.setPointerCapture(e.pointerId);
  });

  canvas.addEventListener('pointermove', e => {
    if (tool.move) { tool.move(localPt(e)); return; }
    if (!dragging || e.pointerId !== dragging.id) return;
    if (dragging.mode === 'pan') {
      view.x = dragging.vx + (e.clientX - dragging.x);
      view.y = dragging.vy + (e.clientY - dragging.y);
    } else {
      const dx = e.clientX - dragging.x;
      view.rot = dragging.vr + dx / 3;         // 3 px ≈ 1°
      view.rot = ((view.rot % 360) + 360) % 360;
    }
    render();
  });

  const endDrag = e => {
    if (tool.up) tool.up(localPt(e));
    if (dragging && e.pointerId === dragging.id) dragging = null;
  };
  canvas.addEventListener('pointerup', endDrag);
  canvas.addEventListener('pointercancel', endDrag);

  canvas.addEventListener('wheel', e => {
    e.preventDefault();
    const factor = e.deltaY < 0 ? 1.1 : 1 / 1.1;
    const rect = canvas.getBoundingClientRect();
    const mx = e.clientX - rect.left, my = e.clientY - rect.top;
    /* zoom toward the cursor: keep the image point under the cursor fixed */
    const qx = (mx - view.x) / view.scale;
    const qy = (my - view.y) / view.scale;
    view.scale = Math.min(8, Math.max(0.05, view.scale * factor));
    view.x = mx - qx * view.scale;
    view.y = my - qy * view.scale;
    render();
  }, { passive: false });

  /* keyboard nudge/rotate */
  window.addEventListener('keydown', e => {
    if (e.target.matches('input, textarea, select')) return;
    if (e.key === '[') { view.rot = ((view.rot - 5) % 360 + 360) % 360; render(); }
    if (e.key === ']') { view.rot = (view.rot + 5) % 360; render(); }
  });

  window.addEventListener('resize', render);
}

initEvents();
