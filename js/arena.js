/* arena.js — side-on arena (Three.js, vendored). Shows one beast from a chosen side.
   The body is the side image as a flat plane. Each attached part hangs under a pivot
   at its socket, so rotating the pivot swings the part about its joint. Moves built
   in the Build panel play back through the same keyframe sampling.
   Parts on other sides are ignored in this first slice. */
import * as THREE from './vendor/three/three.module.js';
import { $, el } from './util.js';
import { storage } from './storage.js';
import { viewports } from './viewports.js';
import { sockets } from './sockets.js';
import { assembly } from './assembly.js';
import { samplePose, sampleBodyPose, BODY_DEFAULTS, POSE_SEGMENT_MS } from './poses.js';
import { loadTestModel, fitModelForArena, disposeGlb, selectModel, populateModelSelect } from './model-preview.js';
import { buildMatch } from './arena/match.js';
import { createEconomy, claimDaily, levelForXp, maxWager, validateWager, addXp, settleWager, XP_REWARDS } from './arena/economy.js';

const DEG = Math.PI / 180;
const VIEWS = ['left', 'right', 'front', 'back'];
const loader = new THREE.TextureLoader();
const say = msg => { if (note) note.textContent = msg; };
const texture = dataUrl => loader.loadAsync(dataUrl).then(t => { t.colorSpace = THREE.SRGBColorSpace; return t; });
const plane = (tex, w, h, x, y, z) => {
  const m = new THREE.Mesh(new THREE.PlaneGeometry(w, h), new THREE.MeshBasicMaterial({ map: tex, transparent: true }));
  m.position.set(x, y, z); return m;
};
const currentMove = () => st.snap?.moves?.find(m => m.id === st.move) || null;
const pick = { ids: [] };   // the player's ordered picks for the current round
const st = { view: 'left', move: '', playing: false, t0: 0, raf: 0, snap: null, pivots: new Map(), token: 0, match: null, matchBusy: false, lastKey: '', bodyRoot: null, model3D: false, frame: null };
let wallet = createEconomy(), economyReady = false;
let activeBeast = null, activeStake = 0, settled = false, settlementPromise = null, resultText = '';
let renderer = null, scene, camera, host, note, rig = null, bodyW = 0, bodyH = 0;
let recorder = null, captureStream = null, recordingChunks = [], recordSaving = false;

const localDate = () => {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
};
const beastXp = rec => Math.max(0, Number(rec?.xp) || 0);
const beastLevel = rec => levelForXp(beastXp(rec));
async function persistWallet() {
  await storage.put('session', { id: 'economy', tokens: wallet.tokens, streak: wallet.streak, lastClaim: wallet.lastClaim });
}
async function loadEconomy() {
  const saved = await storage.get('session', 'economy');
  wallet = saved ? { ...createEconomy(), ...saved, xp: 0 } : createEconomy();
  if (!saved) await persistWallet();
  economyReady = true;
  await updateEconomyUI();
}
async function updateEconomyUI() {
  const balance = $('#tokenBalance');
  if (balance) balance.textContent = `Tokens: ${wallet.tokens}`;
  const todayClaimed = wallet.lastClaim === localDate();
  const claim = $('#dailyClaim');
  if (claim) {
    claim.disabled = !economyReady || todayClaimed;
    claim.textContent = todayClaimed ? `Claimed · streak ${wallet.streak}d` : 'Claim daily +20';
  }
  const beasts = await libraryBeasts();
  const selected = beasts.find(r => r.id === $('#fightA')?.value);
  const level = beastLevel(selected);
  const label = $('#beastLevelLabel');
  if (label) label.textContent = selected ? `Lv ${level} · ${beastXp(selected)} XP` : '';
  const limit = $('#wagerLimit');
  if (limit) limit.textContent = selected ? `Max ${maxWager(level)}` : '';
  const input = $('#fightWager');
  if (input) input.max = String(maxWager(level));
  const start = $('#fightStart');
  if (start) {
    if (st.match) start.disabled = st.match.match.status === 'over' && !settled;
    else start.disabled = st.matchBusy || !selected || beasts.length < 2 || wallet.tokens <= 0 || !!validateWager(Number(input?.value), level, wallet.tokens);
  }
}
async function dailyClaim() {
  const result = claimDaily(wallet, localDate());
  if (!result.claimed) return;
  wallet = result.state;
  await persistWallet();
  await updateEconomyUI();
  say(`Daily claim: +${result.awarded} tokens${result.bonus ? ` (includes +${result.bonus} streak bonus)` : ''} · ${result.streak}-day streak`);
}
function showWagerError(code) {
  const messages = {
    invalid_stake: 'Enter a whole-number wager of at least 1 token.',
    exceeds_cap: 'That wager exceeds this beast level’s limit.',
    insufficient_funds: 'Not enough tokens for that wager.',
  };
  if (code) say(messages[code] || 'Wager unavailable.');
}


