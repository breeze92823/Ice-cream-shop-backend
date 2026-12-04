import { createHash, randomBytes } from "node:crypto";
import { Room, Client, CloseCode } from "colyseus";
import { WorldState, PlayerState } from "./schema/WorldState.js";
import { AD_SPIN_PLACEMENT, GUEST_DOC_PREFIX, GUEST_ID_PREFIX, GUEST_KEY_PATTERN, REPLACED_CODE, LEADERBOARD_EVERY_MS, NAME_MAX, PARTY_TICK_MS, PFP_MAX_LEN, RECONNECT_SECONDS, ROOM_MAX_CLIENTS } from "../constants.js";
import { getPlayers, type PlayerDoc } from "../db.js";
import { sanitizeProgress } from "../sanitize.js";
import { addSpin, spinWheel, wheelFrom, type WheelState } from "../wheel.js";
import { claimDaily, readDaily, type DailyState } from "../daily.js";
import { applyAvatar, applyEmote, applyPose, applyStatus } from "../presence.js";
import { awardBadges, bareId, canReport, earnedBadges, ownedBadges, reportScores, verifyReward, verifyToken, type BadgeProgress } from "../bloxity.js";
import { Pads, validPad, type Group, type JoinRequest } from "../pads.js";
import { Teams } from "../coop.js";
import { ranksOf, topBoards } from "../leaderboard.js";
import { claim, limitedItems } from "../limited.js";

type Rewards = WheelState & DailyState;

// Who a client says it is, on join or `identify`.
interface Identity {
  token?: unknown; // Bloxity game token: the only identity production trusts
  userId?: unknown; // local development and tests only
  guestKey?: unknown; // the key this server gave the browser for its guest save ("" = none yet)
  username?: unknown;
}

