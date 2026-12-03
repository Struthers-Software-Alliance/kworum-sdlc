import type { RepoConfig } from "./config.js";
import type { TrackerProvider } from "./providers.js";
import type { Person, Role } from "./types.js";
import { ROLES } from "./types.js";

export const sameLogin = (a: string | undefined | null, b: string | undefined | null) =>
  !!a && !!b && a.toLowerCase() === b.toLowerCase();

/**
 * Resolves roles to people from the repo config. A role is a backend group reference
 * ("@org/team", resolved through the tracker), a login, or a list mixing both.
 */
export class RoleDirectory {
  private cache = new Map<Role, Promise<Person[]>>();

  constructor(
    private readonly roles: RepoConfig["roles"],
    private readonly tracker: Pick<TrackerProvider, "resolveGroup">,
  ) {}

  membersOf(role: Role): Promise<Person[]> {
    let p = this.cache.get(role);
    if (!p) {
      p = this.resolve(role);
      this.cache.set(role, p);
    }
    return p;
  }

  async rolesOf(login: string): Promise<Role[]> {
    const out: Role[] = [];
    for (const role of ROLES) {
      const members = await this.membersOf(role);
      if (members.some((m) => sameLogin(m.login, login))) out.push(role);
    }
    return out;
  }

  private async resolve(role: Role): Promise<Person[]> {
    const ref = this.roles[role];
    if (!ref) return [];
    const out: Person[] = [];
    for (const entry of Array.isArray(ref) ? ref : [ref]) {
      // "@org/team" is a backend group; anything else is a login.
      const members = entry.startsWith("@") ? await this.tracker.resolveGroup(entry) : [{ login: entry }];
      for (const m of members) if (!out.some((o) => sameLogin(o.login, m.login))) out.push(m);
    }
    return out;
  }
}
