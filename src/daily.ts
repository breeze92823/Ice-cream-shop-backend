import { DAILY_COOLDOWN_MS, DAILY_DAYS, DAILY_RESET_MS } from "./constants.js";
import { clampInt, finite } from "./sanitize.js";

// Daily Rewards (client ui/panels.js) on the SERVER's clock for saved players, so a changed
// device clock can't unlock anything: one claim per DAILY_COOLDOWN_MS, a DAILY_DAYS-day streak
// that starts over after DAILY_RESET_MS without a claim. Claims go through `claimDaily`
// (WorldRoom.ts) and only then does the client grant the Cash.

export interface DailyState {
  dailyAt: number; // epoch ms of the last claim, 0 = never
  dailyStreak: number; // days claimed in this streak (1..DAILY_DAYS), 0 = none
}

// The saved state from a player's doc (null / missing fields = a new player), bounded.
export function readDaily(doc: { dailyAt?: unknown; dailyStreak?: unknown } | null, now: number): DailyState {
  return {
    dailyAt: finite(doc?.dailyAt) ? clampInt(doc.dailyAt, now) : 0,
    dailyStreak: finite(doc?.dailyStreak) ? clampInt(doc.dailyStreak, DAILY_DAYS) : 0,
  };
}

// Claims today's reward: returns its day index (0-based), or null while on cooldown.
export function claimDaily(s: DailyState, now: number): number | null {
  const since = now - s.dailyAt;
  if (s.dailyAt && since < DAILY_COOLDOWN_MS) return null;
  const broken = !!s.dailyAt && since >= DAILY_RESET_MS;
  const day = broken ? 0 : s.dailyStreak % DAILY_DAYS;
  s.dailyStreak = day + 1;
  s.dailyAt = now;
  return day;
}
