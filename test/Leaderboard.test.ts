import assert from "assert";
import type { ColyseusTestServer } from "@colyseus/testing";

import type appConfig from "../src/app.config.js";
import { WorldState } from "../src/rooms/schema/WorldState.js";
import { __setPlayersForTest, type PlayerDoc } from "../src/db.js";
import { LEADERBOARD_SIZE } from "../src/constants.js";
import { __resetLeaderboardForTest } from "../src/leaderboard.js";
import { fakePlayers, sleep } from "./fakePlayers.js";
import { listen } from "./messages.js";
import { testServer } from "./server.js";

const doc = (id: string, f: Partial<PlayerDoc>): PlayerDoc => ({ _id: id, version: 1, updatedAt: new Date(), ...f });

describe("leaderboard", () => {
  let colyseus: ColyseusTestServer<typeof appConfig>;
  before(async () => (colyseus = await testServer()));
  beforeEach(async () => {
    await colyseus.cleanup();
    __resetLeaderboardForTest();
  });
  afterEach(() => __setPlayersForTest(null));

  async function boardFor(seed: PlayerDoc[], userId: string) {
    const fake = fakePlayers(seed);
    __setPlayersForTest(fake);
    const room = await colyseus.createRoom<WorldState>("world", {});
    const c = await colyseus.connectTo(room, { userId });
    const got = listen(c);
    fake.release();
    await sleep(200);
    return got.last.leaderboard;
  }

  it("ranks most wins and fastest runs, with the player's own places", async () => {
    const got = await boardFor(
      [
        doc("u1", { username: "Ann", wins: 3, bestRun: 300 }),
        doc("u2", { username: "Bo", wins: 9, bestRun: 200 }),
        ...Array.from({ length: 15 }, (_, i) => doc(`x${i}`, { username: `P${i}`, wins: 100 + i })),
      ],
      "u1",
    );
    assert.strictEqual(got.boards.wins.length, LEADERBOARD_SIZE);
    assert.deepStrictEqual(got.boards.wins[0], { name: "P14", value: 114 });
    assert.deepStrictEqual(got.boards.bestRun, [{ name: "Bo", value: 200 }, { name: "Ann", value: 300 }]);
    assert.deepStrictEqual(got.mine, { wins: { rank: 17, value: 3 }, bestRun: { rank: 2, value: 300 } });
  });

  it("gives a player with no save the lists and no places", async () => {
    const got = await boardFor([doc("u1", { username: "Ann", wins: 3 })], "u9");
    assert.deepStrictEqual(got.boards.wins, [{ name: "Ann", value: 3 }]);
    assert.deepStrictEqual(got.mine, { wins: null, bestRun: null });
  });
});
