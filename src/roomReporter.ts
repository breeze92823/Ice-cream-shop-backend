import { matchMaker } from "colyseus";

// Boxity's cross-pod room directory (docs.bloxity.io, "Show your live rooms"): every pod pushes its
// live rooms to the matchmaker about every 2 s, so Open Rooms, player counts, friend joins and
// join-by-id work across pods. A no-op unless Boxity hosting injected its variables, so it is safe
// locally. Install after listen(). Best effort: the directory tolerates gaps.

const EVERY_MS = 2000;

const target = () => {
  const { MATCHMAKER_REPORT_URL: base, BLOXITY_REPORT_TOKEN: token, BLOXITY_GAME_ID: gameId } = process.env;
  return base && token && gameId ? { url: `${base.replace(/\/$/, "")}/${gameId}/rooms`, token } : null;
};

export async function reportRooms(send: typeof fetch = fetch): Promise<void> {
  const to = target();
  if (!to) return;
  try {
    const rooms = (await matchMaker.query({})).map((room) => ({
      colyseusRoomId: room.roomId,
      name: room.name || undefined,
      clients: room.clients ?? 0,
      maxClients: room.maxClients ?? 0,
      locked: !!room.locked,
      private: !!room.private,
      started: !!(room.metadata as { started?: unknown } | undefined)?.started,
      metadata: room.metadata || undefined,
    }));
    await send(to.url, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${to.token}` },
      body: JSON.stringify({ podName: process.env.POD_NAME || process.env.HOSTNAME || "", players: rooms.reduce((n, r) => n + r.clients, 0), rooms }),
      signal: AbortSignal.timeout(4000),
    });
  } catch (err) {
    console.warn("[rooms] report failed", err);
  }
}

export function installRoomReporter(): void {
  if (!target()) return;
  setInterval(() => void reportRooms(), EVERY_MS).unref();
  void reportRooms();
}
