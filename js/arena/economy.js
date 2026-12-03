// Pure token and XP economy helpers. No DOM, storage, or network access.
// State objects are treated as immutable: every function returns a new state.

export const START_WALLET = 100;
export const DAILY_CLAIM = 20;
export const STREAK_MILESTONE_DAYS = 7;
export const MILESTONE_BONUS = 10;
export const MILESTONE_CAP = 100;       // max milestone bonus per uninterrupted streak
export const XP_REWARDS = { loss: 25, draw: 50, win: 100 };
export const XP_STEP = 100;             // level L needs XP_STEP * L * (L - 1) / 2 cumulative XP
export const MAX_LEVEL = 10;
export const WAGER_PER_LEVEL = 10;      // max stake = WAGER_PER_LEVEL * beast level

/** Fresh economy state. */
export const createEconomy = () => ({ tokens: START_WALLET, xp: 0, streak: 0, lastClaim: null });

/** Whole days from date a to date b; both 'YYYY-MM-DD'. */
export function daysBetween(a, b) {
  const ms = d => {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(d)) throw new TypeError(`invalid date: ${d}`);
    const [y, m, day] = d.split('-').map(Number);
    const ts = Date.UTC(y, m - 1, day);
    const valid = new Date(ts).toISOString().slice(0, 10) === d;
    if (!valid) throw new TypeError(`invalid date: ${d}`);
    return ts;
  };
  return Math.round((ms(b) - ms(a)) / 86400000);
}

/** Cumulative milestone bonus for a streak length, capped at MILESTONE_CAP. */
export function streakBonus(streak) {
  const milestones = Math.floor(Math.max(0, streak) / STREAK_MILESTONE_DAYS);
  return Math.min(MILESTONE_CAP, milestones * MILESTONE_BONUS);
}

/**
 * Claim the daily reward for `date` ('YYYY-MM-DD').
 * Consecutive day extends the streak; a missed day resets it to 1.
 * A second claim on the same date is a no-op.
 * Returns { state, claimed, awarded, bonus, streak }.
 */
export function claimDaily(state, date) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) throw new TypeError(`invalid date: ${date}`);
  if (state.lastClaim === date) {
    return { state, claimed: false, awarded: 0, bonus: 0, streak: state.streak };
  }
  const gap = state.lastClaim == null ? null : daysBetween(state.lastClaim, date);
  if (gap !== null && gap < 1) throw new RangeError('daily claims must move forward by at least one day');
  const streak = gap === 1 ? state.streak + 1 : 1;
  const milestone = streak % STREAK_MILESTONE_DAYS === 0;
  const bonus = milestone ? streakBonus(streak) : 0;
  const awarded = DAILY_CLAIM + bonus;
  return {
    state: { ...state, tokens: state.tokens + awarded, streak, lastClaim: date },
    claimed: true,
    awarded,
    bonus,
    streak,
  };
}

/** Level for cumulative XP, between 1 and MAX_LEVEL. */
export function levelForXp(xp) {
  let level = 1;
  while (level < MAX_LEVEL && xp >= levelThreshold(level + 1)) level++;
  return level;
}

/** Cumulative XP needed to reach `level`. Level 1 is 0; level 2 is 100; level 3 is 300. */
export function levelThreshold(level) {
  return XP_STEP * level * (level - 1) / 2;
}

/** Add the XP reward for an outcome ('win' | 'draw' | 'loss'). */
export function addXp(state, outcome) {
  const gain = XP_REWARDS[outcome];
  if (gain === undefined) throw new TypeError(`unknown outcome: ${outcome}`);
  return { ...state, xp: state.xp + gain };
}

/** Maximum stake for a beast of `beastLevel`. */
export const maxWager = beastLevel => WAGER_PER_LEVEL * beastLevel;

/** Returns null when the stake is allowed, otherwise an error code. */
export function validateWager(stake, beastLevel, tokens) {
  if (!Number.isInteger(beastLevel) || beastLevel < 1 || beastLevel > MAX_LEVEL) return 'invalid_level';
  if (!Number.isInteger(stake) || stake < 1) return 'invalid_stake';
  if (stake > maxWager(beastLevel)) return 'exceeds_cap';
  if (stake > tokens) return 'insufficient_funds';
  return null;
}

/**
 * Settle a wager. win: returns stake + stake*2*level (profit = stake*2*level).
 * draw: returns stake. loss: returns 0 (stake forfeited).
 * Returns { returned, net } where net = returned - stake.
 */
export function settleWager(stake, beastLevel, outcome) {
  const wagerError = validateWager(stake, beastLevel, Number.MAX_SAFE_INTEGER);
  if (wagerError) throw new RangeError(`invalid wager: ${wagerError}`);
  if (outcome === 'win') {
    const profit = stake * 2 * beastLevel;
    return { returned: stake + profit, net: profit };
  }
  if (outcome === 'draw') return { returned: stake, net: 0 };
  if (outcome === 'loss') return { returned: 0, net: -stake };
  throw new TypeError(`unknown outcome: ${outcome}`);
}

/**
 * Apply a full match: validate the wager, debit the stake, credit the settlement, add XP.
 * Returns { state, error } where error is null on success (state unchanged on error).
 */
export function settleMatch(state, { stake, beastLevel, outcome }) {
  if (!Object.hasOwn(XP_REWARDS, outcome)) throw new TypeError(`unknown outcome: ${outcome}`);
  const error = validateWager(stake, beastLevel, state.tokens);
  if (error) return { state, error };
  const { returned, net } = settleWager(stake, beastLevel, outcome);
  const withTokens = { ...state, tokens: state.tokens + net };
  return { state: addXp(withTokens, outcome), error: null, returned };
}

