import assert from "assert";
import type { ColyseusTestServer } from "@colyseus/testing";

import type appConfig from "../src/app.config.js";
import { __setLimitedForTest, type LimitedDoc } from "../src/db.js";
import { LIMITED_ITEMS, __resetLimitedMemory, claim, soldOf } from "../src/limited.js";
import { testServer } from "./server.js";

// A tiny fake of the two collection calls limited.ts makes (upsert + conditional $inc).
function fakeLimited() {
  const docs = new Map<string, LimitedDoc>();
  return {
    docs,
    async findOne(q: { _id: string }) {
      return docs.get(q._id) ?? null;
    },
    async updateOne(q: { _id: string }, u: { $setOnInsert: { sold: number } }) {
      if (!docs.has(q._id)) docs.set(q._id, { _id: q._id, sold: u.$setOnInsert.sold });
    },
    async findOneAndUpdate(q: { _id: string; sold: { $lt: number } }, u: { $inc: { sold: number } }) {
      const d = docs.get(q._id);
      if (!d || !(d.sold < q.sold.$lt)) return null;
      d.sold += u.$inc.sold;
      return { ...d };
    },
  };
}

describe("limited stock", () => {
  let colyseus: ColyseusTestServer<typeof appConfig>;
  before(async () => (colyseus = await testServer()));
  beforeEach(() => __resetLimitedMemory());
  afterEach(() => __setLimitedForTest(null));

  it("counts down in memory without a database and refuses when sold out", async () => {
    const total = LIMITED_ITEMS["diamond-vacuum"];
    const first = await claim("diamond-vacuum");
    assert.deepStrictEqual(first, { ok: true, left: total - 1 });
    for (let i = 1; i < total; i++) await claim("diamond-vacuum");
    assert.deepStrictEqual(await claim("diamond-vacuum"), { ok: false, reason: "soldOut" });
    assert.strictEqual(await soldOf("diamond-vacuum"), total);
  });

  it("rejects unknown items", async () => {
    assert.deepStrictEqual(await claim("golden-toaster"), { ok: false, reason: "unknown" });
  });

  it("uses one conditional increment in Mongo, never overselling", async () => {
    const fake = fakeLimited();
    __setLimitedForTest(fake as never);
    fake.docs.set("diamond-vacuum", { _id: "diamond-vacuum", sold: LIMITED_ITEMS["diamond-vacuum"] - 1 });
    assert.deepStrictEqual(await claim("diamond-vacuum"), { ok: true, left: 0 });
    assert.deepStrictEqual(await claim("diamond-vacuum"), { ok: false, reason: "soldOut" });
  });

  it("serves the stock over HTTP", async () => {
    const base = `http://localhost:${colyseus.sdk.settings.port}`;
    const list = await (await fetch(`${base}/limited`)).json();
    assert.strictEqual(list.items["diamond-vacuum"].total, LIMITED_ITEMS["diamond-vacuum"]);
    const r = await fetch(`${base}/limited/diamond-vacuum/claim`, { method: "POST" });
    assert.strictEqual(r.status, 200);
    const body = await r.json();
    assert.strictEqual(body.ok, true);
    const missing = await fetch(`${base}/limited/nope/claim`, { method: "POST" });
    assert.strictEqual(missing.status, 404);
  });
});
