/* match.js — NPC-style auto match between two beasts from the Library.
   Both beasts run their moves on a loop with no player input. Each frame the attacking
   parts (those swinging in the current move) are checked against the opponent's parts.
   Rules live in rules.js. Rendering uses the arena's Three.js scene. */
import * as THREE from '../vendor/three/three.module.js';
import { samplePose, sampleBodyPose, BODY_DEFAULTS, POSE_SEGMENT_MS } from '../poses.js';
import { loadTestModel, fitModelForArena, disposeGlb } from '../model-preview.js';
import * as R from './rules.js';

const DEG = Math.PI / 180;
const CYCLES_PER_MOVE = 2;          // each move loops this many times within a round
const loader = new THREE.TextureLoader();

const cycleMs = m => m.poses.length * POSE_SEGMENT_MS * CYCLES_PER_MOVE;

const texture = dataUrl => loader.loadAsync(dataUrl).then(t => { t.colorSpace = THREE.SRGBColorSpace; return t; });
const plane = (tex, w, h, x, y, z) => {
  const m = new THREE.Mesh(new THREE.PlaneGeometry(w, h),
    new THREE.MeshBasicMaterial({ map: tex, transparent: true, side: THREE.DoubleSide }));
  m.position.set(x, y, z); return m;
};
const boxOf = mesh => {
  const b = new THREE.Box3().setFromObject(mesh);
  return { minX: b.min.x, maxX: b.max.x, minY: b.min.y, maxY: b.max.y };
};

/* One beast on one side. Right faces +x, left faces -x; the fighter on the left of the
   arena faces right, so a left image is mirrored and a right image is not. */
async function buildFighter({ beast, name, side, mirror, offsetX, maxH, scene, use3D = false, facesRight = true }) {
  const rec = beast.views?.[side];
  const bodyTex = await texture(rec.dataUrl);
  const w = bodyTex.image.width, h = bodyTex.image.height;
  const group = new THREE.Group();
  group.position.set(mirror ? offsetX + w : offsetX, -(maxH - h), 0);
  group.scale.x = mirror ? -1 : 1;
  scene.add(group);

  const motionRoot = new THREE.Group();
  motionRoot.position.set(w / 2, -h / 2, 0);
  group.add(motionRoot);
  let body3D = false;
  if (use3D) {
    try {
      const model = await loadTestModel();
      const yaw = (facesRight ? 1 : -1) * (mirror ? -1 : 1) * Math.PI / 2;
      motionRoot.add(fitModelForArena(model, w, h, yaw));
      bodyTex.dispose();
      body3D = true;
    } catch (error) {
      console.warn(`Falling back to the 2D body for ${name}:`, error);
      motionRoot.add(plane(bodyTex, w, h, 0, 0, 0));
    }
  } else motionRoot.add(plane(bodyTex, w, h, 0, 0, 0));

  const socks = beast.sockets?.[side] || [];
  const attached = (beast.assembly?.attached?.[side] || []).filter(a => socks.some(s => s.id === a.socketId));
  const rig = new Map();
  const overlayZ = Math.max(w, h) * 0.65;
  for (const [i, a] of attached.entries()) {
    const s = socks.find(x => x.id === a.socketId);
    const tex = await texture(a.part.dataUrl);
    const j = a.part.joint, pivot = new THREE.Group();
    pivot.position.set(s.x - w / 2, -s.y + h / 2, overlayZ + i * 0.01);
    const mesh = plane(tex, a.part.width, a.part.height, a.part.width / 2 - j.x, -(a.part.height / 2 - j.y), 0);
    pivot.add(mesh);
    motionRoot.add(pivot);
    rig.set(a.id, { pivot, mesh, rest: a.angle || 0 });
  }

  const moves = (beast.assembly?.moves || []).filter(m => m.poses?.length >= 2);
  return {
    name, group, motionRoot, rig, w, h, body3D, mirror,
    lungeSign: (facesRight ? 1 : -1) * (mirror ? -1 : 1),
    fighter: R.makeFighter(attached),
    moves,
    pool: moves.map(m => m.id),
    queue: [], qi: 0, moveStart: 0, current: null, attacking: new Set(),
  };
}

