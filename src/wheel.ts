import { SPINS_MAX, WHEEL, WHEEL_COOLDOWN_MS } from "./constants.js";
import { clampInt, finite } from "./sanitize.js";

// The Free Spin wheel is server-authoritative for saved players: the server owns the free-spin
// time and the stored spins and rolls every spin, so a client can't pick its prize. The client
// animates the result and grants Cash / hearts / revives into its own (saved) state. Bought spins
// are paid for on the client (Cash is client-authoritative) and reported with `buySpin`.

export interface WheelState {
  spins: number; // stored spins (bought or won)
  wheelAt: number; // epoch ms of the last free spin, 0 = never
}

export const freeReady = (s: WheelState, now: number) => !s.wheelAt || now - s.wheelAt >= WHEEL_COOLDOWN_MS;

// A saved doc's wheel fields (missing = a new player: the free spin is ready).
export function wheelFrom(doc: { spins?: unknown; wheelAt?: unknown } | null, now: number): WheelState {
  return {
    spins: finite(doc?.spins) ? clampInt(doc.spins, SPINS_MAX) : 0,
    // A time in the future can only be a bad value: cap it.
    wheelAt: finite(doc?.wheelAt) ? clampInt(doc.wheelAt, now) : 0,
  };
}

export function addSpin(s: WheelState, n = 1): void {
  s.spins = Math.min(SPINS_MAX, s.spins + n);
}

// A segment index by weight. `rand` in [0, 1) (tests pass their own).
export function rollSegment(rand = Math.random()): number {
  let r = rand * WHEEL.reduce((n, w) => n + w.weight, 0);
  const i = WHEEL.findIndex((w) => (r -= w.weight) < 0);
  return i < 0 ? WHEEL.length - 1 : i;
}

// Uses the free spin if ready, else a stored one, and rolls. Null when there is neither.
export function spinWheel(s: WheelState, now: number, rand = Math.random()) {
  if (freeReady(s, now)) s.wheelAt = now;
  else if (s.spins > 0) s.spins--;
  else return null;
  const index = rollSegment(rand);
  const { kind, amount } = WHEEL[index];
  if (kind === "spins") addSpin(s, amount);
  return { index, kind, amount };
}
