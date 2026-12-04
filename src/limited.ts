import type { Application } from "express";

import { getLimited } from "./db.js";

// LIMITED shop items (the client's in-shop Tools tab, e.g. the Diamond Vacuum, "366/500 LEFT"):
// a worldwide stock shared by every player, so it lives on the server. Prices are run money
// (never premium currency); the client checks it can pay, claims one here, and only then
// spends and grants the item. Server-authoritative stock, client-authoritative ownership
// (like the rest of the save).
//
//   GET  /limited           -> { items: { id: { total, left } } }
//   GET  /limited/:id       -> { id, total, left }
//   POST /limited/:id/claim -> { ok: true, left } | { ok: false, reason: "unknown" | "soldOut" }
// The room carries the same (`limited`, `claimLimited` messages, WorldRoom.ts); the client
// prefers it when connected.
//
// With Mongo the claim is one atomic conditional $inc (no oversell across processes);
// without it the stock is kept in memory for this process.

export const LIMITED_ITEMS: Record<string, number> = {
  "diamond-vacuum": 500,
};

const memory = new Map<string, number>(); // id -> sold (no-DB fallback)

export async function soldOf(id: string): Promise<number> {
  const col = getLimited();
  if (!col) return memory.get(id) ?? 0;
  const doc = await col.findOne({ _id: id });
  return doc?.sold ?? 0;
}

export async function claim(id: string): Promise<{ ok: true; left: number } | { ok: false; reason: "unknown" | "soldOut" }> {
  const total = Object.hasOwn(LIMITED_ITEMS, id) ? LIMITED_ITEMS[id] : undefined;
  if (total === undefined) return { ok: false, reason: "unknown" };
  const col = getLimited();
  if (!col) {
    const sold = memory.get(id) ?? 0;
    if (sold >= total) return { ok: false, reason: "soldOut" };
    memory.set(id, sold + 1);
    return { ok: true, left: total - sold - 1 };
  }
  await col.updateOne({ _id: id }, { $setOnInsert: { sold: 0 } }, { upsert: true });
  const doc = await col.findOneAndUpdate({ _id: id, sold: { $lt: total } }, { $inc: { sold: 1 } }, { returnDocument: "after" });
  if (!doc) return { ok: false, reason: "soldOut" };
  return { ok: true, left: total - doc.sold };
}

const view = async (id: string) => {
  const total = LIMITED_ITEMS[id];
  return { id, total, left: Math.max(0, total - (await soldOf(id))) };
};

// Every item's stock: { id: { total, left } }.
export async function limitedItems(): Promise<Record<string, { total: number; left: number }>> {
  const items: Record<string, { total: number; left: number }> = {};
  for (const id of Object.keys(LIMITED_ITEMS)) {
    const v = await view(id);
    items[id] = { total: v.total, left: v.left };
  }
  return items;
}

export function limitedRoutes(app: Application): void {
  app.get("/limited", async (_req, res) => {
    try {
      res.json({ items: await limitedItems() });
    } catch (err) {
      console.warn("[limited] read failed", err);
      res.sendStatus(503);
    }
  });
  app.get("/limited/:id", async (req, res) => {
    if (!Object.hasOwn(LIMITED_ITEMS, req.params.id)) return void res.status(404).json({ ok: false, reason: "unknown" });
    try {
      res.json(await view(req.params.id));
    } catch (err) {
      console.warn("[limited] read failed", err);
      res.sendStatus(503);
    }
  });
  app.post("/limited/:id/claim", async (req, res) => {
    try {
      const r = await claim(req.params.id);
      res.status(r.ok ? 200 : "reason" in r && r.reason === "unknown" ? 404 : 409).json(r);
    } catch (err) {
      console.warn("[limited] claim failed", err);
      res.sendStatus(503);
    }
  });
}

// Test-only: forget the in-memory stock.
export function __resetLimitedMemory(): void {
  memory.clear();
}