function clearRig() {
  if (!rig) return;
  disposeGlb(rig);
  scene.remove(rig); rig = null; st.bodyRoot = null; st.model3D = false; st.pivots = new Map(); st.frame = null;
}

/* Camera frame: the posed envelope when a rig is built (body box united with every
   part's bounds over the rest pose and every move), else the body image box. */
function fit() {
  if (!renderer || !host || !bodyW) return;
  const w = host.clientWidth || 1, h = host.clientHeight || 1;
  renderer.setSize(w, h, false);
  const box = st.frame || { minX: 0, minY: -bodyH, maxX: bodyW, maxY: 0 };
  const cx = (box.minX + box.maxX) / 2, cy = (box.minY + box.maxY) / 2;
  const bw = box.maxX - box.minX, bh = box.maxY - box.minY;
  const pad = 1.2;
  let halfH = (bh * pad) / 2, halfW = halfH * (w / h);
  if (halfW < (bw * pad) / 2) { halfW = (bw * pad) / 2; halfH = halfW * (h / w); }
  camera.left = -halfW; camera.right = halfW; camera.top = halfH; camera.bottom = -halfH;
  camera.position.set(cx, cy, Math.max(bw, bh) * 3);
  camera.lookAt(cx, cy, 0);
  camera.far = Math.max(1000, Math.max(bw, bh) * 8);
  camera.updateProjectionMatrix();
}

/* Apply one frame of posing: body channels, then every pivot. Playback and the
   envelope sampler both use this, so the measured bounds match what plays. */
function setRigFrame(live, body) {
  if (st.bodyRoot) {
    st.bodyRoot.position.set(bodyW / 2 + body.lunge * bodyW * 0.35, -bodyH / 2, 0);
    st.bodyRoot.rotation.set(0, body.turn * DEG, body.lean * DEG, 'YXZ');
  }
  for (const [id, r] of st.pivots) {
    const deg = live && id in live ? live[id] : r.rest;
    r.pivot.rotation.z = -deg * DEG; // image y points down, so the world rotation is negated
  }
}

const ENVELOPE_STEP_MS = 40;
/* Union of the body and all parts over the rest pose and every playable move,
   sampled along each loop so no in-between pose leaves the frame. */
