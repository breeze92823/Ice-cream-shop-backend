import { Room, Client, CloseCode } from "colyseus";
import { WorldState, PlayerState } from "./schema/WorldState.js";
import { GUEST_ID_PREFIX, LEADERBOARD_EVERY_MS, NAME_MAX, PFP_MAX_LEN, RECONNECT_SECONDS, ROOM_MAX_CLIENTS } from "../constants.js";
import { getPlayers, type PlayerDoc } from "../db.js";
import { sanitizeProgress } from "../sanitize.js";
import { addSpin, spinWheel, wheelFrom, type WheelState } from "../wheel.js";
import { claimDaily, readDaily, type DailyState } from "../daily.js";
import { applyAvatar, applyPose, applyStatus } from "../presence.js";
import { ranksOf, topBoards } from "../leaderboard.js";
import { claim, limitedItems } from "../limited.js";

type Rewards = WheelState & DailyState;

function sanitizeName(raw: unknown): string {
  return typeof raw === "string" ? raw.slice(0, NAME_MAX) : "";
}

function sanitizePfp(raw: unknown): string {
  return typeof raw === "string" && raw.length <= PFP_MAX_LEN && /^https?:\/\//i.test(raw) ? raw : "";
}

/**
 * Room every client joins via `client.joinOrCreate("world", { userId, username })` (client
 * src/net/net.js). Loads and saves each signed-in player's progress (MongoDB, see db.ts). The game
 * is client-authoritative: apart from the wheel and Daily Rewards no gameplay rules live here,
 * saves are only bounded (sanitize.ts). Full rooms spill into a fresh one automatically
 * (maxClients).
 */
export class WorldRoom extends Room<{ state: WorldState }> {
  state = new WorldState();
  maxClients = ROOM_MAX_CLIENTS;

  // sessionId -> user id (Bloxity id). Deliberately NOT part of WorldState: it only gates this
  // room's own Mongo reads/writes. Guests have no entry.
  userIds = new Map<string, string>();

  // sessionIds that already got a progress/noProgress answer for their current identity.
  private identified = new Set<string>();
  // sessionIds whose current identity's save has been read: only these may write. A save sent
  // before the load answered would overwrite the stored progress with a fresh player's defaults.
  private loaded = new Set<string>();
  // sessionId -> wheel + daily state (wheel.ts, daily.ts), set once the session's save has been
  // read. Kept for guests and serverless sessions too (it then lasts the connection; the client
  // only relies on it when the load said `persisted`).
  private rewards = new Map<string, Rewards>();
  // sessionIds on a brand new account, which may still hand over its browser rewards (`adopt`).
  private adoptable = new Set<string>();

