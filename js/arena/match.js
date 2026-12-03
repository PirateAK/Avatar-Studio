/* match.js — NPC-style auto match between two beasts from the Library.
   Both beasts run their moves on a loop with no player input. Each frame the attacking
   parts (those swinging in the current move) are checked against the opponent's parts.
   Rules live in rules.js. Rendering uses the arena's Three.js scene. */
import * as THREE from '../vendor/three/three.module.js';
import { samplePose, POSE_SEGMENT_MS } from '../poses.js';
import * as R from './rules.js';

const DEG = Math.PI / 180;
const CYCLES_PER_MOVE = 2;          // each move loops this many times before the next one starts
export const MATCH_LIMIT_MS = 60000;
const loader = new THREE.TextureLoader();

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
async function buildFighter({ beast, name, side, mirror, offsetX, maxH, scene }) {
  const rec = beast.views?.[side];
  const bodyTex = await texture(rec.dataUrl);
  const w = bodyTex.image.width, h = bodyTex.image.height;
  const group = new THREE.Group();
  group.position.set(mirror ? offsetX + w : offsetX, -(maxH - h), 0);
  group.scale.x = mirror ? -1 : 1;
  group.add(plane(bodyTex, w, h, w / 2, -h / 2, 0));
  scene.add(group);

  const socks = beast.sockets?.[side] || [];
  const attached = (beast.assembly?.attached?.[side] || []).filter(a => socks.some(s => s.id === a.socketId));
  const rig = new Map();
  for (const [i, a] of attached.entries()) {
    const s = socks.find(x => x.id === a.socketId);
    const tex = await texture(a.part.dataUrl);
    const j = a.part.joint, pivot = new THREE.Group();
    pivot.position.set(s.x, -s.y, 1 + i * 0.01);
    const mesh = plane(tex, a.part.width, a.part.height, a.part.width / 2 - j.x, -(a.part.height / 2 - j.y), 0);
    pivot.add(mesh);
    group.add(pivot);
    rig.set(a.id, { pivot, mesh, rest: a.angle || 0 });
  }

  const moves = (beast.assembly?.moves || []).filter(m => m.poses?.length >= 2);
  return {
    name, group, rig, w, h,
    fighter: R.makeFighter(attached),
    moves, moveIdx: -1, moveStart: 0, current: null, attacking: new Set(),
  };
}

function detach(F, id) {
  const r = F.rig.get(id);
  if (!r) return;
  F.group.remove(r.pivot);
  r.mesh.geometry.dispose(); r.mesh.material.map?.dispose(); r.mesh.material.dispose();
  F.rig.delete(id);
}

function advance(F, now) {
  if (!F.moves.length) return;
  const cycle = m => m.poses.length * POSE_SEGMENT_MS * CYCLES_PER_MOVE;
  if (F.current && now - F.moveStart < cycle(F.current)) return;
  F.moveIdx = (F.moveIdx + 1) % F.moves.length;
  F.current = F.moves[F.moveIdx];
  F.moveStart = now;
  F.attacking = R.attackingIds(F.current.poses);
}

function applyPose(F, now) {
  const angles = F.current ? samplePose(F.current.poses, now - F.moveStart) : null;
  for (const [id, r] of F.rig) {
    const deg = angles && id in angles ? angles[id] : r.rest;
    r.pivot.rotation.z = -deg * DEG;
  }
}

/** Build both fighters. Returns null with a reason when a beast cannot fight. */
export async function buildMatch(scene, beastA, beastB, nameA = 'Beast A', nameB = 'Beast B') {
  const sideA = beastA.views?.right ? 'right' : beastA.views?.left ? 'left' : null;
  const sideB = beastB.views?.left ? 'left' : beastB.views?.right ? 'right' : null;
  if (!sideA || !sideB) return { error: 'Both beasts need a Left or Right side filled.' };
  if (!(beastA.assembly?.attached?.[sideA]?.length) || !(beastB.assembly?.attached?.[sideB]?.length)) {
    return { error: 'Both beasts need at least one attached part on that side.' };
  }

  // measure the heights first so both fighters share a ground line
  const measure = async rec => (await texture(rec.dataUrl)).image.height;
  const maxH = Math.max(await measure(beastA.views[sideA]), await measure(beastB.views[sideB]));

  const gap = Math.max(maxH * 0.3, 20);
  const A = await buildFighter({ beast: beastA, name: nameA, side: sideA, mirror: sideA === 'left', offsetX: 0, maxH, scene });
  const offsetB = A.w + gap;
  const B = await buildFighter({ beast: beastB, name: nameB, side: sideB, mirror: sideB === 'right', offsetX: offsetB, maxH, scene });
  const width = offsetB + B.w;

  const floor = new THREE.Mesh(new THREE.PlaneGeometry(width * 1.2, Math.max(maxH * 0.02, 4)),
    new THREE.MeshBasicMaterial({ color: 0x2a2e36 }));
  floor.position.set(width / 2, -maxH - 2, -1);
  scene.add(floor);

  const cooldowns = new Map();
  let t0 = null;
  const match = {
    A, B, width, height: maxH, status: 'running', winner: null, reason: '', hits: 0, detached: 0,
    /** advance one frame. Returns the status line for the note. */
    tick(now) {
      if (match.status !== 'running') return match.reason;
      if (t0 === null) t0 = now;
      const elapsed = now - t0;
      for (const F of [A, B]) { advance(F, elapsed); applyPose(F, elapsed); }
      scene.updateMatrixWorld(true);
      hitCheck(elapsed);
      const lostA = R.isLost(A.fighter), lostB = R.isLost(B.fighter);
      if (lostA || lostB) {
        match.status = 'over';
        match.winner = lostA && lostB ? 'draw' : lostA ? 'b' : 'a';
        match.reason = `${match.winner === 'draw' ? 'Draw' : (match.winner === 'a' ? A.name : B.name) + ' wins'} · ${match.hits} ${match.hits === 1 ? 'hit' : 'hits'}, ${match.detached} ${match.detached === 1 ? 'part' : 'parts'} detached`;
      } else if (elapsed >= MATCH_LIMIT_MS) {
        match.status = 'over';
        match.winner = R.timeoutResult(A.fighter, B.fighter);
        match.reason = `Time. ${match.winner === 'draw' ? 'Draw' : (match.winner === 'a' ? A.name : B.name) + ' wins on parts left'}`;
      } else {
        match.reason = `${A.name} ${R.remainingParts(A.fighter)} parts · ${B.name} ${R.remainingParts(B.fighter)} parts · ${Math.ceil((MATCH_LIMIT_MS - elapsed) / 1000)}s`;
      }
      return match.reason;
    },
    dispose() {
      scene.remove(A.group, B.group, floor);
      for (const F of [A, B]) {
        F.group.traverse(o => { o.geometry?.dispose(); o.material?.map?.dispose(); o.material?.dispose(); });
      }
      floor.geometry.dispose(); floor.material.dispose();
    },
  };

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
