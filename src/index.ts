import { listen } from "@colyseus/tools";

import app from "./app.config.js";
import { connectDb } from "./db.js";
import { declareBadges } from "./bloxity.js";

// Player-progress persistence (src/db.ts) connects before the room accepts
// players; connectDb() itself never throws or hangs (degrades to "no persistence").
await connectDb();

// Game Ribbons are declared on every start (no-op without Bloxity hosting's env).
void declareBadges();

// Listens on PORT (or 2567).
listen(app);