  messages = {
    // Debounced push of the client's whole progress. Upserts, so a first save creates the document.
    saveProgress: async (client: Client, msg: unknown) => {
      const p = this.state.players.get(client.sessionId);
      const patch = sanitizeProgress(msg);
      if (!p || !patch || !this.loaded.has(client.sessionId)) return;

      const userId = this.userIds.get(client.sessionId);
      if (!userId) return;
      const players = getPlayers();
      if (!players) return; // Mongo unset/unreachable -- degrade silently
      // The best time only ever goes down ($min), so a stale or replayed save can't worsen it.
      const { bestRun, ...rest } = patch;
      try {
        await players.updateOne(
          { _id: userId },
          {
            // Display name comes from this connection's own PlayerState, not `msg`.
            $set: { ...rest, username: p.username || "Player", updatedAt: new Date() },
            ...(bestRun !== undefined && { $min: { bestRun } }),
            $setOnInsert: { version: 1 },
          },
          { upsert: true },
        );
      } catch (err) {
        console.warn("[WorldRoom] saveProgress failed", err);
      }
    },
    // Claims today's Daily Reward. The server decides: answers `dailyResult`
    // { ok, day, dailyAt, dailyStreak, serverTime }; the client only grants the Cash on ok.
    claimDaily: async (client: Client) => {
      const s = this.rewards.get(client.sessionId);
      if (!s) return client.send("dailyResult", { ok: false, reason: "loading" });
      const before = { dailyAt: s.dailyAt, dailyStreak: s.dailyStreak };
      const day = claimDaily(s, Date.now());
      if (day === null) return client.send("dailyResult", { ok: false, reason: "locked", ...this.dailyView(s) });
      if (!(await this.saveRewards(client.sessionId, s))) {
        Object.assign(s, before); // not stored: not claimed
        return client.send("dailyResult", { ok: false, reason: "save", ...this.dailyView(s) });
      }
      client.send("dailyResult", { ok: true, day, ...this.dailyView(s) });
    },
    // Free Spin wheel: uses the free spin or a stored one and rolls here, so the client can't choose
    // the prize. Answers `spinResult` { ok, index, kind, amount, spins, wheelAt, serverTime } or
    // { ok: false, reason }.
    spin: async (client: Client) => {
      const s = this.rewards.get(client.sessionId);
      if (!s) return client.send("spinResult", { ok: false, reason: "loading" });
      const prize = spinWheel(s, Date.now());
      if (!prize) return client.send("spinResult", { ok: false, reason: "none", ...this.wheelView(s) });
      client.send("spinResult", { ok: true, ...prize, ...this.wheelView(s) });
      await this.saveRewards(client.sessionId, s);
    },
    // The client paid Cash for one more spin.
    buySpin: async (client: Client) => {
      const s = this.rewards.get(client.sessionId);
      if (!s) return;
      addSpin(s);
      client.send("wheel", this.wheelView(s));
      await this.saveRewards(client.sessionId, s);
    },
    // A new account brings the spins and streak it had in the browser ({ spins, wheelAt, dailyAt,
    // dailyStreak }), once, and only when the load found no save.
    adopt: async (client: Client, msg: unknown) => {
      const s = this.rewards.get(client.sessionId);
      if (!s || !msg || typeof msg !== "object" || !this.adoptable.delete(client.sessionId)) return;
      const now = Date.now();
      Object.assign(s, wheelFrom(msg, now), readDaily(msg, now));
      client.send("wheel", this.wheelView(s));
      client.send("daily", this.dailyView(s));
      await this.saveRewards(client.sessionId, s);
    },
    // LIMITED shop stock over the room (limited.ts), for hosts where only the socket is reachable.
    limited: async (client: Client) => {
      try {
        client.send("limited", { ok: true, items: await limitedItems() });
      } catch (err) {
        console.warn("[WorldRoom] limited read failed", err);
        client.send("limited", { ok: false });
      }
    },
    claimLimited: async (client: Client, msg: { id?: unknown }) => {
      const id = typeof msg?.id === "string" ? msg.id : "";
      try {
        client.send("limitedResult", { id, ...(await claim(id)) });
      } catch (err) {
        console.warn("[WorldRoom] limited claim failed", err);
        client.send("limitedResult", { id, ok: false, reason: "error" });
      }
    },
    // Presence (presence.ts): the sender's pose ~10x/s, whether it is away in a run and its
    // Bloxity look, relayed through the roster so everyone draws them in the lobby.
    pose: (client: Client, msg: unknown) => {
      const p = this.state.players.get(client.sessionId);
      if (p) applyPose(p, msg);
    },
    status: (client: Client, msg: unknown) => {
      const p = this.state.players.get(client.sessionId);
      if (p) applyStatus(p, msg);
    },
    setAvatar: (client: Client, msg: unknown) => {
      const p = this.state.players.get(client.sessionId);
      if (p) applyAvatar(p, msg);
    },
    // Re-states identity after a login/logout that happens AFTER join (a guest who signs in
    // mid-session). The server answers with progress/noProgress for the new identity.
    identify: (client: Client, msg: { username?: string; userId?: string; pfp?: string }) => {
      const p = this.state.players.get(client.sessionId);
      if (!p) return;
      if (typeof msg?.username === "string") p.username = sanitizeName(msg.username);
      if (typeof msg?.pfp === "string") p.pfp = sanitizePfp(msg.pfp);
      if (typeof msg?.userId === "string") this.setUserId(client, p, msg.userId);
    },
  };