function postureEnvelope(moves) {
  const box = new THREE.Box3(new THREE.Vector3(0, -bodyH, -1), new THREE.Vector3(bodyW, 0, 1));
  const sample = (live, body) => {
    setRigFrame(live, body);
    st.bodyRoot.updateMatrixWorld(true);
    box.union(new THREE.Box3().setFromObject(st.bodyRoot, !st.model3D));
  };
  sample(null, BODY_DEFAULTS);
  for (const m of moves || []) {
    if (!m.poses || m.poses.length < 2) continue;
    const period = m.poses.length * POSE_SEGMENT_MS;
    for (let t = 0; t < period; t += ENVELOPE_STEP_MS) sample(samplePose(m.poses, t), sampleBodyPose(m.poses, t));
  }
  setRigFrame(null, BODY_DEFAULTS);
  st.frame = { minX: box.min.x, minY: box.min.y, maxX: box.max.x, maxY: box.max.y };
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

// True when following parent links from `a` loops back or runs too deep.
// Such links fall back to the flat socket placement instead of nesting.
function linkCycles(a, byId) {
  const seen = new Set([a.id]);
  let cur = a;
  while (cur.parent && cur.parent.id) {
    const next = byId.get(cur.parent.id);
    if (!next || seen.has(next.id) || seen.size > 8) return true;
    seen.add(next.id);
    cur = next;
  }
  return false;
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
  const bodyRoot = new THREE.Group();
  bodyRoot.position.set(bodyW / 2, -bodyH / 2, 0);
  next.add(bodyRoot);
  scene.add(next); rig = next; st.bodyRoot = bodyRoot;

  let modelError = '';
  if ($('#arena3DBody')?.checked) {
    try {
      const model = await loadTestModel();
      if (token !== st.token) { disposeGlb(model); bodyTex.dispose(); return; }
      const yaws = { left: -Math.PI / 2, right: Math.PI / 2, front: 0, back: Math.PI };
      bodyRoot.add(fitModelForArena(model, bodyW, bodyH, yaws[v] ?? Math.PI / 2));
      bodyTex.dispose();
      st.model3D = true;
    } catch (error) {
      modelError = error.message;
      bodyRoot.add(plane(bodyTex, bodyW, bodyH, 0, 0, 0));
    }
  } else bodyRoot.add(plane(bodyTex, bodyW, bodyH, 0, 0, 0));

  const floor = new THREE.Mesh(new THREE.PlaneGeometry(bodyW * 3, Math.max(bodyH * 0.02, 4)), new THREE.MeshBasicMaterial({ color: 0x2a2e36 }));
  floor.position.set(bodyW / 2, -bodyH - 2, -1); next.add(floor);

  // Two passes: create every pivot first, then nest linked children inside
  // their parent pivot so the scene graph carries the parent rotation down.
  const socks = sockets.list(v), items = snap.attached?.[v] || [];
  const byId = new Map(items.map(x => [x.id, x]));
  const made = [];
  for (const [i, a] of items.entries()) {
    const s = socks.find(x => x.id === a.socketId); if (!s) continue;
    const tex = await texture(a.part.dataUrl);
    if (token !== st.token) { tex.dispose(); return; }
    const j = a.part.joint, pivot = new THREE.Group();
    pivot.add(plane(tex, a.part.width, a.part.height, a.part.width / 2 - j.x, -(a.part.height / 2 - j.y), 0));
    st.pivots.set(a.id, { pivot, rest: a.angle || 0 });
    made.push({ a, s, i, pivot });
  }
  for (const { a, s, i, pivot } of made) {
    pivot.position.z = 1 + i * 0.01;
    const link = a.parent && a.parent.id ? byId.get(a.parent.id) : null;
    const parentRec = link && !linkCycles(a, byId) ? st.pivots.get(link.id) : null;
    if (parentRec) {
      // Parent pivot origin == parent joint, so the anchor is local to it.
      const pj = link.part.joint;
      pivot.position.set(a.parent.x - pj.x, pj.y - a.parent.y, pivot.position.z);
      parentRec.pivot.add(pivot);
    } else {
      pivot.position.set(s.x - bodyW / 2, -s.y + bodyH / 2, pivot.position.z);
      bodyRoot.add(pivot);
    }
  }
  const parts = items.length ? `${items.length} part${items.length === 1 ? '' : 's'}` : 'no parts attached';
  const moveHint = (snap.moves || []).length ? '' : ' · no moves yet: add poses in Build (Moves)';
  say(`${st.model3D ? '3D test body' : modelError ? '2D fallback' : '2D body'} · ${v} side · ${parts}${moveHint}${modelError ? ` · ${modelError}` : ''}`);
  postureEnvelope(snap.moves);
  fit();
}

function frame(now) {
  st.raf = requestAnimationFrame(frame);
  if (st.match) {
    const m = st.match.match;
    const key = `${m.status}:${m.phase}:${m.round}`;
    if (key !== st.lastKey) {
      st.lastKey = key;
      if (m.phase === 'pick') pick.ids = [];
      renderPick();
    }
    say(`${m.tick(now)}${resultText ? ` · ${resultText}` : ''}`);
  if (m.status === 'over') {
      $('#fightStart').textContent = settled ? 'New match' : 'Settling…';
      $('#fightStart').disabled = !settled;
      if (!settled) settleCurrentMatch();
    }
    updateRecordControl();
    renderer.render(scene, camera);
    return;
  }
  const m = currentMove();
  const live = st.playing && m && m.poses.length >= 2 ? samplePose(m.poses, now - st.t0) : null;
  const body = st.playing && m && m.poses.length >= 2 ? sampleBodyPose(m.poses, now - st.t0) : BODY_DEFAULTS;
  setRigFrame(live, body);
  renderer.render(scene, camera);
}

/* ---- NPC match: round picks for the player's beast (Left), NPC picks its own ---- */
function renderPick() {
  const host = $('#matchPick');
  if (!host) return;
  const m = st.match?.match;
  if (!m || m.status !== 'running') { host.hidden = true; host.replaceChildren(); return; }
  host.hidden = false;
  if (m.phase !== 'pick') {
    host.replaceChildren(el('div', { class: 'mp-row' },
      el('span', { class: 'muted small', text: `Round ${m.round} of ${m.maxRounds} in progress.` })));
    return;
  }
  const moves = m.A.moves, pool = new Set(m.A.pool);
  const nameOf = id => moves.find(x => x.id === id)?.name || id;
  const poolBox = mv => {
    const cb = el('input', { type: 'checkbox', onchange: e => {
      const next = new Set(m.A.pool);
      if (e.target.checked) next.add(mv.id); else next.delete(mv.id);
      m.setPool([...next]);
      pick.ids = pick.ids.filter(id => next.has(id));
      renderPick();
    } });
    cb.checked = pool.has(mv.id);
    return el('label', { class: 'mp-chip' }, cb, el('span', { text: mv.name }));
  };
  host.replaceChildren(
    el('div', { class: 'mp-row' },
      el('span', { class: 'tp-label', text: 'Pool' }),
      ...moves.map(poolBox)),
    el('div', { class: 'mp-row' },
      el('span', { class: 'tp-label', text: `Round ${m.round} order` }),
      ...(pick.ids.length
        ? pick.ids.map((id, i) => el('button', { class: 'btn tiny', type: 'button', title: 'Remove from order',
            text: `${i + 1}. ${nameOf(id)} ×`, onclick: () => { pick.ids.splice(i, 1); renderPick(); } }))
        : [el('span', { class: 'muted small', text: 'Click moves below, in the order they should play.' })])),
    el('div', { class: 'mp-row' },
      ...moves.filter(mv => pool.has(mv.id)).map(mv => el('button', {
        class: 'btn tiny', type: 'button', text: `+ ${mv.name}`,
        disabled: pick.ids.length >= 3 || pick.ids.includes(mv.id),
        onclick: () => { pick.ids.push(mv.id); renderPick(); },
      }))),
    el('div', { class: 'mp-row' },
      el('button', { class: 'btn tiny', type: 'button', text: 'Clear order', disabled: !pick.ids.length,
        onclick: () => { pick.ids = []; renderPick(); } }),
      el('span', { class: 'grow' }),
      el('button', { class: 'btn tiny', type: 'button', text: 'Lock in round', disabled: !pick.ids.length,
        onclick: () => { if (m.lock(pick.ids)) { pick.ids = []; renderPick(); } } })));
}

/* ---- NPC match: two library beasts; the Left beast is yours, the Right beast is the NPC ---- */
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
  await updateEconomyUI();
}

