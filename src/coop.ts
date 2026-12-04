// Co-op runs (client run/coop.js): each team has one host, who simulates the shared shop. The
// server only picks the host and relays: snapshots from the host to the team, actions from members
// to the host, answers from the host back. The members' order is the party pad's join order.

export class Teams {
  private order = new Map<string, string[]>(); // team -> sessionIds, the host first

  create(team: string, members: string[]): void {
    this.order.set(team, [...members]);
  }

  teamOf(id: string): string {
    for (const [team, ids] of this.order) if (ids.includes(id)) return team;
    return "";
  }

  hostOf(team: string): string {
    return this.order.get(team)?.[0] ?? "";
  }

  members(team: string): string[] {
    return this.order.get(team) ?? [];
  }

  // Takes a player out. Returns their team ("" = none) so its host can be re-announced.
  leave(id: string): string {
    const team = this.teamOf(id);
    if (!team) return "";
    const rest = this.order.get(team)!.filter((m) => m !== id);
    if (rest.length) this.order.set(team, rest);
    else this.order.delete(team);
    return team;
  }

  // The host steps back (its tab is hidden): the next member takes over.
  yield(id: string): string {
    const team = this.teamOf(id);
    const ids = this.order.get(team);
    if (!ids || ids[0] !== id || ids.length < 2) return "";
    ids.push(ids.shift()!);
    return team;
  }
}
