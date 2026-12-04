import assert from "assert";
import type { ColyseusTestServer } from "@colyseus/testing";

import type appConfig from "../src/app.config.js";
import { ROOM_MAX_CLIENTS } from "../src/constants.js";
import { reportRooms } from "../src/roomReporter.js";
import { sleep } from "./fakePlayers.js";
import { listen } from "./messages.js";
import { testServer } from "./server.js";

describe("room reporting", () => {
  let colyseus: ColyseusTestServer<typeof appConfig>;
  const env = { ...process.env };
  before(async () => (colyseus = await testServer()));
  beforeEach(async () => await colyseus.cleanup());
  afterEach(() => void (process.env = { ...env }));

  it("pushes the live rooms and their player counts, and nothing without hosting's variables", async () => {
    const sent: { url: string; body: any }[] = [];
    const send = (async (url: string, init: any) => void sent.push({ url, body: JSON.parse(init.body) })) as any;
    const room = await colyseus.createRoom("world", {});
    for (const n of ["a", "b"]) listen(await colyseus.connectTo(room, { userId: `guest-${n}` }));
    await sleep(100);
    await reportRooms(send);
    assert.strictEqual(sent.length, 0);

    Object.assign(process.env, { MATCHMAKER_REPORT_URL: "https://mm.test/report/", BLOXITY_REPORT_TOKEN: "t", BLOXITY_GAME_ID: "ice-cream-shop" });
    await reportRooms(send);
    assert.strictEqual(sent[0].url, "https://mm.test/report/ice-cream-shop/rooms");
    assert.strictEqual(sent[0].body.players, 2);
    const mine = sent[0].body.rooms.find((r: any) => r.colyseusRoomId === room.roomId);
    assert.deepStrictEqual([mine.clients, mine.maxClients, mine.private], [2, ROOM_MAX_CLIENTS, false]);
  });
});
