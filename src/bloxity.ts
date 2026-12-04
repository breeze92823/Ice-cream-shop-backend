import { BADGES, BOARDS, GAME_SLUG } from "./constants.js";

// The server's Bloxity calls (https://docs.bloxity.io): who a player really is, and the platform
// leaderboards and Game Ribbons, which only a game's own server may write. Bloxity hosting
// injects the env vars; the URL is never guessed. Without BLOXITY_REPORT_TOKEN + BLOXITY_GAME_ID
// (local dev) reporting is silently off. Nothing here throws.

const apiUrl = () => (process.env.BLOXITY_API_URL || "https://api.bloxity.io").replace(/\/$/, "");
const slug = () => process.env.BLOXITY_GAME_SLUG || GAME_SLUG;
export const canReport = () => !!(process.env.BLOXITY_REPORT_TOKEN && process.env.BLOXITY_GAME_ID);

export interface VerifiedUser {
  id: string; // the account id saves are keyed by (only ever from the platform)
  name: string;
  carriedFrom: string[]; // guest ids this browser played as before signing in
}

type Fetch = typeof fetch;
let http: Fetch = (...a) => fetch(...a);
export function __setFetchForTest(f: Fetch | null): void {
  http = f ?? ((...a) => fetch(...a));
}

async function post(path: string, body: unknown, token?: string): Promise<any> {
  const res = await http(`${apiUrl()}${path}`, {
    method: "POST",
    headers: { "Content-Type": "application/json", ...(token && { Authorization: `Bearer ${token}` }) },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(6000),
  });
  return res.ok ? res.json() : null;
}

// The player behind a game token, or null (no token, refused, or the platform can't be reached):
// a null is a guest, never a fallback to anything the client claimed.
export async function verifyToken(token: unknown): Promise<VerifiedUser | null> {
  if (typeof token !== "string" || !token || token.length > 4096) return null;
  try {
    const answer = await post("/v1/auth/game-token/verify", { gameSlug: slug() }, token);
    const user = answer?.user;
    const id = user?._id;
    if (typeof id !== "string" || !id) return null;
    const from = Array.isArray(answer.carriedFrom) ? answer.carriedFrom.filter((g: unknown): g is string => typeof g === "string" && g !== id).slice(0, 5) : [];
    return { id, name: String(user.displayName || user.username || "Player"), carriedFrom: from };
  } catch (err) {
    console.warn("[bloxity] token verify failed", err);
    return null;
  }
}

// A rewarded ad's single-use proof: true only when Boxity says it played that ad for this game
// (and for this player, when it names one).
export async function verifyReward(rewardToken: unknown, placement: string, bid: string): Promise<boolean> {
  if (typeof rewardToken !== "string" || !rewardToken || rewardToken.length > 4096) return false;
  try {
    const v = await post("/v1/ads/reward/verify", { gameSlug: slug(), rewardToken });
    if (v?.valid !== true) return false;
    if (v.placement && v.placement !== placement) return false;
    return !v.userId || !bid || bareId(String(v.userId)) === bid;
  } catch (err) {
    console.warn("[bloxity] reward verify failed", err);
    return false;
  }
}

// The platform's own id form, used by the hosted leaderboard and badge calls and by chat.
export const bareId = (id: string) => id.replace(/^legion_/, "").replace(/#m.*$/, "");
const legionId = (id: string) => `legion_${bareId(id)}`;

async function hosted(path: string, body: unknown): Promise<any> {
  if (!canReport()) return null;
  try {
    return await post(path, body, process.env.BLOXITY_REPORT_TOKEN!);
  } catch (err) {
    console.warn(`[bloxity] ${path} failed`, err);
    return null;
  }
}

// Reports a saved player's wins and best run (ms) to the platform leaderboards.
export async function reportScores(userId: string, wins: number, bestRun: number): Promise<void> {
  const scores = [];
  if (wins > 0) scores.push({ board: BOARDS[0].id, userId: legionId(userId), score: wins });
  if (bestRun > 0) scores.push({ board: BOARDS[1].id, userId: legionId(userId), score: Math.round(bestRun * 1000) });
  if (scores.length) await hosted(`/v1/leaderboards/hosted/${process.env.BLOXITY_GAME_ID}/report`, { boards: BOARDS, scores });
}

const badgePath = (what: string) => `/v1/game-badges/hosted/${process.env.BLOXITY_GAME_ID}/${what}`;

export async function declareBadges(): Promise<void> {
  const badges = BADGES.map(({ key, name, description, rarity }) => ({ key, name, description, rarity, icon: `/badges/${key}.png` }));
  await hosted(badgePath("declare"), { gameSlug: slug(), badges });
}

export async function ownedBadges(userId: string): Promise<Set<string>> {
  const r = await hosted(badgePath("owned"), { userIds: [legionId(userId)] });
  const owned = r?.owned ?? {};
  return new Set<string>(owned[legionId(userId)] ?? owned[bareId(userId)] ?? []);
}

export interface BadgeProgress {
  wins?: number;
  bestRun?: number;
  upgrades?: Record<string, number>;
}
// The badge keys a save has reached.
export const earnedBadges = (p: BadgeProgress) => BADGES.filter((b) => b.earned(p)).map((b) => b.key);

export async function awardBadges(userId: string, keys: string[]): Promise<boolean> {
  if (!keys.length) return true;
  return !!(await hosted(badgePath("award"), { awards: keys.map((key) => ({ userId: legionId(userId), key })) }));
}
