/* arena.js — side-on arena (Three.js, vendored). Shows one beast from a chosen side.
   The body is the side image as a flat plane. Each attached part hangs under a pivot
   at its socket, so rotating the pivot swings the part about its joint. Moves built
   in the Build panel play back through the same keyframe sampling.
   Parts on other sides are ignored in this first slice. */
import * as THREE from './vendor/three/three.module.js';
import { $ } from './util.js';
import { storage } from './storage.js';
import { viewports } from './viewports.js';
import { sockets } from './sockets.js';
import { assembly } from './assembly.js';
import { samplePose } from './poses.js';
import { buildMatch } from './arena/match.js';

const DEG = Math.PI / 180;
const VIEWS = ['left', 'right', 'front', 'back'];
const loader = new THREE.TextureLoader();
const st = { view: 'left', move: '', playing: false, t0: 0, raf: 0, snap: null, pivots: new Map(), token: 0, match: null, matchBusy: false };
let renderer = null, scene, camera, host, note, rig = null, bodyW = 0, bodyH = 0;

const say = msg => { if (note) note.textContent = msg; };
const texture = dataUrl => loader.loadAsync(dataUrl).then(t => { t.colorSpace = THREE.SRGBColorSpace; return t; });
const plane = (tex, w, h, x, y, z) => {
  const m = new THREE.Mesh(new THREE.PlaneGeometry(w, h), new THREE.MeshBasicMaterial({ map: tex, transparent: true }));
  m.position.set(x, y, z); return m;
};
const currentMove = () => st.snap?.moves?.find(m => m.id === st.move) || null;

function clearRig() {
  if (!rig) return;
  rig.traverse(o => { o.material?.map?.dispose(); o.material?.dispose(); o.geometry?.dispose(); });
  scene.remove(rig); rig = null; st.pivots = new Map();
}

function fit() {
  if (!renderer || !host || !bodyW) return;
  const w = host.clientWidth || 1, h = host.clientHeight || 1;
  renderer.setSize(w, h, false);
  const pad = 1.2;
  let halfH = (bodyH * pad) / 2, halfW = halfH * (w / h);
  if (halfW < (bodyW * pad) / 2) { halfW = (bodyW * pad) / 2; halfH = halfW * (h / w); }
  camera.left = -halfW; camera.right = halfW; camera.top = halfH; camera.bottom = -halfH;
  camera.position.set(bodyW / 2, -bodyH / 2, 100);
  camera.lookAt(bodyW / 2, -bodyH / 2, 0);
  camera.updateProjectionMatrix();
}

function refreshMoves() {
  const sel = $('#arenaMove'); if (!sel) return;
  const moves = st.snap?.moves || [];
  if (!moves.some(m => m.id === st.move)) st.move = moves[0]?.id || '';
  sel.replaceChildren(...moves.map(m => {
    const o = document.createElement('option'); o.value = m.id; o.textContent = `${m.name} (${m.poses.length})`; return o;
  }));
  sel.value = st.move;
  updatePlay();
}

function updatePlay() {
  const m = currentMove(), btn = $('#arenaPlay');
  if (btn) { btn.disabled = !m || m.poses.length < 2; btn.textContent = st.playing ? 'Stop' : 'Play'; }
}

async function buildRig() {
  if (!renderer || st.match) return;
  const token = ++st.token;
  clearRig();
  const snap = assembly.serialize(), v = st.view, rec = viewports.record(v);
  st.snap = snap;
  refreshMoves();
  if (!rec?.dataUrl) { say(`Fill the ${v} view in Build to show it here.`); return; }
  const bodyTex = await texture(rec.dataUrl);
  if (token !== st.token) { bodyTex.dispose(); return; }
  bodyW = bodyTex.image.width; bodyH = bodyTex.image.height;
  const next = new THREE.Group();
  scene.add(next); rig = next;
  next.add(plane(bodyTex, bodyW, bodyH, bodyW / 2, -bodyH / 2, 0));
  const floor = new THREE.Mesh(new THREE.PlaneGeometry(bodyW * 3, Math.max(bodyH * 0.02, 4)), new THREE.MeshBasicMaterial({ color: 0x2a2e36 }));
  floor.position.set(bodyW / 2, -bodyH - 2, -1); next.add(floor);

  const socks = sockets.list(v), items = snap.attached?.[v] || [];
  for (const [i, a] of items.entries()) {
    const s = socks.find(x => x.id === a.socketId); if (!s) continue;
    const tex = await texture(a.part.dataUrl);
    if (token !== st.token) { tex.dispose(); return; }
    const j = a.part.joint, pivot = new THREE.Group();
    pivot.position.set(s.x, -s.y, 1 + i * 0.01);
    pivot.add(plane(tex, a.part.width, a.part.height, a.part.width / 2 - j.x, -(a.part.height / 2 - j.y), 0));
    next.add(pivot);
    st.pivots.set(a.id, { pivot, rest: a.angle || 0 });
  }
  const parts = items.length ? `${items.length} part${items.length === 1 ? '' : 's'}` : 'no parts attached';
  const moveHint = (snap.moves || []).length ? '' : ' · no moves yet: add poses in Build (Moves)';
  say(`${v} side · ${parts}${moveHint}`);
  fit();
}

