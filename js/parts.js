/* parts.js — part cutter. On the main window: drag a box around a limb (cut),
   click inside the box to place the joint, drag out from the joint to size the
   connector ring. Save stores the cropped image with its joint and ring radius
   in the library as kind 'part'. Coordinates are kept in image pixels, so the
   overlay follows the image when it is panned, zoomed or rotated. */

import { $, toast } from './util.js';
import { storage } from './storage.js';
import { stage, tool, render } from './stage.js';

const st = {
  active: false,
  rect: null,     // {x0,y0,x1,y1} image px (may be un-normalised while dragging)
  joint: null,    // {x,y} image px
  radius: 0,      // ring radius, image px
  drag: null,     // 'cut' | 'ring' | null
};

/* Strength tiers. Hits are how many strikes detach the part in the arena. */
export const TIERS = {
  green: { label: 'Green', hits: 3 },
  amber: { label: 'Amber', hits: 6 },
  red: { label: 'Red', hits: 10 },
};

const toImg = sp => stage.toImage(sp.x, sp.y);
const toScr = p => stage.toScreen(p.x, p.y);
const dist = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);

function normRect() {
  const { x0, y0, x1, y1 } = st.rect;
  return { x0: Math.min(x0, x1), y0: Math.min(y0, y1), x1: Math.max(x0, x1), y1: Math.max(y0, y1) };
}

function inRect(p) {
  if (!st.rect) return false;
  const r = normRect();
  return p.x >= r.x0 && p.x <= r.x1 && p.y >= r.y0 && p.y <= r.y1;
}

function refreshUi() {
  $('#partSave').disabled = !(st.rect && st.joint && stage.hasImage());
}

function onDown(sp) {
  const p = toImg(sp);
  if (!p) return;
  /* grab the ring to resize it */
  if (st.joint && dist(toScr(st.joint), sp) <= 12) { st.drag = 'ring'; return; }
  /* click inside the cut box to place (or move) the joint */
  if (st.rect && inRect(p)) {
    const r = normRect();
    st.joint = p;
    st.radius = Math.max(8, 0.15 * Math.min(r.x1 - r.x0, r.y1 - r.y0));
    st.drag = 'ring';
    render(); refreshUi();
    return;
  }
  /* anywhere else starts a new cut box */
  st.rect = { x0: p.x, y0: p.y, x1: p.x, y1: p.y };
  st.joint = null; st.radius = 0; st.drag = 'cut';
  render(); refreshUi();
}

function onMove(sp) {
  if (!st.drag) return;
  const p = toImg(sp);
  if (!p) return;
  if (st.drag === 'cut') { st.rect.x1 = p.x; st.rect.y1 = p.y; }
  if (st.drag === 'ring') st.radius = dist(p, st.joint);
  render();
}

function onUp() {
  if (st.drag === 'cut') {
    const r = normRect();
    if (r.x1 - r.x0 < 4 || r.y1 - r.y0 < 4) { st.rect = null; st.joint = null; }
  }
  st.drag = null;
  render(); refreshUi();
}

function draw(g) {
  if (!stage.hasImage()) return;
  g.save();
  if (st.rect) {
    const r = normRect();
    const corners = [[r.x0, r.y0], [r.x1, r.y0], [r.x1, r.y1], [r.x0, r.y1]].map(([x, y]) => toScr({ x, y }));
    g.setLineDash([6, 4]);
    g.strokeStyle = 'rgba(255,255,255,.9)';
    g.lineWidth = 1.5;
    g.beginPath();
    corners.forEach((c, i) => (i ? g.lineTo(c.x, c.y) : g.moveTo(c.x, c.y)));
    g.closePath();
    g.stroke();
    g.setLineDash([]);
  }
  if (st.joint) {
    const c = toScr(st.joint);
    const edge = toScr({ x: st.joint.x + st.radius, y: st.joint.y });
    const rr = dist(edge, c);
    /* metal-band connector: dark outer edge, light inner band */
    g.beginPath(); g.arc(c.x, c.y, rr, 0, Math.PI * 2);
    g.strokeStyle = '#2b2f36'; g.lineWidth = 6; g.stroke();
    g.beginPath(); g.arc(c.x, c.y, rr, 0, Math.PI * 2);
    g.strokeStyle = '#d7dde5'; g.lineWidth = 2.5; g.stroke();
    g.beginPath(); g.arc(c.x, c.y, 3, 0, Math.PI * 2);
    g.fillStyle = '#ffb347'; g.fill();
  }
  g.restore();
}

function reset() {
  st.rect = null; st.joint = null; st.radius = 0; st.drag = null;
  render(); refreshUi();
}

async function savePart() {
  const src = stage.source();
  if (!src || !st.rect || !st.joint) return;
  const r = normRect();
  const iw = src.naturalWidth || src.width, ih = src.naturalHeight || src.height;
  const x = Math.max(0, Math.floor(r.x0)), y = Math.max(0, Math.floor(r.y0));
  const w = Math.min(iw, Math.ceil(r.x1)) - x, h = Math.min(ih, Math.ceil(r.y1)) - y;
  if (w < 4 || h < 4) { toast('Cut area is too small.', 'err'); return; }

  const name = $('#partName').value.trim() || 'part';
  const tier = $('#partTier').value in TIERS ? $('#partTier').value : 'green';
  const c = document.createElement('canvas');
  c.width = w; c.height = h;
  c.getContext('2d').drawImage(src, x, y, w, h, 0, 0, w, h);

  await storage.put('library', {
    id: `part-${Date.now()}`, kind: 'part', name,
    tier, hits: TIERS[tier].hits,
    dataUrl: c.toDataURL('image/png'),
    joint: { x: st.joint.x - x, y: st.joint.y - y },
    radius: st.radius, width: w, height: h, at: Date.now(),
  });
  window.dispatchEvent(new Event('librarychange'));
  toast(`Part “${name}” (${TIERS[tier].label}, ${TIERS[tier].hits} hits) saved to the library.`, 'ok');
  reset();
}

function setActive(on) {
  st.active = on;
  tool.down = on ? onDown : null;
  tool.move = on ? onMove : null;
  tool.up = on ? onUp : null;
  tool.draw = on ? draw : null;
  $('#partName').disabled = !on;
  $('#partTier').disabled = !on;
  $('#partToggle').textContent = on ? 'Stop part cutter' : 'Start part cutter';
  $('#partHint').hidden = !on;
  if (!on) reset();
  render(); refreshUi();
}

export function initParts() {
  $('#partToggle').addEventListener('click', () => setActive(!st.active));
  $('#partSave').addEventListener('click', savePart);
  stage.onImage(() => reset());
  setActive(false);
}