  // Leaderboards (leaderboard.ts): everyone gets the top lists + their own places every
  // LEADERBOARD_EVERY_MS, and once right after their save loads.
  onCreate() {
    this.clock.setInterval(() => {
      for (const c of this.clients) void this.sendLeaderboard(c);
    }, LEADERBOARD_EVERY_MS);
  }

  // `leaderboard` { boards: { wins|bestRun: [{ name, value }] }, mine: { wins|bestRun: { rank, value } | null } }.
  private async sendLeaderboard(client: Client) {
    const userId = this.userIds.get(client.sessionId) ?? "";
    const [boards, mine] = await Promise.all([topBoards(), ranksOf(userId)]);
    if (!this.state.players.has(client.sessionId)) return;
    try {
      client.send("leaderboard", { boards, mine });
    } catch {
      // Gone meanwhile.
    }
  }

  onJoin(client: Client, options?: { username?: string; userId?: string; pfp?: string; pose?: unknown; status?: unknown; avatar?: string }) {
    const p = new PlayerState();
    p.username = sanitizeName(options?.username);
    p.pfp = sanitizePfp(options?.pfp);
    // Presence from the join options, so the others draw the newcomer right away.
    applyPose(p, options?.pose);
    applyStatus(p, options?.status);
    applyAvatar(p, options);
    this.state.players.set(client.sessionId, p);
    this.setUserId(client, p, typeof options?.userId === "string" ? options.userId : "");
  }

  // A deliberate `room.leave()` closes with CONSENTED -- drop the player at once. Anything
  // else (WiFi blip, backgrounded tab) gets RECONNECT_SECONDS to reconnect with the same session.
  async onLeave(client: Client, code?: number) {
    if (code === CloseCode.CONSENTED) {
      void this.stampLastSeen(client.sessionId);
      this.forgetSession(client.sessionId);
      return;
    }
    try {
      await this.allowReconnection(client, RECONNECT_SECONDS);
    } catch {
      void this.stampLastSeen(client.sessionId);
      this.forgetSession(client.sessionId);
    }
  }

  // Server-clock "last seen" for a player who has really gone. Call before forgetSession.
  private async stampLastSeen(sessionId: string) {
    const userId = this.userIds.get(sessionId);
    const players = getPlayers();
    if (!userId || !players) return;
    try {
      await players.updateOne({ _id: userId }, { $set: { lastSeen: Date.now() } });
    } catch (err) {
      console.warn("[WorldRoom] stampLastSeen failed", err);
    }
  }

  // Drops a session's per-connection bookkeeping.
  private forgetSession(sessionId: string) {
    this.state.players.delete(sessionId);
    this.userIds.delete(sessionId);
    this.identified.delete(sessionId);
    this.loaded.delete(sessionId);
    this.rewards.delete(sessionId);
    this.adoptable.delete(sessionId);
  }

  private wheelView(s: WheelState) {
    return { spins: s.spins, wheelAt: s.wheelAt, serverTime: Date.now() };
  }

  private dailyView(s: DailyState) {
    return { dailyAt: s.dailyAt, dailyStreak: s.dailyStreak, serverTime: Date.now() };
  }

