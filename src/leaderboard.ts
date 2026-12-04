import { LEADERBOARD_EVERY_MS, LEADERBOARD_SIZE, LEADERBOARD_STATS, type LeaderboardStat } from "./constants.js";
import { getPlayers } from "./db.js";

// The lobby's two leaderboard boards (client lobby/world.js): the top LEADERBOARD_SIZE saved
// players by ROUNDS WON (`wins`, most first) and FASTEST RUNS (`bestRun`, shortest first). The top
// lists are one shared cache per process (every room reads it), refreshed at most every
// LEADERBOARD_EVERY_MS; each player's own rank is counted per refresh. Guests are never saved, so
// they never appear.

export interface LeaderRow {
  name: string;
  value: number;
}
export type Boards = Record<LeaderboardStat, LeaderRow[]>;
export type Mine = Record<LeaderboardStat, { rank: number; value: number } | null>;

const STATS = Object.keys(LEADERBOARD_STATS) as LeaderboardStat[];
const empty = (): Boards => ({ wins: [], bestRun: [] });

let cache: { at: number; boards: Boards } = { at: -Infinity, boards: empty() };
let inflight: Promise<Boards> | null = null;

// Top lists, from the cache while fresh. Never throws: no database / a failed read keeps the last lists.
export function topBoards(now = Date.now()): Promise<Boards> {
  if (now - cache.at < LEADERBOARD_EVERY_MS) return Promise.resolve(cache.boards);
  return (inflight ??= readBoards()
    .then((boards) => {
      cache = { at: Date.now(), boards };
      return boards;
    })
    .catch((err) => {
      console.warn("[leaderboard] read failed", err);
      cache.at = Date.now(); // don't hammer a failing database
      return cache.boards;
    })
    .finally(() => (inflight = null)));
}

async function readBoards(): Promise<Boards> {
  const players = getPlayers();
  if (!players) return empty();
  const boards = empty();
  await Promise.all(
    STATS.map(async (stat) => {
      const docs = await players
        .find({ [stat]: { $gt: 0 } }, { projection: { username: 1, [stat]: 1 } })
        .sort({ [stat]: LEADERBOARD_STATS[stat] })
        .limit(LEADERBOARD_SIZE)
        .toArray();
      boards[stat] = docs.map((d) => ({ name: d.username || "Player", value: Number(d[stat]) || 0 }));
    }),
  );
  return boards;
}

// A saved player's own place on each board (rank 1 = top), null when they have no score there or
// it can't be read.
export async function ranksOf(userId: string): Promise<Mine> {
  const mine: Mine = { wins: null, bestRun: null };
  const players = getPlayers();
  if (!userId || !players) return mine;
  try {
    const doc = await players.findOne({ _id: userId }, { projection: { wins: 1, bestRun: 1 } });
    if (!doc) return mine;
    await Promise.all(
      STATS.map(async (stat) => {
        const value = Number(doc[stat]);
        if (!(value > 0)) return;
        const better = LEADERBOARD_STATS[stat] < 0 ? { $gt: value } : { $gt: 0, $lt: value };
        mine[stat] = { rank: (await players.countDocuments({ [stat]: better })) + 1, value };
      }),
    );
  } catch (err) {
    console.warn("[leaderboard] rank read failed", err);
  }
  return mine;
}

// Test-only: forget the cached lists.
export function __resetLeaderboardForTest(): void {
  cache = { at: -Infinity, boards: empty() };
  inflight = null;
}
