import assert from "assert";
import type { ColyseusTestServer } from "@colyseus/testing";

import type appConfig from "../src/app.config.js";
import { WorldState } from "../src/rooms/schema/WorldState.js";
import { __setPlayersForTest } from "../src/db.js";
import { WHEEL, WHEEL_COOLDOWN_MS } from "../src/constants.js";
import { rollSegment, spinWheel, wheelFrom } from "../src/wheel.js";
import { fakePlayers, sleep } from "./fakePlayers.js";
import { listen } from "./messages.js";
import { testServer } from "./server.js";

describe("spin wheel", () => {
  let colyseus: ColyseusTestServer<typeof appConfig>;
  before(async () => (colyseus = await testServer()));
  beforeEach(async () => await colyseus.cleanup());
  afterEach(() => __setPlayersForTest(null));

  it("uses the free spin first, then stored spins", () => {
    const now = WHEEL_COOLDOWN_MS * 10;
    const s = wheelFrom(null, now);
    assert.ok(spinWheel(s, now, 0));
    assert.strictEqual(s.wheelAt, now);
    assert.strictEqual(spinWheel(s, now + 1, 0), null);
    s.spins = 1;
    assert.ok(spinWheel(s, now + 2, 0));
    assert.strictEqual(s.spins, 0);
    assert.ok(spinWheel(s, now + WHEEL_COOLDOWN_MS, 0), "free again after the cooldown");
  });

  it("rolls segments by weight and adds a won spin", () => {
    assert.strictEqual(rollSegment(0), 0);
    assert.strictEqual(rollSegment(0.9999999), WHEEL.length - 1);
    const s = { spins: 0, wheelAt: 0 };
    assert.strictEqual(spinWheel(s, 1000, 0.9999999)?.kind, "spins");
    assert.strictEqual(s.spins, 1);
  });

  it("rolls on the server and saves, and a client save can't hand itself spins", async () => {
    const fake = fakePlayers([{ _id: "s1", cash: 5, spins: 0, wheelAt: Date.now(), version: 1, updatedAt: new Date() }]);
    __setPlayersForTest(fake);
    const room = await colyseus.createRoom<WorldState>("world", {});
    const c = await colyseus.connectTo(room, { userId: "s1" });
    const got = listen(c);
    fake.release();
    await sleep(150);

    c.send("spin");
    await sleep(100);
    assert.deepStrictEqual([got.last.spinResult.ok, got.last.spinResult.reason], [false, "none"]);

    c.send("buySpin");
    await sleep(100);
    assert.strictEqual(got.last.wheel.spins, 1);
    c.send("spin");
    await sleep(150);
    assert.ok(got.last.spinResult.ok);
    assert.strictEqual(got.last.spinResult.kind, WHEEL[got.last.spinResult.index].kind);
    const left = got.last.spinResult.spins;

    c.send("saveProgress", { spins: 99, wheelAt: 0 });
    await sleep(150);
    assert.strictEqual(fake.docs.get("s1")?.spins, left);
    assert.strictEqual(fake.docs.get("s1")?.cash, 5);
  });
});