async function startMatch() {
  if (st.matchBusy || !renderer || st.match) return;
  st.matchBusy = true;
  let stakeDebited = false;
  try {
    const beasts = await libraryBeasts();
    const ra = beasts.find(r => r.id === $('#fightA').value), rb = beasts.find(r => r.id === $('#fightB').value);
    if (!ra || !rb) { say('Pick two beasts from the Library.'); return; }
    const level = beastLevel(ra), stake = Number($('#fightWager').value);
    const wagerError = validateWager(stake, level, wallet.tokens);
    if (wagerError) { showWagerError(wagerError); await updateEconomyUI(); return; }
    activeBeast = ra;
    activeStake = stake;
    settled = false;
    resultText = '';
    await updateEconomyUI();
    say(`Wager locked: ${stake} tokens · loading beasts…`);
    clearRig();
    const recordStatus = $('#arenaRecordStatus');
    if (recordStatus) { recordStatus.textContent = ''; delete recordStatus.dataset.keep; }
    const built = await buildMatch(scene, ra.beast, rb.beast, ra.name, rb.name, $('#fightLevel').value, $('#arena3DBody').checked);
    if (built.error) {
      activeBeast = null; activeStake = 0; say(built.error); return;
    }
    wallet = { ...wallet, tokens: wallet.tokens - stake };
    stakeDebited = true;
    await persistWallet();
    st.match = built;
    $('#arena3DBody').disabled = true;
    $('#arena3DModel').disabled = true;
    bodyW = built.match.width; bodyH = built.match.height;
    st.frame = null;   // match rigs are framed on the body box; no posed envelope yet
    fit();
    $('#fightStart').textContent = 'Stop match';
    renderPick();
    updateRecordControl();
  } catch (err) {
    if (!st.match) {
      if (stakeDebited) {
        wallet = { ...wallet, tokens: wallet.tokens + activeStake };
        await persistWallet();
      }
      activeBeast = null; activeStake = 0;
    }
    say(`Match could not start: ${err.message}`);
  } finally {
    st.matchBusy = false;
    await updateEconomyUI();
  }
}