  // The wheel and daily fields go straight to Mongo (saveProgress never carries them). True when
  // stored, or when there is nowhere to store them (guest / no database).
  private async saveRewards(sessionId: string, s: Rewards): Promise<boolean> {
    const userId = this.userIds.get(sessionId);
    const players = getPlayers();
    if (!userId || !players) return true;
    const { spins, wheelAt, dailyAt, dailyStreak } = s;
    try {
      await players.updateOne(
        { _id: userId },
        { $set: { spins, wheelAt, dailyAt, dailyStreak, updatedAt: new Date() }, $setOnInsert: { version: 1 } },
        { upsert: true },
      );
      return true;
    } catch (err) {
      console.warn("[WorldRoom] saveRewards failed", err);
      return false;
    }
  }

  // Client-trusted Bloxity user id (guest ids are dropped, see GUEST_ID_PREFIX). It is NOT
  // verified: a client that knows another player's id could claim it.
  // Called from both onJoin and `identify`; answers with progress / noProgress / serverError.
  private setUserId(client: Client, p: PlayerState, raw: string) {
    let userId = raw.slice(0, 128);
    // Guests (client-made `guest-...` ids) get no identity: nothing is loaded or saved for them.
    if (userId.startsWith(GUEST_ID_PREFIX)) userId = "";
    const prev = this.userIds.get(client.sessionId) || "";
    // No change (e.g. a username-only identify) -- but the very first call must still answer.
    if (userId === prev && this.identified.has(client.sessionId)) return;
    this.identified.add(client.sessionId);
    this.loaded.delete(client.sessionId); // no writes until the new identity's save is read
    this.rewards.delete(client.sessionId); // nor spins or daily claims
    this.adoptable.delete(client.sessionId);
    p.signedIn = !!userId;

    if (userId) {
      // Evict any OTHER live session already claiming this account, so one account never has
      // two racing Mongo writers (a crashed tab lingers up to RECONNECT_SECONDS via
      // allowReconnection in onLeave).
      for (const [sid, uid] of this.userIds) {
        if (sid === client.sessionId || uid !== userId) continue;
        this.forgetSession(sid);
        const stale = this.clients.find((c) => c.sessionId === sid);
        if (stale) {
          try {
            stale.leave(CloseCode.CONSENTED);
          } catch {
            // Already gone -- nothing to clean up.
          }
        }
      }
      this.userIds.set(client.sessionId, userId);
    } else {
      // No identity: stop persisting for this connection. (The client flushes a final
      // saveProgress under the OLD id before sending `identify`.)
      this.userIds.delete(client.sessionId);
    }

    void this.loadProgress(client, userId, p);
  }

  // Sends the saved doc to just this client so it can hydrate its state ("progress"), or
  // "noProgress" when there is nothing to load (new account, guest, or Mongo unset). A failed read
  // sends "serverError" and keeps saving off, so a save that could not be read is never overwritten.
  private async loadProgress(client: Client, userId: string, p: PlayerState) {
    const players = getPlayers();
    let doc: PlayerDoc | null = null;
    if (userId && players) {
      try {
        doc = await players.findOne({ _id: userId });
      } catch (err) {
        console.warn("[WorldRoom] loadProgress failed", err);
        client.send("serverError", {});
        return;
      }
    }
    // The player may have left, or switched identity again, while the read was in flight.
    if (this.state.players.get(client.sessionId) !== p || (this.userIds.get(client.sessionId) ?? "") !== userId) return;

    this.loaded.add(client.sessionId);
    const now = Date.now();
    const rewards = { ...wheelFrom(doc, now), ...readDaily(doc, now) };
    this.rewards.set(client.sessionId, rewards);
    // `persisted`: this session's progress is stored here (signed in, and there is a database).
    const persisted = !!userId && !!players;
    if (persisted && !doc) this.adoptable.add(client.sessionId);
    if (!doc) client.send("noProgress", { persisted, serverTime: now });
    else client.send("progress", { ...(sanitizeProgress(doc) ?? {}), persisted, serverTime: now });
    client.send("wheel", this.wheelView(rewards));
    client.send("daily", this.dailyView(rewards));
    void this.sendLeaderboard(client);
  }
}
