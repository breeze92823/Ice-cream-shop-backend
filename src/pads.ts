import { PARTY_CHAPTERS, PARTY_FILL_MS, PARTY_FULL_MS, PARTY_MODES, PARTY_PADS } from "./constants.js";

// The lobby's party pads (client lobby/party.js). The players standing on one pad of one room are
// a group: the first picks the chapter and mode, the others join it. A full group starts after
// PARTY_FULL_MS, a part-filled one after PARTY_FILL_MS. Starting gives its members a team: in the
// run each client draws only its own team.

export interface Group {
  pad: number;
  chapter: number;
  mode: string;
  size: number;
  friendsOnly: boolean;
  friends: Set<string>; // the leader's friend ids (who may join when friendsOnly)
  members: string[]; // sessionIds, leader first
  startAt: number;
}

export interface JoinRequest {
  pad?: unknown;
  chapter?: unknown;
  mode?: unknown;
  friendsOnly?: unknown;
  friends?: unknown;
}

export const validPad = (v: unknown): v is number => Number.isInteger(v) && (v as number) >= 0 && (v as number) < PARTY_PADS;

export class Pads {
  groups = new Map<number, Group>();

  groupOf(id: string): Group | undefined {
    return [...this.groups.values()].find((g) => g.members.includes(id));
  }

  // Joins the pad's group, or starts one. `bid` is the player's verified Bloxity id ("" = none).
  // The caller leaves any other group first.
  join(id: string, bid: string, req: JoinRequest, now: number): { group: Group } | { reason: "invalid" | "full" | "friends" } {
    if (!validPad(req?.pad)) return { reason: "invalid" };
    let g = this.groups.get(req.pad);
    if (!g) {
      const size = typeof req.mode === "string" && Object.hasOwn(PARTY_MODES, req.mode) ? PARTY_MODES[req.mode] : 0;
      if (!size || !PARTY_CHAPTERS.includes(req.chapter as number)) return { reason: "invalid" };
      const friends = Array.isArray(req.friends) ? req.friends.filter((f): f is string => typeof f === "string" && f.length <= 128).slice(0, 500) : [];
      g = { pad: req.pad, chapter: req.chapter as number, mode: req.mode as string, size, friendsOnly: req.friendsOnly === true, friends: new Set(friends), members: [], startAt: now + PARTY_FILL_MS };
      this.groups.set(g.pad, g);
    } else if (!g.members.includes(id)) {
      if (g.members.length >= g.size) return { reason: "full" };
      if (g.friendsOnly && !(bid && g.friends.has(bid))) return { reason: "friends" };
    }
    if (!g.members.includes(id)) g.members.push(id);
    if (g.members.length >= g.size) g.startAt = Math.min(g.startAt, now + PARTY_FULL_MS);
    return { group: g };
  }

  // Takes a player off their pad. Returns the group they left (it may now be empty and gone).
  leave(id: string, now: number): Group | undefined {
    const g = this.groupOf(id);
    if (!g) return;
    const wasFull = g.members.length >= g.size;
    g.members = g.members.filter((m) => m !== id);
    if (!g.members.length) this.groups.delete(g.pad);
    else if (wasFull) g.startAt = now + PARTY_FILL_MS;
    return g;
  }

  // The groups whose countdown is over; they leave their pads.
  due(now: number): Group[] {
    const out = [...this.groups.values()].filter((g) => now >= g.startAt);
    for (const g of out) this.groups.delete(g.pad);
    return out;
  }
}