function frame(now) {
  st.raf = requestAnimationFrame(frame);
  if (st.match) {
    const line = st.match.match.tick(now);
    say(line);
    renderer.render(scene, camera);
    return;
  }
  const m = currentMove();
  const live = st.playing && m && m.poses.length >= 2 ? samplePose(m.poses, now - st.t0) : null;
  for (const [id, r] of st.pivots) {
    const deg = live && id in live ? live[id] : r.rest;
    r.pivot.rotation.z = -deg * DEG; // image y points down, so the world rotation is negated
  }
  renderer.render(scene, camera);
}

/* ---- NPC match: two library beasts, auto-run, no player input ---- */
async function libraryBeasts() {
  const all = await storage.all('library');
  return all.filter(r => r.beast && (r.kind === 'beast' || r.kind === 'model'));
}

async function refreshFighters() {
  const beasts = await libraryBeasts();
  const a = $('#fightA'), b = $('#fightB');
  if (!a || !b) return;
  const keepA = a.value, keepB = b.value;
  const opts = beasts.map(r => { const o = document.createElement('option'); o.value = r.id; o.textContent = r.name; return o; });
  for (const sel of [a, b]) sel.replaceChildren(...opts.map(o => o.cloneNode(true)));
  if (beasts.some(r => r.id === keepA)) a.value = keepA;
  if (beasts.length > 1) b.value = beasts[1].id;
  if (beasts.some(r => r.id === keepB)) b.value = keepB;
  $('#fightStart').disabled = !beasts.length;
}

async function startMatch() {
  if (st.matchBusy || !renderer) return;
  const beasts = await libraryBeasts();
  const ra = beasts.find(r => r.id === $('#fightA').value), rb = beasts.find(r => r.id === $('#fightB').value);
  if (!ra || !rb) { say('Pick two beasts from the Library.'); return; }
  stopMatch(false);
  st.matchBusy = true; say('Loading beasts…');
  try {
    clearRig();
    const built = await buildMatch(scene, ra.beast, rb.beast, ra.name, rb.name);
    if (built.error) { say(built.error); return; }
    st.match = built;
    bodyW = built.match.width; bodyH = built.match.height;
    fit();
    $('#fightStart').textContent = 'Stop match';
  } catch (err) {
    say(`Match could not start: ${err.message}`);
  } finally {
    st.matchBusy = false;
  }
}

function stopMatch(rebuild) {
  if (!st.match) return;
  st.match.match.dispose();
  st.match = null;
  $('#fightStart').textContent = 'Start match';
  if (rebuild) buildRig();
}

function start() { if (renderer && !st.raf) st.raf = requestAnimationFrame(frame); }
function stop() {
  if (st.raf) cancelAnimationFrame(st.raf);
  st.raf = 0; st.playing = false; updatePlay();
  for (const r of st.pivots.values()) r.pivot.rotation.z = -r.rest * DEG;
  if (renderer) renderer.render(scene, camera);
}
function togglePlay() {
  if (st.playing) { st.playing = false; updatePlay(); return; }
  if (!currentMove() || currentMove().poses.length < 2) return;
  st.playing = true; st.t0 = performance.now(); updatePlay();
}

export function showScreen(name) {
  const arena = name === 'arena';
  $('#workspace').hidden = arena;
  $('#promptbar').hidden = arena;
  $('#arena').hidden = !arena;
  for (const b of document.querySelectorAll('[data-screen]')) {
    const on = b.dataset.screen === name;
    b.classList.toggle('is-on', on); b.setAttribute('aria-selected', String(on));
  }
  if (arena) { start(); buildRig(); refreshFighters(); }
  else { stopMatch(false); stop(); }
}

export function initArena() {
  host = $('#arenaStage'); note = $('#arenaNote');
  try {
    renderer = new THREE.WebGLRenderer({ antialias: true });
  } catch (err) {
    say('WebGL is not available in this browser.');
    return;
  }
  renderer.setPixelRatio(window.devicePixelRatio || 1);
  renderer.setClearColor(0x14161a, 1);
  renderer.domElement.className = 'arena-canvas';
  host.append(renderer.domElement);
  scene = new THREE.Scene();
  camera = new THREE.OrthographicCamera(-1, 1, 1, -1, 0.1, 1000);
  new ResizeObserver(() => { fit(); }).observe(host);

  const sel = $('#arenaView');
  sel.replaceChildren(...VIEWS.map(v => {
    const o = document.createElement('option'); o.value = v; o.textContent = v[0].toUpperCase() + v.slice(1); return o;
  }));
  sel.value = st.view;
  sel.addEventListener('change', e => { st.view = e.target.value; stop(); buildRig(); });
  $('#arenaMove').addEventListener('change', e => { st.move = e.target.value; st.playing = false; updatePlay(); });
  $('#arenaPlay').addEventListener('click', togglePlay);
  $('#arenaRest').addEventListener('click', stop);
  $('#fightStart').addEventListener('click', () => (st.match ? stopMatch(true) : startMatch()));
  window.addEventListener('librarychange', () => refreshFighters());
  for (const b of document.querySelectorAll('[data-screen]')) {
    b.addEventListener('click', () => showScreen(b.dataset.screen));
  }
}

// Test hook: current rig state, read-only.
export const arenaState = () => ({
  view: st.view,
  pivots: [...st.pivots.entries()].map(([id, r]) => ({ id, deg: Math.round(-r.pivot.rotation.z / DEG * 10) / 10 })),
  playing: st.playing,
  move: st.move,
  match: st.match ? { status: st.match.match.status, hits: st.match.match.hits, detached: st.match.match.detached, winner: st.match.match.winner } : null,
});