async function settleCurrentMatch() {
  if (!st.match || st.match.match.status !== 'over' || settled || !activeBeast) return;
  settled = true;
  settlementPromise = (async () => {
    const m = st.match.match;
    const playerBeast = activeBeast, stake = activeStake;
    const outcome = m.winner === 'a' ? 'win' : m.winner === 'draw' ? 'draw' : 'loss';
    const xpBefore = beastXp(playerBeast);
    const xpAfter = addXp({ xp: xpBefore }, outcome).xp;
    const { returned, net } = settleWager(stake, beastLevel(playerBeast), outcome);
    wallet = { ...wallet, tokens: wallet.tokens + returned };
    const latest = await storage.get('library', playerBeast.id) || playerBeast;
    const updated = { ...latest, xp: xpAfter };
    await storage.put('library', updated);
    if (activeBeast?.id === playerBeast.id) activeBeast = updated;
    await persistWallet();
    const gainedLevel = beastLevel(updated) > beastLevel({ xp: xpBefore });
    const payout = outcome === 'win' ? `Wager won: +${net} profit (${returned} returned)`
      : outcome === 'draw' ? `Draw: ${returned} wager returned`
        : `Wager lost: −${stake} tokens`;
    resultText = `${payout} · +${XP_REWARDS[outcome]} XP${gainedLevel ? ` · Level up! Now level ${beastLevel(updated)}` : ''}`;
    say(resultText);
    activeStake = 0;
    window.dispatchEvent(new Event('librarychange'));
    await updateEconomyUI();
  })().catch(err => {
    say(`Could not save fight rewards: ${err.message}`);
  });
  return settlementPromise;
}

async function stopMatch(rebuild) {
  if (!st.match) return;
  if (st.match.match.status === 'over' && settlementPromise) await settlementPromise;
  if (recorder?.state === 'recording') stopRecording();
  const userStopped = st.match.match.status === 'running';
  if (userStopped && activeStake && !settled) {
    wallet = { ...wallet, tokens: wallet.tokens + activeStake };
    await persistWallet();
    say(`Match stopped · ${activeStake} token wager refunded.`);
  }
  st.match.match.dispose();
  st.match = null;
  $('#arena3DBody').disabled = false;
  $('#arena3DModel').disabled = false;
  activeStake = 0; activeBeast = null; settled = false;
  $('#fightStart').textContent = 'Start match';
  st.lastKey = '';
  renderPick();
  updateRecordControl();
  if (rebuild) buildRig();
}

