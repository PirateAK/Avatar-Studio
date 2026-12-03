/* poses.js — keyframe poses for beast moves. Pure functions, no DOM.
   A pose maps attachment id -> rotation in degrees about its socket.
   A move is an ordered list of 2 to MAX_POSES poses that loop. */

export const POSE_SEGMENT_MS = 500;
export const MAX_POSES = 4;
export const ANGLE_LIMIT = 180;

const ease = k => k * k * (3 - 2 * k);
const newId = prefix => `${prefix}-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;

export function newMove(name) {
  return { id: newId('move'), name, poses: [] };
}

export function makePose(angles) {
  return { angles: { ...angles } };
}

// Angle of every keyed attachment at timeMs. Missing keys count as 0 degrees.
export function samplePose(poses, timeMs, segMs = POSE_SEGMENT_MS) {
  if (!poses || !poses.length) return {};
  if (poses.length === 1) return { ...poses[0].angles };
  const n = poses.length, total = n * segMs;
  const phase = ((timeMs % total) + total) % total;
  const i = Math.floor(phase / segMs), k = ease((phase - i * segMs) / segMs);
  const a = poses[i].angles, b = poses[(i + 1) % n].angles;
  const out = {};
  for (const key of new Set([...Object.keys(a), ...Object.keys(b)])) {
    const x = a[key] ?? 0, y = b[key] ?? 0;
    out[key] = x + (y - x) * k;
  }
  return out;
}
