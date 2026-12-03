/* rules.js — pure match rules for the arena. No DOM, no Three.js; unit-tested in node.
   Hits: a part that moves through a move's keyframes can hit an opponent part whose
   box it overlaps. Each hit removes one from the target's hit count (tier: green 3,
   amber 6, red 10). At zero the part detaches at its socket.
   A beast loses when its core part detaches. A beast with no core flagged loses
   when every attached part is gone. */

export const ROUND_PICKS = 3;       // moves a fighter orders for each round
export const MAX_ROUNDS = 3;        // default match length, or earlier on core loss
// Difficulty sets how many rounds the match runs, how many moves the NPC orders each round,
// how the NPC chooses (random or threat), and the display-only reward for a win.
// Rewards are not paid out; the wallet is a later step.
export const DIFFICULTIES = {
  easy: { label: 'Easy', rounds: 3, npcPicks: 2, npcRule: 'random', reward: 10 },
  standard: { label: 'Standard', rounds: 3, npcPicks: 3, npcRule: 'random', reward: 25 },
  hard: { label: 'Hard', rounds: 5, npcPicks: 3, npcRule: 'threat', reward: 60 },
};

// How much a move swings: sum over attachments of the angle range across its poses.
export function moveThreat(move) {
  const keys = new Set((move?.poses || []).flatMap(p => Object.keys(p.angles || {})));
  let total = 0;
  for (const k of keys) {
    const vals = move.poses.map(p => p.angles?.[k] ?? 0);
    total += Math.max(...vals) - Math.min(...vals);
  }
  return total;
}

// NPC move choice. 'threat' takes the biggest swings first; 'random' shuffles.
export function pickNpcMoves(pool, count, rule = 'random', rand = Math.random) {
  if (rule === 'threat') {
    return pool.slice().sort((a, b) => moveThreat(b) - moveThreat(a)).slice(0, count);
  }
  const o = pool.slice();
  for (let i = o.length - 1; i > 0; i--) { const j = Math.floor(rand() * (i + 1)); [o[i], o[j]] = [o[j], o[i]]; }
  return o.slice(0, count);
}
export const TIER_HITS = { green: 3, amber: 6, red: 10 };
export const ATTACK_AMPLITUDE = 10; // degrees a part must swing in a move to count as attacking
export const HIT_COOLDOWN_MS = 600;  // same attacker part cannot hit the same target part again this soon

export const hitsFor = part => Number(part.hits) || TIER_HITS[part.tier || 'green'] || TIER_HITS.green;

/** Attachment ids whose angle swings by more than ATTACK_AMPLITUDE across the poses. */
export function attackingIds(poses) {
  const out = new Set();
  if (!poses || poses.length < 2) return out;
  const keys = new Set(poses.flatMap(p => Object.keys(p.angles || {})));
  for (const k of keys) {
    const vals = poses.map(p => p.angles?.[k] ?? 0);
    if (Math.max(...vals) - Math.min(...vals) > ATTACK_AMPLITUDE) out.add(k);
  }
  return out;
}

/** Axis-aligned boxes {minX,minY,maxX,maxY}; touching edges do not count. */
export function overlaps(a, b) {
  return a.minX < b.maxX && a.maxX > b.minX && a.minY < b.maxY && a.maxY > b.minY;
}

/** Fighter: { parts: Map<id, {id, core, hits, detached}> } */
export function makeFighter(attachments) {
  const parts = new Map();
  for (const a of attachments) {
    parts.set(a.id, { id: a.id, core: !!a.core, hits: hitsFor(a.part), detached: false });
  }
  return { parts };
}

/** Apply one hit. Returns 'ignored' | 'hit' | 'detached'. */
export function registerHit(fighter, partId) {
  const p = fighter.parts.get(partId);
  if (!p || p.detached) return 'ignored';
  p.hits -= 1;
  if (p.hits <= 0) { p.hits = 0; p.detached = true; return 'detached'; }
  return 'hit';
}

export function remainingParts(fighter) {
  return [...fighter.parts.values()].filter(p => !p.detached).length;
}

/** True when the fighter has lost. A fighter with no parts at all never loses. */
export function isLost(fighter) {
  if (fighter.parts.size === 0) return false;
  const cores = [...fighter.parts.values()].filter(p => p.core);
  if (cores.length) return cores.some(p => p.detached);
  return remainingParts(fighter) === 0;
}

/** Per-pair cooldown. Returns true and records the time when the hit may count. */
export function canHit(cooldowns, key, now, cooldownMs = HIT_COOLDOWN_MS) {
  const last = cooldowns.get(key);
  if (last !== undefined && now - last < cooldownMs) return false;
  cooldowns.set(key, now);
  return true;
}

/** Match result after the last round: parts still standing, then total hits left. */
export function standingResult(a, b) {
  const ra = remainingParts(a), rb = remainingParts(b);
  if (ra !== rb) return ra > rb ? 'a' : 'b';
  const ha = totalHits(a), hb = totalHits(b);
  if (ha === hb) return 'draw';
  return ha > hb ? 'a' : 'b';
}

export function totalHits(fighter) {
  return [...fighter.parts.values()].filter(p => !p.detached).reduce((s, p) => s + p.hits, 0);
}