function detach(F, id) {
  const r = F.rig.get(id);
  if (!r) return;
  F.motionRoot.remove(r.pivot);
  disposeGlb(r.pivot);
  F.rig.delete(id);
}

/* A fighter plays its round queue in order. moveStart is the start time of queue[qi]. */
function setQueue(F, queue, now) {
  F.queue = queue; F.qi = 0; F.moveStart = now;
  F.current = queue[0] || null;
  F.attacking = F.current ? R.attackingIds(F.current.poses) : new Set();
}

function advanceQueue(F, now) {
  while (F.qi < F.queue.length) {
    const m = F.queue[F.qi];
    if (now - F.moveStart < cycleMs(m)) break;
    F.moveStart += cycleMs(m);
    F.qi += 1;
  }
  const next = F.qi < F.queue.length ? F.queue[F.qi] : null;
  if (next !== F.current) {
    F.current = next;
    F.attacking = next ? R.attackingIds(next.poses) : new Set();
  }
}

const roundDone = F => F.qi >= F.queue.length;

function applyPose(F, now) {
  const angles = F.current ? samplePose(F.current.poses, now - F.moveStart) : null;
  const body = F.current ? sampleBodyPose(F.current.poses, now - F.moveStart) : BODY_DEFAULTS;
  for (const [id, r] of F.rig) {
    const deg = angles && id in angles ? angles[id] : r.rest;
    r.pivot.rotation.z = -deg * DEG;
  }
  F.motionRoot.position.set(F.w / 2 + body.lunge * F.w * 0.35 * F.lungeSign, -F.h / 2, 0);
  F.motionRoot.rotation.set(0, F.body3D ? body.turn * DEG * (F.mirror ? -1 : 1) : 0, body.lean * DEG * (F.mirror ? -1 : 1), 'YXZ');
}

