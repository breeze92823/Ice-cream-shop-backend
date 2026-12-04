import { schema, t, type SchemaType } from "@colyseus/schema";

// The live roster: who is in the room. Durable progress lives in Mongo (src/db.ts).
// To sync something new about a player, add a field here and accept it in a WorldRoom message.
export const PlayerState = schema(
  {
    username: t.string().default(""), // client-reported Bloxity displayName/username, not validated
    signedIn: t.boolean().default(false), // has a Bloxity id: only signed-in players are saved
    pfp: t.string().default(""), // Bloxity profile picture URL ("" = none)
    bid: t.string().default(""), // verified Bloxity id (chat bubbles match on it), "" = none
    team: t.string().default(""), // the party pad team, while in its run (pads.ts)
    host: t.boolean().default(false), // simulates its team's shared shop (coop.ts)
    emote: t.string().default(""), // Boxity emote id being played, "" = none
    // Presence (presence.ts, `pose` / `status` / `setAvatar`): what the others draw in the lobby.
    x: t.float64().default(0), // feet position, world m
    y: t.float64().default(0),
    z: t.float64().default(0),
    yaw: t.float32().default(0), // heading, rad
    speed: t.float32().default(0), // ground speed, m/s
    inRun: t.boolean().default(false), // away in a run
    avatar: t.string().default(""), // Bloxity look JSON { equipped, proportions, skin }, "" = default
  },
  "PlayerState",
);
export type PlayerState = SchemaType<typeof PlayerState>;

export const WorldState = schema(
  {
    players: t.map(PlayerState), // keyed by sessionId
  },
  "WorldState",
);
export type WorldState = SchemaType<typeof WorldState>;
