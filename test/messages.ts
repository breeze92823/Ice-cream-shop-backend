// Registers a handler for every message the room sends, keeping the latest of each (and a list of
// all of them), so a test only looks at what it needs.
const TYPES = ["progress", "noProgress", "serverError", "wheel", "spinResult", "daily", "dailyResult", "leaderboard", "limited", "limitedResult", "pad", "party", "partyDenied", "partyStart", "coopState", "coopOp", "coopRes", "adSpinResult"] as const;

export function listen(c: { onMessage: (type: string, fn: (m: any) => void) => void }) {
  const last: Record<string, any> = {};
  const all: Record<string, any[]> = {};
  for (const type of TYPES) {
    all[type] = [];
    c.onMessage(type, (m: any) => {
      last[type] = m;
      all[type].push(m);
    });
  }
  return { last, all };
}
