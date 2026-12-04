import assert from "assert";
import type { ColyseusTestServer } from "@colyseus/testing";

import type appConfig from "../src/app.config.js";
import { WorldState } from "../src/rooms/schema/WorldState.js";
import { PARTY_FILL_MS, PARTY_FULL_MS } from "../src/constants.js";
import { Pads } from "../src/pads.js";
import { sleep } from "./fakePlayers.js";
import { listen } from "./messages.js";
import { testServer } from "./server.js";

describe("party pads", () => {
  let colyseus: ColyseusTestServer<typeof appConfig>;
  before(async () => (colyseus = await testServer()));
  beforeEach(async () => await colyseus.cleanup());

  it("fills a group up to its mode and counts down", () => {
    const pads = new Pads();
    assert.ok("group" in pads.join("a", "", { pad: 0, chapter: 1, mode: "duo" }, 0));
    assert.strictEqual(pads.groups.get(0)!.startAt, PARTY_FILL_MS);
    pads.join("b", "", { pad: 0, chapter: 2, mode: "squad" }, 100);
    assert.deepStrictEqual([pads.groups.get(0)!.mode, pads.groups.get(0)!.startAt], ["duo", 100 + PARTY_FULL_MS]);
    assert.deepStrictEqual(pads.join("c", "", { pad: 0 }, 200), { reason: "full" });
    pads.leave("b", 300);
    assert.strictEqual(pads.groups.get(0)!.startAt, 300 + PARTY_FILL_MS);
    assert.strictEqual(pads.due(300 + PARTY_FILL_MS).length, 1);
    assert.strictEqual(pads.groups.size, 0);
  });

  it("keeps strangers out of a friends-only group and rejects junk", () => {
    const pads = new Pads();
    pads.join("a", "A", { pad: 1, chapter: 1, mode: "squad", friendsOnly: true, friends: ["F"] }, 0);
    assert.deepStrictEqual(pads.join("b", "X", { pad: 1 }, 0), { reason: "friends" });
    assert.deepStrictEqual(pads.join("c", "", { pad: 1 }, 0), { reason: "friends" });
    assert.ok("group" in pads.join("d", "F", { pad: 1 }, 0));
    assert.deepStrictEqual(pads.join("e", "", { pad: 99, chapter: 1, mode: "solo" }, 0), { reason: "invalid" });
    assert.deepStrictEqual(pads.join("e", "", { pad: 2, chapter: 1, mode: "toString" }, 0), { reason: "invalid" });
  });

  it("shows the whole lobby a pad as its group changes, so a player still picking can join", async () => {
    const room = await colyseus.createRoom<WorldState>("world", {});
    const [a, b] = await Promise.all(["a", "b"].map((n) => colyseus.connectTo(room, { userId: `guest-${n}`, username: n })));
    const [, gb] = [a, b].map(listen);
    b.send("padPeek", { pad: 3 }); // stepped on first: nobody yet
    await sleep(50);
    assert.strictEqual(gb.last.pad.group, null);
    a.send("padJoin", { pad: 3, chapter: 1, mode: "trio" });
    await sleep(50);
    assert.deepStrictEqual([gb.last.pad.pad, gb.last.pad.group.mode, gb.last.pad.group.members.length], [3, "trio", 1]);
    a.send("padJoin", { pad: 4, chapter: 1, mode: "duo" }); // moves on
    await sleep(50);
    assert.deepStrictEqual(gb.all.pad.slice(-2).map((m: any) => [m.pad, m.group?.mode ?? null]), [[3, null], [4, "duo"]]);
    a.send("padLeave");
    await sleep(50);
    assert.deepStrictEqual([gb.last.pad.pad, gb.last.pad.group], [4, null]);
  });

  it("gives the players on one pad one team, and others none", async function () {
    const room = await colyseus.createRoom<WorldState>("world", {});
    const [a, b, c] = await Promise.all(["a", "b", "c"].map((n) => colyseus.connectTo(room, { userId: `guest-${n}`, username: n })));
    const [ga, gb, gc] = [a, b, c].map(listen);
    a.send("padJoin", { pad: 0, chapter: 1, mode: "duo" });
    await sleep(50);
    b.send("padPeek", { pad: 0 });
    await sleep(50);
    assert.strictEqual(gb.last.pad.group.mode, "duo");
    b.send("padJoin", { pad: 0, chapter: 1, mode: "solo" });
    await sleep(100);
    assert.strictEqual(ga.last.party.members.length, 2);
    c.send("padJoin", { pad: 0, chapter: 1, mode: "duo" });
    await sleep(50);
    assert.strictEqual(gc.last.partyDenied.reason, "full");
    await sleep(PARTY_FULL_MS + 400);
    const team = ga.last.partyStart.team;
    assert.strictEqual(gb.last.partyStart.team, team);
    assert.strictEqual(room.state.players.get(b.sessionId)!.team, team);
    assert.strictEqual(room.state.players.get(c.sessionId)!.team, "");
    const pa = room.state.players.get(a.sessionId)!;
    const pb = room.state.players.get(b.sessionId)!;
    assert.deepStrictEqual([pa.host, pb.host], [true, false], "the first on the pad hosts");
    // Co-op relay: only the host's snapshots go out; actions reach the host.
    b.send("coopState", { state: 1 });
    c.send("coopOp", { op: "grab" });
    b.send("coopOp", { id: 1, op: "grab" });
    a.send("coopState", { state: 2 });
    await sleep(100);
    assert.deepStrictEqual([ga.all.coopState.length, gb.all.coopState.map((m: any) => m.state)], [0, [2]]);
    assert.deepStrictEqual(ga.all.coopOp.map((m: any) => [m.op, m.from]), [["grab", b.sessionId]]);
    a.send("coopRes", { to: b.sessionId, id: 1 });
    await sleep(100);
    assert.strictEqual(gb.last.coopRes.id, 1);
    a.send("coopYield");
    await sleep(100);
    assert.deepStrictEqual([pa.host, pb.host], [false, true]);
    a.send("coopYield");
    b.send("coopLeave");
    await sleep(100);
    assert.deepStrictEqual([pa.host, pb.host, pb.team], [true, false, ""]);
    a.send("status", { inRun: true });
    await sleep(50);
    a.send("status", { inRun: false });
    await sleep(50);
    assert.strictEqual(room.state.players.get(a.sessionId)!.team, "");
  });
});
