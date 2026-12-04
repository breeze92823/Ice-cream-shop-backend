import { MongoClient, type Collection } from "mongodb";

import { LEADERBOARD_STATS } from "./constants.js";

// Bloxity Legion hosting injects MONGODB_URI per game+channel -- an isolated database with
// scoped credentials. A local `npm start` normally has no Mongo reachable, so a missing or
// unreachable URI must degrade to "no persistence" rather than crash the room.

// A saved player: the client's progress (src/save.js `snapshot()`, bounded by sanitize.ts) plus
// the server-owned wheel and daily fields.
export interface PlayerDoc {
  _id: string; // verified Bloxity user id, or "guest:<hash of the guest key>" (WorldRoom.ts)
  username?: string; // display name as of the last save
  cash?: number;
  wins?: number; // chapter wins in total
  chapterWins?: Record<string, number>; // chapter id -> wins
  upgrades?: Record<string, number>; // upgrade id -> level
  items?: Record<string, number>; // hearts, revives, blaster (spins is server-owned, below)
  owned?: Record<string, boolean>; // one-time shop purchases
  cls?: string | null; // equipped class id
  classesOwned?: Record<string, boolean>;
  bestRun?: number; // fastest time to the run goal, s (only ever goes down)
  tools?: { owned: Record<string, number>; equipped: string }; // carry tools: id -> level
  savedAt?: number; // client epoch ms of the saved change
  // Free Spin wheel (wheel.ts) and Daily Rewards (daily.ts): written by the server only.
  spins?: number;
  wheelAt?: number;
  dailyAt?: number;
  dailyStreak?: number;
  lastSeen?: number; // epoch ms the player last left
  carriedTo?: string; // a guest save already copied into this account
  version: number;
  updatedAt: Date;
}

let client: MongoClient | null = null;
let players: Collection<PlayerDoc> | null = null;
// Worldwide stock of LIMITED shop items (limited.ts): { _id: item id, sold }.
export interface LimitedDoc {
  _id: string;
  sold: number;
}
let limited: Collection<LimitedDoc> | null = null;

export async function connectDb(): Promise<void> {
  const uri = process.env.MONGODB_URI;
  if (!uri) {
    console.warn("[db] MONGODB_URI not set -- player progress will not persist");
    return;
  }
  try {
    client = new MongoClient(uri);
    await client.connect();
    // No dbName passed to .db() -- the injected URI already points at this game+channel's database.
    players = client.db().collection<PlayerDoc>("players");
    limited = client.db().collection<LimitedDoc>("limited");
    console.log("[db] connected to MongoDB");
    // The leaderboards sort and count by these (leaderboard.ts).
    for (const [stat, dir] of Object.entries(LEADERBOARD_STATS)) {
      players.createIndex({ [stat]: dir }).catch((err) => console.warn(`[db] index on ${stat} failed`, err));
    }
  } catch (err) {
    console.warn("[db] connect failed -- player progress will not persist:", err);
    client = null;
    players = null;
    limited = null;
  }
}

// Null whenever Mongo is unset/unreachable -- every caller must treat that as "skip persistence".
export function getPlayers(): Collection<PlayerDoc> | null {
  return players;
}

// Test-only seam: exercise the save/load logic against an in-memory fake collection.
export function __setPlayersForTest(fake: Collection<PlayerDoc> | null): void {
  players = fake;
}

// Null without Mongo: limited.ts then keeps the stock in memory (this process only).
export function getLimited(): Collection<LimitedDoc> | null {
  return limited;
}
export function __setLimitedForTest(fake: Collection<LimitedDoc> | null): void {
  limited = fake;
}