function start() { if (renderer && !st.raf) st.raf = requestAnimationFrame(frame); }
function recordingMimeType() {
  if (!window.MediaRecorder?.isTypeSupported) return '';
  return ['video/webm;codecs=vp9', 'video/webm;codecs=vp8', 'video/webm']
    .find(type => MediaRecorder.isTypeSupported(type)) || '';
}
function recordingSupported() {
  return !!(recordingMimeType() && renderer?.domElement?.captureStream);
}
function updateRecordControl() {
  const btn = $('#arenaRecord');
  if (!btn) return;
  const live = recorder?.state === 'recording';
  const saving = recordSaving;
  btn.disabled = saving || (!live && (!recordingSupported() || !st.match || st.match.match.status !== 'running'));
  btn.textContent = saving ? 'Saving…' : live ? 'Stop & save' : 'Record fight';
  btn.setAttribute('aria-pressed', String(live));
  btn.classList.toggle('is-recording', live);
  btn.title = recordingSupported() ? 'Record the arena and save a WebM video' : 'WebM recording is not supported in this browser';
}
function startRecording() {
  if (!recordingSupported() || !st.match || st.match.match.status !== 'running') return;
  try {
    captureStream = renderer.domElement.captureStream(30);
    recordingChunks = [];
    const types = ['video/webm;codecs=vp9', 'video/webm;codecs=vp8', 'video/webm'];
    const mimeType = types.find(t => MediaRecorder.isTypeSupported(t));
    recorder = mimeType ? new MediaRecorder(captureStream, { mimeType }) : new MediaRecorder(captureStream);
    recorder.addEventListener('dataavailable', e => { if (e.data?.size) recordingChunks.push(e.data); });
    recorder.addEventListener('stop', () => {
      const type = recorder?.mimeType || 'video/webm';
      const blob = new Blob(recordingChunks, { type });
      captureStream?.getTracks().forEach(track => track.stop());
      captureStream = null; recordingChunks = []; recorder = null; recordSaving = false;
      const status = $('#arenaRecordStatus');
      if (blob.size) {
        const url = URL.createObjectURL(blob), a = document.createElement('a');
        const stamp = new Date().toISOString().replace(/[:.]/g, '-');
        a.href = url; a.download = `beast-wars-fight-${stamp}.webm`;
        document.body.append(a); a.click(); a.remove();
        setTimeout(() => URL.revokeObjectURL(url), 30_000);
        if (status) { status.textContent = `Saved WebM · ${(blob.size / 1024 / 1024).toFixed(1)} MB`; status.dataset.keep = '1'; }
      } else if (status) status.textContent = 'Recording was empty';
      updateRecordControl();
    }, { once: true });
    recorder.start(1000);
    const status = $('#arenaRecordStatus');
    if (status) { status.textContent = 'Recording · WebM'; delete status.dataset.keep; }
    updateRecordControl();
  } catch (err) {
    captureStream?.getTracks().forEach(track => track.stop());
    captureStream = null; recorder = null;
    const status = $('#arenaRecordStatus');
    if (status) status.textContent = `Recording unavailable: ${err.message}`;
    updateRecordControl();
  }
}
function stopRecording() {
  if (recorder?.state !== 'recording') return;
  recordSaving = true;
  if ($('#arenaRecordStatus')) $('#arenaRecordStatus').textContent = 'Finalizing WebM…';
  updateRecordControl();
  recorder.stop();
}

function stop() {
  if (st.raf) cancelAnimationFrame(st.raf);
  st.raf = 0; st.playing = false; updatePlay();
  for (const r of st.pivots.values()) r.pivot.rotation.z = -r.rest * DEG;
  if (st.bodyRoot) {
    st.bodyRoot.position.set(bodyW / 2, -bodyH / 2, 0);
    st.bodyRoot.rotation.set(0, 0, 0);
  }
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
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  renderer.domElement.className = 'arena-canvas';
  host.append(renderer.domElement);
  scene = new THREE.Scene();
  scene.add(new THREE.HemisphereLight(0xe8efff, 0x43443e, 1.8));
  const arenaKey = new THREE.DirectionalLight(0xffedcf, 2.2);
  arenaKey.position.set(-3, 7, 9);
  scene.add(arenaKey);
  camera = new THREE.OrthographicCamera(-1, 1, 1, -1, 0.1, 1000);
  let resizeFrame = 0;
  const resizeObserver = new ResizeObserver(() => {
    if (resizeFrame) return;
    resizeFrame = requestAnimationFrame(() => { resizeFrame = 0; fit(); });
  });
  resizeObserver.observe(host);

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
  const modelSelect = $('#arena3DModel');
  populateModelSelect(modelSelect);
  modelSelect.addEventListener('change', () => selectModel(modelSelect.value));
  window.addEventListener('modelselectionchange', async () => {
    await populateModelSelect(modelSelect);
    if (!st.match) buildRig();
  });
  window.addEventListener('librarychange', () => { refreshFighters(); populateModelSelect(modelSelect); });
  $('#arena3DBody').addEventListener('change', () => { st.playing = false; updatePlay(); buildRig(); });
  $('#dailyClaim').addEventListener('click', dailyClaim);
  $('#fightA').addEventListener('change', updateEconomyUI);
  $('#fightWager').addEventListener('input', updateEconomyUI);
  $('#fightLevel').addEventListener('change', updateEconomyUI);
  loadEconomy();
  $('#arenaRecord').addEventListener('click', () => {
    if (recorder?.state === 'recording') stopRecording();
    else startRecording();
  });
  updateRecordControl();
  for (const b of document.querySelectorAll('[data-screen]')) {
    b.addEventListener('click', () => showScreen(b.dataset.screen));
  }
}

