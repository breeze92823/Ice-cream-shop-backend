import assert from "assert";
import type { ColyseusTestServer } from "@colyseus/testing";

import type appConfig from "../src/app.config.js";
import { WorldState } from "../src/rooms/schema/WorldState.js";
import { __setPlayersForTest } from "../src/db.js";
import { fakePlayers, sleep } from "./fakePlayers.js";
import { listen } from "./messages.js";
import { testServer } from "./server.js";

describe("progress", () => {
  let colyseus: ColyseusTestServer<typeof appConfig>;
  before(async () => (colyseus = await testServer()));
  beforeEach(async () => await colyseus.cleanup());
  afterEach(() => __setPlayersForTest(null));

  async function join(options: object) {
    const room = await colyseus.createRoom<WorldState>("world", {});
    const c = await colyseus.connectTo(room, options);
    return { room, c, got: listen(c) };
  }

  it("sends a saved player their progress and saves what they send back", async () => {
    const fake = fakePlayers([{ _id: "u1", cash: 5000, upgrades: { speed: 2 }, bestRun: 200, spins: 3, version: 1, updatedAt: new Date() }]);
    __setPlayersForTest(fake);
    const { c, got } = await join({ userId: "u1", username: "Ann" });
    fake.release();
    await sleep(150);
    assert.strictEqual(got.last.progress?.cash, 5000);
    assert.deepStrictEqual(got.last.progress?.upgrades, { speed: 2 });
    assert.strictEqual(got.last.progress?.persisted, true);
    assert.strictEqual(got.last.wheel?.spins, 3);

    c.send("saveProgress", { cash: 7000, wins: 1, bestRun: 250, items: { hearts: 2, spins: 99 }, tools: { owned: { bucket: 1 }, equipped: "bucket" }, hack: 1 });
    await sleep(150);
    const doc = fake.docs.get("u1")! as any;
    assert.strictEqual(doc.cash, 7000);
    assert.strictEqual(doc.wins, 1);
    assert.deepStrictEqual(doc.items, { hearts: 2 }, "spins are the server's");
    assert.strictEqual(doc.spins, 3);
    assert.strictEqual(doc.tools.owned.bucket, 1);
    assert.strictEqual(doc.bestRun, 200, "the best time never gets worse");
    assert.strictEqual(doc.username, "Ann");
    assert.ok(!("hack" in doc));
  });

  it("creates a new account's save and never saves a guest", async () => {
    const fake = fakePlayers();
    __setPlayersForTest(fake);
    const { room, c, got } = await join({ userId: "new1" });
    fake.release();
    await sleep(150);
    assert.strictEqual(got.last.noProgress?.persisted, true);
    c.send("saveProgress", { cash: 10 });
    await sleep(150);
    assert.strictEqual(fake.docs.get("new1")?.cash, 10);

    const guest = await colyseus.connectTo(room, { userId: "guest-abc" });
    listen(guest);
    await sleep(150);
    guest.send("saveProgress", { cash: 99 });
    await sleep(150);
    assert.strictEqual(fake.docs.size, 1, "a guest is never written");
    assert.strictEqual(room.state.players.get(guest.sessionId)?.signedIn, false);
  });

  it("saves a guest under a key the server minted, and carries it into a new account", async () => {
    process.env.NODE_ENV = "production";
    try {
      const fake = fakePlayers();
      __setPlayersForTest(fake);
      const { room, c, got } = await join({ guestKey: "" });
      fake.release();
      await sleep(150);
      const key = got.last.noProgress?.guestKey;
      assert.match(key, /^[a-f0-9]{48}$/);
      c.send("saveProgress", { cash: 321 });
      await sleep(150);
      const [id] = [...fake.docs.keys()];
      assert.ok(id.startsWith("guest:") && !id.includes(key));
      assert.strictEqual(room.state.players.get(c.sessionId)?.signedIn, false);

      // The same browser again gets its save back; a made-up key shape gets a new one. (Fresh
      // gates, so the listeners are in place before the loads answer.)
      const next = fakePlayers([...fake.docs.values()]);
      __setPlayersForTest(next);
      const again = await colyseus.connectTo(room, { guestKey: key });
      const a = listen(again);
      const junk = await colyseus.connectTo(room, { guestKey: "../x" });
      const j = listen(junk);
      next.release();
      await sleep(200);
      assert.strictEqual(a.last.progress?.cash, 321);
      assert.ok(!a.last.progress?.guestKey);
      assert.ok(j.last.noProgress?.guestKey);
    } finally {
      delete process.env.NODE_ENV;
    }
  });

  it("moves a guest's save into a new account once", async () => {
    const fake = fakePlayers();
    __setPlayersForTest(fake);
    const { c, got } = await join({ guestKey: "a".repeat(48) });
    fake.release();
    await sleep(150);
    c.send("saveProgress", { cash: 55 });
    await sleep(150);
    c.send("identify", { userId: "acc", guestKey: "a".repeat(48) });
    await sleep(200);
    assert.strictEqual(got.last.progress?.cash, 55);
    assert.strictEqual(fake.docs.get("acc")?.cash, 55);
  });

  it("loads the new identity when a guest signs in mid-session", async () => {
    const fake = fakePlayers([{ _id: "u2", cash: 42, version: 1, updatedAt: new Date() }]);
    __setPlayersForTest(fake);
    const { room, c, got } = await join({ userId: "guest-x" });
    fake.release();
    await sleep(150);
    c.send("identify", { userId: "u2", username: "Bea" });
    await sleep(150);
    assert.strictEqual(got.last.progress?.cash, 42);
    assert.strictEqual(room.state.players.get(c.sessionId)?.signedIn, true);
  });

  it("keeps saving off when the save could not be read", async () => {
    const fake = fakePlayers([{ _id: "u3", cash: 1e9, version: 1, updatedAt: new Date() }]);
    (fake as any).findOne = async () => {
      await fake.gate;
      throw new Error("down");
    };
    __setPlayersForTest(fake);
    const { c, got } = await join({ userId: "u3" });
    fake.release();
    await sleep(150);
    assert.ok(got.last.serverError);
    c.send("saveProgress", { cash: 0 });
    await sleep(150);
    assert.strictEqual(fake.docs.get("u3")!.cash, 1e9, "the unread save is never overwritten");
  });
});
