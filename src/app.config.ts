import cors from "cors";
import { defineServer, defineRoom, monitor, playground, WebSocketTransport } from "colyseus";

import { WorldRoom } from "./rooms/WorldRoom.js";
import { MAX_PAYLOAD_BYTES } from "./constants.js";
import { limitedRoutes } from "./limited.js";

const server = defineServer({
  // saveProgress carries the whole save and setAvatar the look: allow more than the 4 KB default.
  transport: new WebSocketTransport({ maxPayload: MAX_PAYLOAD_BYTES }),

  rooms: {
    // The client calls joinOrCreate("world", ...). Progress is shared across rooms via Mongo.
    world: defineRoom(WorldRoom),
  },

  express: (app) => {
    // Readiness/liveness probe required by Bloxity Legion.
    app.get("/health", (_req, res) => {
      res.sendStatus(200);
    });

    // Bloxity injects CLIENT_ORIGIN in deployed environments; wildcard
    // remains for local dev where the var isn't set.
    app.use(cors({
      origin: process.env.CLIENT_ORIGIN || "*",
    }));

    // LIMITED shop items' worldwide stock (limited.ts).
    limitedRoutes(app);

    // Dev-only tooling -- never expose in production.
    if (process.env.NODE_ENV !== "production") {
      app.use("/monitor", monitor());
      app.use("/", playground());
    }
  },
});

export default server;