// Test hook: render the current frame and read it back in the same task
// (the renderer does not keep its drawing buffer).
export const arenaSnapshot = () => {
  if (!renderer || !scene || !camera) return null;
  renderer.render(scene, camera);
  return renderer.domElement.toDataURL('image/png');
};

// Test hook: sweep a move's playback. Each step uses the same samplePose /
// sampleBodyPose / setRigFrame path as frame(). Returns, per step, the world-space
// bounds of every visible part and body plane (corners of each mesh, precise), plus
// the camera frustum in world space. The floor (rig root, not bodyRoot) is excluded.
export const arenaSweep = (moveId, stepMs = 20) => {
  const m = st.snap?.moves?.find(x => x.id === moveId);
  if (!m || !rig || !st.bodyRoot || !camera || m.poses.length < 2) return null;
  const period = m.poses.length * POSE_SEGMENT_MS;
  const samples = [];
  const corner = new THREE.Vector3();
  for (let t = 0; t <= period; t += stepMs) {
    setRigFrame(samplePose(m.poses, t), sampleBodyPose(m.poses, t));
    rig.updateMatrixWorld(true);
    const box = new THREE.Box3();
    st.bodyRoot.traverse(o => {
      if (!o.isMesh || !o.geometry) return;
      o.geometry.computeBoundingBox();
      const b = o.geometry.boundingBox;
      for (const x of [b.min.x, b.max.x]) for (const y of [b.min.y, b.max.y]) {
        box.expandByPoint(corner.set(x, y, 0).applyMatrix4(o.matrixWorld));
      }
    });
    samples.push({ t, minX: box.min.x, minY: box.min.y, maxX: box.max.x, maxY: box.max.y });
  }
  setRigFrame(null, BODY_DEFAULTS); rig.updateMatrixWorld(true);
  const cx = camera.position.x, cy = camera.position.y;
  return { period, stepMs, camera: { left: cx + camera.left, right: cx + camera.right, bottom: cy + camera.bottom, top: cy + camera.top }, samples };
};

// Test hook: current rig state, read-only.
export const arenaState = () => ({
  view: st.view,
  camera: camera ? { left: camera.left, right: camera.right, top: camera.top, bottom: camera.bottom, x: camera.position.x, y: camera.position.y, z: camera.position.z, near: camera.near, far: camera.far } : null,
  bounds: { bodyW, bodyH },
  frame: st.frame,
  pivots: (() => { rig?.updateMatrixWorld(true); return [...st.pivots.entries()]; })().map(([id, r]) => {
    const wp = r.pivot.getWorldPosition(new THREE.Vector3());
    const up = r.pivot.parent;
    const parentEntry = [...st.pivots.entries()].find(([, p]) => p.pivot === up);
    const me = r.pivot.matrixWorld.elements;
    return {
      id,
      deg: Math.round(-r.pivot.rotation.z / DEG * 10) / 10,
      worldDeg: Math.round(-Math.atan2(me[1], me[0]) / DEG * 10) / 10,
      parent: parentEntry ? parentEntry[0] : null,
      world: { x: Math.round(wp.x * 10) / 10, y: Math.round(wp.y * 10) / 10 },
    };
  }),
  playing: st.playing,
  move: st.move,
  economy: { tokens: wallet.tokens, streak: wallet.streak, lastClaim: wallet.lastClaim },
  match: st.match ? {
    status: st.match.match.status, phase: st.match.match.phase, round: st.match.match.round, maxRounds: st.match.match.maxRounds,
    difficulty: st.match.match.difficulty,
    recording: recorder?.state === 'recording',
    pool: st.match.match.A.pool.slice(), hits: st.match.match.hits, detached: st.match.match.detached, winner: st.match.match.winner,
  } : null,
});
