import assert from "assert";

import { AVATAR_MAX_LEN, POSE_BOUNDS } from "../src/constants.js";
import { applyAvatar, applyPose, applyStatus } from "../src/presence.js";
import { PlayerState } from "../src/rooms/schema/WorldState.js";

describe("presence", () => {
  it("bounds poses and ignores junk", () => {
    const p = new PlayerState();
    applyPose(p, { x: 1e9, y: 2, z: -1e9, yaw: Math.PI * 5, speed: -3 });
    assert.deepStrictEqual([p.x, p.y, p.z, p.speed], [POSE_BOUNDS.xyz, 2, -POSE_BOUNDS.xyz, 0]);
    assert.ok(Math.abs(Math.abs(p.yaw) - Math.PI) < 1e-3);
    applyPose(p, { x: NaN, y: "3" });
    assert.strictEqual(p.y, 2);
    applyPose(p, null);
  });

  it("takes only a boolean status and a short avatar", () => {
    const p = new PlayerState();
    applyStatus(p, { inRun: "yes" });
    assert.strictEqual(p.inRun, false);
    applyAvatar(p, { avatar: "{}" });
    applyAvatar(p, { avatar: "x".repeat(AVATAR_MAX_LEN + 1) });
    assert.strictEqual(p.avatar, "{}");
  });
});
