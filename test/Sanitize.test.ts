import assert from "assert";

import { CASH_MAX, MAP_MAX } from "../src/constants.js";
import { sanitizeProgress } from "../src/sanitize.js";

describe("sanitize", () => {
  it("bounds numbers and drops unknown or server-owned fields", () => {
    const out = sanitizeProgress({ cash: 1e30, wins: -4, bestRun: 0, spins: 9, wheelAt: 1, dailyStreak: 7, _id: "x" })!;
    assert.deepStrictEqual(out, { cash: CASH_MAX, wins: 0 });
  });

  it("keeps only slug keys, bounded, and an owned equipped class and tool", () => {
    const many = Object.fromEntries(Array.from({ length: MAP_MAX + 10 }, (_, i) => [`u${i}`, 1]));
    const out = sanitizeProgress({
      upgrades: many,
      items: { hearts: 2.7, "a.b": 1, revives: "3" },
      owned: { starter: true, blaster: false },
      classesOwned: { runner: true },
      cls: "tank",
      tools: { owned: { bucket: 0 }, equipped: "diamond" },
    })!;
    assert.strictEqual(Object.keys(out.upgrades!).length, MAP_MAX);
    assert.deepStrictEqual(out.items, { hearts: 2 });
    assert.deepStrictEqual(out.owned, { starter: true });
    assert.strictEqual(out.cls, undefined);
    assert.strictEqual(out.tools, undefined);
  });

  it("rejects anything but an object", () => {
    assert.strictEqual(sanitizeProgress(null), null);
    assert.strictEqual(sanitizeProgress([1]), null);
  });
});
