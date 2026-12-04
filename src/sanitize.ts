import { CASH_MAX, COUNT_MAX, ID_PATTERN, MAP_MAX, RUN_SECONDS_MAX, WINS_MAX } from "./constants.js";
import type { PlayerDoc } from "./db.js";

export function finite(v: unknown): v is number {
  return typeof v === "number" && Number.isFinite(v);
}
export function clampNum(v: number, max: number): number {
  return Math.min(max, Math.max(0, v));
}
export function clampInt(v: number, max: number, min = 0): number {
  return Math.min(max, Math.max(min, Math.floor(v)));
}
function isObject(v: unknown): v is Record<string, unknown> {
  return !!v && typeof v === "object" && !Array.isArray(v);
}
const isId = (v: unknown): v is string => typeof v === "string" && ID_PATTERN.test(v) && v !== "__proto__";

// A { id: value } map: slug ids, at most MAP_MAX keys, values passed through `value` (undefined
// drops the entry).
function sanitizeMap<T>(raw: unknown, value: (v: unknown) => T | undefined): Record<string, T> {
  const out: Record<string, T> = {};
  if (!isObject(raw)) return out;
  let n = 0;
  for (const [id, v] of Object.entries(raw)) {
    if (n >= MAP_MAX) break;
    const next = isId(id) ? value(v) : undefined;
    if (next === undefined) continue;
    out[id] = next;
    n++;
  }
  return out;
}
const count = (v: unknown) => (finite(v) ? clampInt(v, COUNT_MAX) : undefined);
const flag = (v: unknown) => (v === true ? true : undefined);

// The game is client-authoritative -- no server-side gameplay validation. What IS enforced:
// shape and bounds, so a malformed payload can never corrupt the player's Mongo document.
// The wheel and daily fields are the server's own (wheel.ts, daily.ts) and never accepted here.
export function sanitizeProgress(raw: unknown): Partial<PlayerDoc> | null {
  if (!isObject(raw)) return null;
  const out: Partial<PlayerDoc> = {};

  if (finite(raw.cash)) out.cash = Math.round(clampNum(raw.cash, CASH_MAX));
  if (finite(raw.wins)) out.wins = clampInt(raw.wins, WINS_MAX);
  if (raw.chapterWins !== undefined) out.chapterWins = sanitizeMap(raw.chapterWins, count);
  if (raw.upgrades !== undefined) out.upgrades = sanitizeMap(raw.upgrades, count);
  if (isObject(raw.items)) {
    const { spins: _serverOwned, ...items } = raw.items;
    out.items = sanitizeMap(items, count);
  }
  if (raw.owned !== undefined) out.owned = sanitizeMap(raw.owned, flag);
  if (raw.classesOwned !== undefined) out.classesOwned = sanitizeMap(raw.classesOwned, flag);
  // The equipped class must be an owned one (null = none).
  if (raw.cls === null) out.cls = null;
  else if (isId(raw.cls) && (!out.classesOwned || out.classesOwned[raw.cls])) out.cls = raw.cls;
  // Best run time, s (0 = none yet, left out so it can't beat a real time).
  if (finite(raw.bestRun) && raw.bestRun > 0) out.bestRun = clampNum(raw.bestRun, RUN_SECONDS_MAX);
  if (isObject(raw.tools)) {
    const owned = sanitizeMap(raw.tools.owned, count);
    const equipped = raw.tools.equipped;
    if (isId(equipped) && owned[equipped] !== undefined) out.tools = { owned, equipped };
  }
  if (finite(raw.savedAt)) out.savedAt = clampInt(raw.savedAt, Date.now() + 10 * 60 * 1000);
  return out;
}
