import { AVATAR_MAX_LEN, POSE_BOUNDS } from "./constants.js";
import type { PlayerState } from "./rooms/schema/WorldState.js";

// Presence: what the other clients need to draw a player in the lobby (client
// net/remotePlayers.js). Relayed through the roster as sent, only bounded here -- like the rest of
// the game it is client-authoritative and purely cosmetic.

const finite = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);
const clamp = (v: number, min: number, max: number) => Math.min(max, Math.max(min, v));

// `pose` { x, y, z, yaw, speed }: feet position (world m), heading (rad) and ground speed (m/s).
export function applyPose(p: PlayerState, msg: unknown): void {
  if (!msg || typeof msg !== "object") return;
  const m = msg as Record<string, unknown>;
  const b = POSE_BOUNDS;
  if (finite(m.x)) p.x = clamp(m.x, -b.xyz, b.xyz);
  if (finite(m.y)) p.y = clamp(m.y, -b.xyz, b.xyz);
  if (finite(m.z)) p.z = clamp(m.z, -b.xyz, b.xyz);
  if (finite(m.yaw)) p.yaw = Math.atan2(Math.sin(m.yaw), Math.cos(m.yaw));
  if (finite(m.speed)) p.speed = clamp(m.speed, 0, b.speed);
}

// `status` { inRun }: away in a run (the town), so not drawn in the lobby.
export function applyStatus(p: PlayerState, msg: unknown): void {
  const v = (msg as { inRun?: unknown })?.inRun;
  if (typeof v === "boolean") p.inRun = v;
}

// `emote` { id }: the Boxity emote the player is playing ("" = stopped). The id is opaque.
export function applyEmote(p: PlayerState, msg: unknown): void {
  const id = (msg as { id?: unknown })?.id;
  if (typeof id === "string" && /^[A-Za-z0-9]{0,32}$/.test(id)) p.emote = id;
}

// `setAvatar` { avatar }: the Bloxity look as an opaque JSON string ("" = default), length-capped.
export function applyAvatar(p: PlayerState, msg: unknown): void {
  const a = (msg as { avatar?: unknown })?.avatar;
  if (typeof a === "string" && a.length <= AVATAR_MAX_LEN) p.avatar = a;
}
