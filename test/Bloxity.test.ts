import assert from "assert";
import type { ColyseusTestServer } from "@colyseus/testing";

import type appConfig from "../src/app.config.js";
import { WorldState } from "../src/rooms/schema/WorldState.js";
import { __setPlayersForTest } from "../src/db.js";
import { __setFetchForTest } from "../src/bloxity.js";
import { fakePlayers, sleep } from "./fakePlayers.js";
import { listen } from "./messages.js";
import { testServer } from "./server.js";

describe("bloxity", () => {
  let colyseus: ColyseusTestServer<typeof appConfig>;
  const calls: { url: string; body: any }[] = [];
  const env = { ...process.env };
  before(async () => (colyseus = await testServer()));
  beforeEach(async () => {
    await colyseus.cleanup();
    calls.length = 0;
    __setFetchForTest((async (url: string, init: any) => {
      calls.push({ url, body: JSON.parse(init.body) });
      if (url.endsWith("/verify")) {
        const ok = init.headers.Authorization === "Bearer good";
        return { ok, json: async () => ({ user: { _id: "real1", username: "Rea" } }) };
      }
      return { ok: true, json: async () => ({ owned: {} }) };
    }) as any);
  });
  afterEach(() => {
    __setPlayersForTest(null);
    __setFetchForTest(null);
    process.env = { ...env };
  });

  async function join(options: object, fake: ReturnType<typeof fakePlayers>) {
    __setPlayersForTest(fake);
    const room = await colyseus.createRoom<WorldState>("world", {});
    const c = await colyseus.connectTo(room, options);
    const got = listen(c);
    fake.release();
    await sleep(200);
    return { room, c, got };
  }

  it("uses only the verified id, and reports its scores and ribbons", async () => {
    process.env.BLOXITY_REPORT_TOKEN = "r";
    process.env.BLOXITY_GAME_ID = "ice-cream-shop";
    const fake = fakePlayers([{ _id: "victim", cash: 5, version: 1, updatedAt: new Date() }]);
    const { room, c } = await join({ token: "good", userId: "victim", username: "Liar" }, fake);
    assert.strictEqual(room.state.players.get(c.sessionId)!.bid, "real1");
    c.send("saveProgress", { cash: 99, wins: 1, bestRun: 200 });
    await sleep(200);
    assert.strictEqual(fake.docs.get("victim")!.cash, 5);
    assert.strictEqual(fake.docs.get("real1")!.cash, 99);
    const report = calls.filter((x) => x.url.includes("/leaderboards/hosted/")).pop()!;
    assert.deepStrictEqual(report.body.scores.map((s: any) => [s.board, s.userId, s.score]), [["wins", "legion_real1", 1], ["fastest", "legion_real1", 200000]]);
    const awards = calls.filter((x) => x.url.endsWith("/award")).flatMap((x) => x.body.awards.map((a: any) => a.key));
    assert.deepStrictEqual(awards.sort(), ["first_win", "speedy", "welcome"]);
  });

  it("gives a spin only for a reward token Boxity confirms", async () => {
    __setFetchForTest((async (url: string, init: any) => {
      const body = JSON.parse(init.body);
      if (url.endsWith("/reward/verify")) return { ok: true, json: async () => ({ valid: body.rewardToken === "watched", placement: "wheel-spin" }) };
      return { ok: true, json: async () => ({ user: { _id: "ad1" } }) };
    }) as any);
    const fake = fakePlayers();
    const { c, got } = await join({ token: "good" }, fake);
    c.send("adSpin", { rewardToken: "forged" });
    await sleep(100);
    assert.strictEqual(got.last.adSpinResult.ok, false);
    c.send("adSpin", { rewardToken: "watched" });
    await sleep(100);
    assert.strictEqual(got.last.adSpinResult.ok, true);
    assert.strictEqual(fake.docs.get("ad1")?.spins, 1);
  });

  it("copies a guest's save into a new account once", async () => {
    __setFetchForTest((async (_url: string, init: any) => {
      const id = init.headers.Authorization.slice(7);
      return { ok: true, json: async () => ({ user: { _id: id }, carriedFrom: ["g1"] }) };
    }) as any);
    const fake = fakePlayers([{ _id: "g1", cash: 777, version: 1, updatedAt: new Date() }]);
    const a = await join({ token: "acc1" }, fake);
    assert.strictEqual(a.got.last.progress?.cash, 777);
    assert.strictEqual(fake.docs.get("g1")?.carriedTo, "acc1");
    const b = await colyseus.connectTo(a.room, { token: "acc2" });
    const got = listen(b);
    await sleep(200);
    assert.ok(!fake.docs.get("acc2")?.cash);
    assert.ok(!got.last.progress);
  });

  it("makes a refused token a guest, and ignores client ids in production", async () => {
    process.env.NODE_ENV = "production";
    const fake = fakePlayers();
    const a = await join({ token: "bad", userId: "victim" }, fake);
    assert.strictEqual(a.room.state.players.get(a.c.sessionId)!.signedIn, false);
    const b = await join({ userId: "victim" }, fake);
    assert.strictEqual(b.room.state.players.get(b.c.sessionId)!.signedIn, false);
  });
});
