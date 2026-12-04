// Keep in step with the client's src/config.js by hand.
export const ROOM_MAX_CLIENTS = 50;

// The game's slug on bloxity.io (client GAME_SLUG).
export const GAME_SLUG = "ice-cream-shop";

// Party pads (client LOBBY.pads / PARTY in config.js; pads.ts).
export const PARTY_PADS = 6;
export const PARTY_MODES: Record<string, number> = { solo: 1, duo: 2, trio: 3, squad: 4 };
export const PARTY_CHAPTERS = [1, 2];
export const PARTY_FULL_MS = 3000;
export const PARTY_FILL_MS = 15000;
export const PARTY_TICK_MS = 250;

// The rewarded ad that gives one wheel spin (client AD_SPIN).
export const AD_SPIN_PLACEMENT = "wheel-spin";

// Platform leaderboards (bloxity.ts; the client declares the same two). Ids are permanent.
export const BOARDS = [
  { id: "wins", label: "Rounds Won", order: "desc", mode: "best", format: "number" },
  { id: "fastest", label: "Fastest Run", order: "asc", mode: "best", format: "time" },
] as const;

// Game Ribbons (bloxity.ts). Keys are permanent; the art is the client's public/badges/<key>.png.
type Save = { wins?: number; bestRun?: number; upgrades?: Record<string, number> };
export const BADGES = [
  { key: "welcome", name: "First Scoop", description: "Play Ice Cream Run.", rarity: "common", earned: (_: Save) => true },
  { key: "first_win", name: "Goal Getter", description: "Win a run.", rarity: "uncommon", earned: (s: Save) => (s.wins ?? 0) >= 1 },
  { key: "upgrader", name: "Upgrade Fan", description: "Buy 10 lobby upgrade levels.", rarity: "rare", earned: (s: Save) => Object.values(s.upgrades ?? {}).reduce((a, b) => a + b, 0) >= 10 },
  { key: "ten_wins", name: "Ice Cream Tycoon", description: "Win 10 runs.", rarity: "epic", earned: (s: Save) => (s.wins ?? 0) >= 10 },
  { key: "speedy", name: "Brain Freeze", description: "Reach the money goal in under 4 minutes of a won run.", rarity: "legendary", earned: (s: Save) => (s.bestRun ?? 0) > 0 && s.bestRun! < 240 },
] as const;

// Longest accepted strings.
export const NAME_MAX = 64;
// Profile picture URL (Bloxity `pfp`), relayed so other players can draw it.
export const PFP_MAX_LEN = 512;
// Presence (presence.ts): the Bloxity avatar JSON relayed for the others to draw, and the pose
// bounds (|x|, |y|, |z| up to `xyz` m: the run town sits at x 3000; speed in m/s).
export const AVATAR_MAX_LEN = 3000;
export const POSE_BOUNDS = { xyz: 5000, speed: 200 };

// Colyseus drops the whole connection for a WebSocket message above this (default 4 KB).
export const MAX_PAYLOAD_BYTES = 32 * 1024;

// How long a dropped connection (WiFi blip, backgrounded tab) may reconnect with the same session.
export const RECONNECT_SECONDS = 20;

// Upper bounds for saved values, so a forged payload cannot store a bogus number. Generous
// ceilings, not game rules.
export const CASH_MAX = 1e15;
export const WINS_MAX = 1e9;
export const COUNT_MAX = 1e9; // items, upgrade levels, tool levels
export const RUN_SECONDS_MAX = 86_400; // best run time
export const MAP_MAX = 64; // keys per saved map (upgrades, items, owned, classes, tools, chapters)

// Free Spin wheel (client ECONOMY.wheelCooldown / ECONOMY.wheel; wheel.ts): one free spin per
// cooldown, plus stored spins (bought with Cash or won). The segments are the client's, in the
// same order (clockwise from the top): the answer's `index` is where its wheel stops.
export const WHEEL_COOLDOWN_MS = 8 * 3600 * 1000;
export const WHEEL = [
  { kind: "cash", amount: 100, weight: 1 },
  { kind: "hearts", amount: 1, weight: 1 },
  { kind: "cash", amount: 250, weight: 1 },
  { kind: "revives", amount: 1, weight: 1 },
  { kind: "cash", amount: 50, weight: 1 },
  { kind: "cash", amount: 1000, weight: 0.4 },
  { kind: "cash", amount: 500, weight: 0.7 },
  { kind: "spins", amount: 1, weight: 1 },
] as const;
export const SPINS_MAX = 1e6;

// Daily Rewards (client ECONOMY.dailyCooldown / dailyReset / daily; daily.ts): one claim per
// cooldown; the streak starts over after the reset time without a claim. The client holds the
// amounts.
export const DAILY_COOLDOWN_MS = 20 * 3600 * 1000;
export const DAILY_RESET_MS = 48 * 3600 * 1000;
export const DAILY_DAYS = 7;

// The lobby's two leaderboard boards (client lobby/world.js): the saved doc fields ranked and
// whether the highest (-1) or lowest (1) value is first; rows per board and how often the lists
// are re-read and re-sent.
export const LEADERBOARD_STATS = { wins: -1, bestRun: 1 } as const;
export type LeaderboardStat = keyof typeof LEADERBOARD_STATS;
export const LEADERBOARD_SIZE = 10;
export const LEADERBOARD_EVERY_MS = 60 * 1000;

// Ids from the client's catalogs (upgrades, items, shop, classes, tools, chapters): short slugs,
// so nothing odd is stored.
export const ID_PATTERN = /^[A-Za-z0-9_-]{1,32}$/;

// A client-made id claimed outside production for a player who isn't signed in: never a save key.
export const GUEST_ID_PREFIX = "guest-";
// Guests are saved under a key the SERVER mints (sent once as `guestKey`; the browser keeps only
// that). The doc id is a hash of it, so a leaked database doesn't hand out anyone's key.
export const GUEST_KEY_PATTERN = /^[a-f0-9]{48}$/;
export const GUEST_DOC_PREFIX = "guest:";
// Close code for a session replaced by a newer one on the same save: that client must not rejoin.
export const REPLACED_CODE = 4001;
