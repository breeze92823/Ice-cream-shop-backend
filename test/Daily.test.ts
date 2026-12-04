import assert from "assert";
import type { ColyseusTestServer } from "@colyseus/testing";

import type appConfig from "../src/app.config.js";
import { WorldState } from "../src/rooms/schema/WorldState.js";
import { __setPlayersForTest } from "../src/db.js";
import { DAILY_COOLDOWN_MS, DAILY_DAYS, DAILY_RESET_MS } from "../src/constants.js";
import { claimDaily, readDaily } from "../src/daily.js";
import { fakePlayers, sleep } from "./fakePlayers.js";
import { listen } from "./messages.js";
import { testServer } from "./server.js";

describe("daily reward", () => {
  let colyseus: ColyseusTestServer<typeof appConfig>;
  before(async () => (colyseus = await testServer()));
  beforeEach(async () => await colyseus.cleanup());
  afterEach(() => __setPlayersForTest(null));

  it("counts a streak, waits out the cooldown and restarts after a long gap", () => {
    let now = DAILY_RESET_MS * 10;
    const s = readDaily(null, now);
    assert.strictEqual(claimDaily(s, now), 0);
    assert.strictEqual(claimDaily(s, now + 1000), null);
    for (let day = 1; day <= DAILY_DAYS; day++) assert.strictEqual(claimDaily(s, (now += DAILY_COOLDOWN_MS)), day % DAILY_DAYS);
    assert.strictEqual(claimDaily(s, now + DAILY_RESET_MS), 0);
  });

  it("claims on the server and stores it", async () => {
    const fake = fakePlayers([{ _id: "d1", dailyStreak: 2, dailyAt: Date.now() - DAILY_COOLDOWN_MS - 1000, version: 1, updatedAt: new Date() }]);
    __setPlayersForTest(fake);
    const room = await colyseus.createRoom<WorldState>("world", {});
    const c = await colyseus.connectTo(room, { userId: "d1" });
    const got = listen(c);
    fake.release();
    await sleep(150);
    c.send("claimDaily");
    await sleep(100);
    c.send("claimDaily");
    await sleep(100);
    const [first, second] = got.all.dailyResult;
    assert.deepStrictEqual([first.ok, first.day], [true, 2]);
    assert.deepStrictEqual([second.ok, second.reason], [false, "locked"]);
    assert.strictEqual(fake.docs.get("d1")?.dailyStreak, 3);
  });
});
