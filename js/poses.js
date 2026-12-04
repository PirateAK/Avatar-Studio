/* poses.js — keyframe poses for beast moves. Pure functions, no DOM.
   A pose stores per-attachment socket angles plus whole-body lunge, lean and turn.
   A move is an ordered list of 2 to MAX_POSES poses that loop. */

export const POSE_SEGMENT_MS = 500;
export const MAX_POSES = 4;
export const ANGLE_LIMIT = 180;
export const BODY_DEFAULTS = Object.freeze({ lunge: 0, lean: 0, turn: 0 });
export const BODY_LIMITS = Object.freeze({ lunge: 0.35, lean: 35, turn: 60 });

const ease = k => k * k * (3 - 2 * k);
const newId = prefix => `${prefix}-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;

export function newMove(name) {
  return { id: newId('move'), name, poses: [] };
}

export function makePose(angles = {}, body = {}) {
  return {
    angles: { ...angles },
    body: Object.fromEntries(Object.keys(BODY_DEFAULTS).map(key => [key, Number(body[key]) || 0])),
  };
}

function posePhase(poses, timeMs, segMs) {
  if (!poses?.length || poses.length === 1) return null;
  const total = poses.length * segMs;
  const phase = ((timeMs % total) + total) % total;
  const i = Math.floor(phase / segMs);
  return { i, k: ease((phase - i * segMs) / segMs) };
}

// Angle of every keyed attachment at timeMs. Missing keys count as 0 degrees.
export function samplePose(poses, timeMs, segMs = POSE_SEGMENT_MS) {
  if (!poses || !poses.length) return {};
  if (poses.length === 1) return { ...(poses[0].angles || {}) };
  const { i, k } = posePhase(poses, timeMs, segMs);
  const a = poses[i].angles || {}, b = poses[(i + 1) % poses.length].angles || {};
  const out = {};
  for (const key of new Set([...Object.keys(a), ...Object.keys(b)])) {
    const x = a[key] ?? 0, y = b[key] ?? 0;
    out[key] = x + (y - x) * k;
  }
  return out;
}

// Whole-body channels interpolate independently from attachment angles.
// Existing saved poses without `body` are treated as the neutral pose.
export function sampleBodyPose(poses, timeMs, segMs = POSE_SEGMENT_MS) {
  if (!poses?.length) return { ...BODY_DEFAULTS };
  if (poses.length === 1) return { ...BODY_DEFAULTS, ...(poses[0].body || {}) };
  const { i, k } = posePhase(poses, timeMs, segMs);
  const a = poses[i].body || {}, b = poses[(i + 1) % poses.length].body || {};
  return Object.fromEntries(Object.keys(BODY_DEFAULTS).map(key => {
    const x = Number(a[key]) || 0, y = Number(b[key]) || 0;
    return [key, x + (y - x) * k];
  }));
}