/** Build both fighters. Returns null with a reason when a beast cannot fight. */
export async function buildMatch(scene, beastA, beastB, nameA = 'Beast A', nameB = 'Beast B', difficulty = 'standard', useTestBody = false) {
  const level = R.DIFFICULTIES[difficulty] || R.DIFFICULTIES.standard;
  const sideA = beastA.views?.right ? 'right' : beastA.views?.left ? 'left' : null;
  const sideB = beastB.views?.left ? 'left' : beastB.views?.right ? 'right' : null;
  if (!sideA || !sideB) return { error: 'Both beasts need a Left or Right side filled.' };
  if (!(beastA.assembly?.attached?.[sideA]?.length) || !(beastB.assembly?.attached?.[sideB]?.length)) {
    return { error: 'Both beasts need at least one attached part on that side.' };
  }

  // measure the heights first so both fighters share a ground line
  const measure = async rec => { const tex = await texture(rec.dataUrl); const height = tex.image.height; tex.dispose(); return height; };
  const maxH = Math.max(await measure(beastA.views[sideA]), await measure(beastB.views[sideB]));

  const gap = Math.max(maxH * 0.3, 20);
  const A = await buildFighter({ beast: beastA, name: nameA, side: sideA, mirror: sideA === 'left', offsetX: 0, maxH, scene, use3D: useTestBody, facesRight: true });
  const offsetB = A.w + gap;
  const B = await buildFighter({ beast: beastB, name: nameB, side: sideB, mirror: sideB === 'right', offsetX: offsetB, maxH, scene, facesRight: false });
  const width = offsetB + B.w;

  const floor = new THREE.Mesh(new THREE.PlaneGeometry(width * 1.2, Math.max(maxH * 0.02, 4)),
    new THREE.MeshBasicMaterial({ color: 0x2a2e36 }));
  floor.position.set(width / 2, -maxH - 2, -1);
  scene.add(floor);

  const cooldowns = new Map();
  const match = {
    A, B, width, height: maxH, status: 'running', phase: 'pick', round: 1, winner: null, reason: '',
    difficulty: level.label, maxRounds: level.rounds,
    hits: 0, detached: 0, pending: null,
    /** Player's pool: move ids that may be picked. */
    setPool(ids) { A.pool = ids.slice(); },
    /** Player locks in the ordered moves for this round. Starts the round on the next tick. */
    lock(moveIds) {
      if (match.phase !== 'pick' || match.status !== 'running') return false;
      const moves = moveIds.filter(id => A.pool.includes(id))
        .map(id => A.moves.find(m => m.id === id)).filter(Boolean).slice(0, R.ROUND_PICKS);
      if (!moves.length) return false;
      match.pending = moves;
      return true;
    },
    /** advance one frame. Returns the status line for the note. */
    tick(now) {
      if (match.status !== 'running') return match.reason;
      if (match.phase === 'pick') {
        for (const F of [A, B]) applyPose(F, 0);
        if (match.pending) {
          beginRound(now, match.pending);
          match.pending = null;
        }
        match.reason = `Round ${match.round} of ${match.maxRounds} · pick your moves`;
        return match.reason;
      }
      for (const F of [A, B]) { advanceQueue(F, now); applyPose(F, now); }
      scene.updateMatrixWorld(true);
      hitCheck(now);
      const lostA = R.isLost(A.fighter), lostB = R.isLost(B.fighter);
      const summary = () => `${match.hits} ${match.hits === 1 ? 'hit' : 'hits'}, ${match.detached} ${match.detached === 1 ? 'part' : 'parts'} detached`;
      if (lostA || lostB) {
        return endMatch(lostA && lostB ? 'draw' : lostA ? 'b' : 'a', summary());
      }
      if (roundDone(A) && roundDone(B)) {
        if (match.round >= match.maxRounds) {
          return endMatch(R.standingResult(A.fighter, B.fighter), summary(), `after ${match.maxRounds} rounds`);
        }
        match.round += 1;
        match.phase = 'pick';
        match.reason = `Round ${match.round} of ${match.maxRounds} · pick your moves`;
        return match.reason;
      }
      match.reason = `Round ${match.round} · ${A.name} ${R.remainingParts(A.fighter)} parts · ${B.name} ${R.remainingParts(B.fighter)} parts`;
      return match.reason;
    },
    dispose() {
      scene.remove(A.group, B.group, floor);
      for (const F of [A, B]) disposeGlb(F.group);
      floor.geometry.dispose(); floor.material.dispose();
    },
  };

  function beginRound(now, playerMoves) {
    // NPC orders moves from its pool by the difficulty's rule
    const npcPool = B.moves.filter(m => B.pool.includes(m.id));
    const npcMoves = R.pickNpcMoves(npcPool.length ? npcPool : B.moves, level.npcPicks, level.npcRule);
    setQueue(A, playerMoves, now);
    setQueue(B, npcMoves, now);
    match.phase = 'play';
  }

  function endMatch(side, summary, note = '') {
    match.status = 'over';
    match.winner = side;
    const who = side === 'draw' ? 'Draw' : `${side === 'a' ? A.name : B.name} wins`;
    match.reason = `${who}${note ? ` ${note}` : ''} · ${summary}`;
    return match.reason;
  }

  function hitCheck(now) {
    for (const [F, D] of [[A, B], [B, A]]) {
      if (!F.current) continue;
      for (const [aid, ar] of F.rig) {
        if (!F.attacking.has(aid) || !F.fighter.parts.get(aid)) continue;
        if (F.fighter.parts.get(aid).detached) continue;
        const boxA = boxOf(ar.mesh);
        for (const [did, dr] of D.rig) {
          if (D.fighter.parts.get(did)?.detached) continue;
          if (!R.overlaps(boxA, boxOf(dr.mesh))) continue;
          if (!R.canHit(cooldowns, `${aid}>${did}`, now)) continue;
          const result = R.registerHit(D.fighter, did);
          if (result === 'ignored') continue;
          match.hits += 1;
          if (result === 'detached') { match.detached += 1; detach(D, did); }
        }
      }
    }
  }

  return { match };
}