const guestDoc = (key: unknown) => (typeof key === "string" && GUEST_KEY_PATTERN.test(key) ? GUEST_DOC_PREFIX + createHash("sha256").update(key).digest("hex") : "");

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
  // read. Kept for serverless sessions too (it then lasts the connection; the client only relies
  // on it when the load said `persisted`).
  private rewards = new Map<string, Rewards>();
  // sessionId -> a counter, so only the newest identity check of a session lands.
  private checks = new Map<string, number>();
  // sessionId -> what the platform has been told (leaderboard scores) and the badges held.
  private reported = new Map<string, { scores: string; badges: Set<string> | null; save: BadgeProgress }>();
  pads = new Pads();
  // sessionId -> the guest ids its verified account played as before (guest progress follows).
  private carried = new Map<string, string[]>();
  teams = new Teams();

  // sessionId -> a freshly minted guest key, handed over with that save's load answer.
  private minted = new Map<string, string>();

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
        void this.tellPlatform(client.sessionId, patch);
      } catch (err) {
        console.warn("[WorldRoom] saveProgress failed", err);
      }
    },
    // Party pads (pads.ts). `padPeek` { pad } -> `pad` { pad, group | null }, which everyone also
    // gets whenever that pad's group changes; `padJoin` { pad,
    // chapter, mode, friendsOnly, friends } -> `party` (to every member) or `partyDenied`
    // { reason }; `padLeave`. Starting sends each member `partyStart` { team, chapter, mode, size }.
    padPeek: (client: Client, msg: { pad?: unknown }) => {
      if (validPad(msg?.pad)) client.send("pad", this.padView(msg.pad));
    },
    padJoin: (client: Client, msg: JoinRequest) => {
      const p = this.state.players.get(client.sessionId);
      if (!p || p.inRun) return;
      if (this.pads.groupOf(client.sessionId)?.pad !== msg?.pad) this.leavePad(client.sessionId);
      const r = this.pads.join(client.sessionId, p.bid, msg, Date.now());
      if ("reason" in r) return client.send("partyDenied", { reason: r.reason });
      this.leaveTeam(client.sessionId);
      this.sendGroup(r.group);
    },
    padLeave: (client: Client) => this.leavePad(client.sessionId),
    // Co-op (coop.ts): `coopState` host -> team, `coopOp` member -> host, `coopRes` { to } host ->
    // member; all arrive with `from`. `coopLeave` = this shift is over; `coopYield` = the host's
    // tab is hidden.
    coopState: (client: Client, msg: unknown) => {
      const team = this.teams.teamOf(client.sessionId);
      if (!team || this.teams.hostOf(team) !== client.sessionId) return;
      this.relay(this.teams.members(team).filter((id) => id !== client.sessionId), "coopState", client, msg);
    },
    coopOp: (client: Client, msg: unknown) => {
      const team = this.teams.teamOf(client.sessionId);
      const host = this.teams.hostOf(team);
      if (team && host !== client.sessionId) this.relay([host], "coopOp", client, msg);
    },
    coopRes: (client: Client, msg: { to?: unknown }) => {
      const team = this.teams.teamOf(client.sessionId);
      if (!team || this.teams.hostOf(team) !== client.sessionId) return;
      if (typeof msg?.to === "string" && this.teams.members(team).includes(msg.to)) this.relay([msg.to], "coopRes", client, msg);
    },
    coopLeave: (client: Client) => this.leaveTeam(client.sessionId),
    coopYield: (client: Client) => this.announceHost(this.teams.yield(client.sessionId)),
    emote: (client: Client, msg: unknown) => {
      const p = this.state.players.get(client.sessionId);
      if (p) applyEmote(p, msg);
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
    // A watched rewarded ad: one more spin once Boxity confirms its token. `adSpinResult` { ok }.
    adSpin: async (client: Client, msg: { rewardToken?: unknown }) => {
      const p = this.state.players.get(client.sessionId);
      if (!p || !this.rewards.has(client.sessionId)) return client.send("adSpinResult", { ok: false });
      const ok = await verifyReward(msg?.rewardToken, AD_SPIN_PLACEMENT, p.bid);
      const s = this.rewards.get(client.sessionId); // the identity may have changed meanwhile
      if (!ok || !s) return client.send("adSpinResult", { ok: false });
      addSpin(s);
      client.send("wheel", this.wheelView(s));
      client.send("adSpinResult", { ok: true });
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
      if (!p) return;
      const was = p.inRun;
      applyStatus(p, msg);
      if (was && !p.inRun) this.leaveTeam(client.sessionId); // back from the run
    },
    setAvatar: (client: Client, msg: unknown) => {
      const p = this.state.players.get(client.sessionId);
      if (p) applyAvatar(p, msg);
    },
    // Re-states identity after a login/logout that happens AFTER join (a guest who signs in
    // mid-session). The server answers with progress/noProgress for the new identity.
    identify: (client: Client, msg: Identity & { pfp?: unknown }) => {
      const p = this.state.players.get(client.sessionId);
      if (!p) return;
      if (typeof msg?.username === "string") p.username = sanitizeName(msg.username);
      if (typeof msg?.pfp === "string") p.pfp = sanitizePfp(msg.pfp);
      if (typeof msg?.userId === "string" || typeof msg?.token === "string" || typeof msg?.guestKey === "string") void this.checkIdentity(client, p, msg);
    },
  };

  // Leaderboards (leaderboard.ts): everyone gets the top lists + their own places every
  // LEADERBOARD_EVERY_MS, and once right after their save loads.
  onCreate() {
    this.clock.setInterval(() => {
      for (const c of this.clients) void this.sendLeaderboard(c);
    }, LEADERBOARD_EVERY_MS);
    this.clock.setInterval(() => {
      for (const g of this.pads.due(Date.now())) this.startGroup(g);
    }, PARTY_TICK_MS);
  }

  private groupView(g: Group) {
    const members = g.members.map((id) => {
      const p = this.state.players.get(id);
      return { id, name: p?.username || "Player", pfp: p?.pfp || "" };
    });
    return { pad: g.pad, chapter: g.chapter, mode: g.mode, size: g.size, friendsOnly: g.friendsOnly, members, startsIn: Math.max(0, g.startAt - Date.now()) };
  }

  private toMembers(g: Group, type: string, msg: unknown) {
    for (const c of this.clients) if (g.members.includes(c.sessionId)) c.send(type, msg);
  }

  private padView(pad: number) {
    const g = this.pads.groups.get(pad);
    return { pad, group: g ? this.groupView(g) : null };
  }

  // A changed group: its members get `party`, and the whole lobby sees the pad (so a player still
  // picking on it can join, and the pad shows who is gathering there).
  private sendGroup(g: Group) {
    if (g.members.length) this.toMembers(g, "party", this.groupView(g));
    this.broadcast("pad", this.padView(g.pad));
  }

  private relay(to: string[], type: string, from: Client, msg: unknown) {
    if (!msg || typeof msg !== "object") return;
    for (const c of this.clients) if (to.includes(c.sessionId)) c.send(type, { ...msg, from: from.sessionId });
  }

  private announceHost(team: string) {
    if (!team) return;
    const host = this.teams.hostOf(team);
    for (const id of this.teams.members(team)) {
      const p = this.state.players.get(id);
      if (p) p.host = id === host;
    }
  }

  private leaveTeam(sessionId: string) {
    const team = this.teams.leave(sessionId);
    const p = this.state.players.get(sessionId);
    if (p) {
      p.team = "";
      p.host = false;
    }
    this.announceHost(team);
  }

  private leavePad(sessionId: string) {
    const g = this.pads.leave(sessionId, Date.now());
    if (g) this.sendGroup(g);
  }

  private startGroup(g: Group) {
    const team = `${this.roomId}-${g.pad}-${Date.now().toString(36)}`;
    for (const id of g.members) {
      this.leaveTeam(id);
      const p = this.state.players.get(id);
      if (p) p.team = team;
    }
    this.teams.create(team, g.members);
    this.announceHost(team);
    this.toMembers(g, "partyStart", { team, pad: g.pad, chapter: g.chapter, mode: g.mode, size: g.members.length });
    this.broadcast("pad", this.padView(g.pad)); // free again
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

  onJoin(client: Client, options?: Identity & { pfp?: string; pose?: unknown; status?: unknown; avatar?: string }) {
    const p = new PlayerState();
    p.username = sanitizeName(options?.username);
    p.pfp = sanitizePfp(options?.pfp);
    // Presence from the join options, so the others draw the newcomer right away.
    applyPose(p, options?.pose);
    applyStatus(p, options?.status);
    applyAvatar(p, options);
    this.state.players.set(client.sessionId, p);
    void this.checkIdentity(client, p, options ?? {});
  }

  // Settles who a session is. A Bloxity token is verified with the platform and only its answer is
  // used. Without a verified token the player is a guest, saved under the guest key this server
  // gave their browser (a new one is minted when they have none). Outside production a claimed
  // userId is taken, so local development and tests can save without Bloxity.
  private async checkIdentity(client: Client, p: PlayerState, who: Identity) {
    const n = (this.checks.get(client.sessionId) ?? 0) + 1;
    this.checks.set(client.sessionId, n);
    let userId = "";
    let bid = "";
    if (typeof who.token === "string" && who.token) {
      const user = await verifyToken(who.token);
      if (this.state.players.get(client.sessionId) !== p || this.checks.get(client.sessionId) !== n) return;
      if (user) {
        userId = user.id;
        bid = bareId(user.id);
        p.username = sanitizeName(user.name);
        // A new account may take over a guest save: Boxity's guests, then this browser's.
        this.carried.set(client.sessionId, [...user.carriedFrom, guestDoc(who.guestKey)].filter(Boolean));
      }
    } else if (process.env.NODE_ENV !== "production" && typeof who.userId === "string") {
      userId = who.userId;
      if (guestDoc(who.guestKey)) this.carried.set(client.sessionId, [guestDoc(who.guestKey)]);
    }
    if (!userId || userId.startsWith(GUEST_ID_PREFIX)) {
      if (typeof who.guestKey === "string") {
        let key = who.guestKey;
        if (!guestDoc(key)) this.minted.set(client.sessionId, (key = randomBytes(24).toString("hex")));
        userId = guestDoc(key);
      } else userId = "";
    }
    p.bid = bid;
    this.setUserId(client, p, userId);
  }

  // Platform leaderboards and Game Ribbons for a verified player's stored save.
  private async tellPlatform(sessionId: string, save: BadgeProgress) {
    const userId = this.userIds.get(sessionId);
    const bid = this.state.players.get(sessionId)?.bid;
    if (!userId || !bid || !canReport()) return;
    let r = this.reported.get(sessionId);
    if (!r) this.reported.set(sessionId, (r = { scores: "", badges: null, save: {} }));
    r.save = { ...r.save, ...save, bestRun: Math.min(r.save.bestRun || Infinity, save.bestRun || Infinity) };
    if (r.save.bestRun === Infinity) r.save.bestRun = 0;
    const scores = `${r.save.wins ?? 0}/${r.save.bestRun}`;
    if (scores !== r.scores) {
      r.scores = scores;
      await reportScores(userId, r.save.wins ?? 0, r.save.bestRun ?? 0);
    }
    r.badges ??= await ownedBadges(userId);
    const held = r.badges;
    const fresh = earnedBadges(r.save).filter((k) => !held.has(k));
    for (const k of fresh) held.add(k);
    if (!(await awardBadges(userId, fresh))) for (const k of fresh) held.delete(k);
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
    this.leavePad(sessionId);
    this.leaveTeam(sessionId);
    this.state.players.delete(sessionId);
    this.checks.delete(sessionId);
    this.carried.delete(sessionId);
    this.minted.delete(sessionId);
    this.reported.delete(sessionId);
    this.userIds.delete(sessionId);
    this.identified.delete(sessionId);
    this.loaded.delete(sessionId);
    this.rewards.delete(sessionId);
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

  // Applies a settled identity (checkIdentity): "" or a guest id (GUEST_ID_PREFIX) = guest.
  // Called from both onJoin and `identify`; answers with progress / noProgress / serverError.
  private setUserId(client: Client, p: PlayerState, raw: string) {
    let userId = raw.slice(0, 128);
    // Guests (client-made `guest-...` ids) get no identity: nothing is loaded or saved for them.
    if (userId.startsWith(GUEST_ID_PREFIX)) userId = "";
    const prev = this.userIds.get(client.sessionId) || "";
    // No change (e.g. a username-only identify) -- but the very first call must still answer.
    if (userId === prev && this.identified.has(client.sessionId)) return;
    this.identified.add(client.sessionId);
    this.reported.delete(client.sessionId);
    this.loaded.delete(client.sessionId); // no writes until the new identity's save is read
    this.rewards.delete(client.sessionId); // nor spins or daily claims
    p.signedIn = !!userId && !userId.startsWith(GUEST_DOC_PREFIX);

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
            stale.leave(REPLACED_CODE);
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

  // A new account takes over the progress of the first guest this browser played as (Boxity names
  // them). The guest save is marked used, so it can never be copied into a second account.
  private async carryGuest(sessionId: string, userId: string): Promise<PlayerDoc | null> {
    const players = getPlayers()!;
    for (const guest of this.carried.get(sessionId) ?? []) {
      const old = await players.findOne({ _id: guest });
      if (!old || old.carriedTo) continue;
      const marked = await players.updateOne({ _id: guest, carriedTo: { $exists: false } }, { $set: { carriedTo: userId } });
      if (!marked.modifiedCount) continue;
      const { _id, carriedTo, ...progress } = old;
      await players.updateOne({ _id: userId }, { $set: { ...progress, updatedAt: new Date() } }, { upsert: true });
      return { ...progress, _id: userId };
    }
    return null;
  }

  // Sends the saved doc to just this client so it can hydrate its state ("progress"), or
  // "noProgress" when there is nothing to load (new account, guest, or Mongo unset). A failed read
  // sends "serverError" and keeps saving off, so a save that could not be read is never overwritten.
  private async loadProgress(client: Client, userId: string, p: PlayerState) {
    const players = getPlayers();
    let doc: PlayerDoc | null = null;
    if (userId && players) {
      try {
        doc = (await players.findOne({ _id: userId })) ?? (await this.carryGuest(client.sessionId, userId));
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
    const guestKey = this.minted.get(client.sessionId);
    this.minted.delete(client.sessionId);
    if (!doc) client.send("noProgress", { persisted, serverTime: now, guestKey });
    else client.send("progress", { ...(sanitizeProgress(doc) ?? {}), persisted, serverTime: now, guestKey });
    client.send("wheel", this.wheelView(rewards));
    client.send("daily", this.dailyView(rewards));
    void this.sendLeaderboard(client);
    void this.tellPlatform(client.sessionId, doc ?? {});
  }
}
