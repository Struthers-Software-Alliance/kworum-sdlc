/** GitHub account-level operations for `kworum init` / `kworum adopt`. */
import { Octokit } from "@octokit/rest";
import type { HostingProvider, Person, RepositoryInfo } from "@kworum-sdlc/core";
import { toPerson } from "./mapping.js";

type GhRepo = {
  owner: { login: string };
  name: string;
  html_url: string;
  clone_url: string;
  default_branch?: string | null;
  private: boolean;
  size?: number;
  pushed_at?: string | null;
  created_at?: string;
};

export class GitHubHosting implements HostingProvider {
  readonly backend = "github" as const;
  constructor(private readonly gh: Octokit) {}

  async currentUser(): Promise<Person> {
    return toPerson((await this.gh.users.getAuthenticated()).data);
  }

  async accounts(): Promise<string[]> {
    const me = await this.currentUser();
    const orgs = await this.gh.paginate(this.gh.orgs.listForAuthenticatedUser, { per_page: 100 });
    return [me.login, ...orgs.map((o) => o.login)];
  }

  async repository(owner: string, name: string): Promise<RepositoryInfo | null> {
    try {
      const { data } = await this.gh.repos.get({ owner, repo: name });
      return await this.info(data);
    } catch (e) {
      if ((e as { status?: number }).status === 404) return null;
      throw e;
    }
  }

  async createRepository(opts: { owner: string; name: string; description?: string; private: boolean }): Promise<RepositoryInfo> {
    const me = await this.currentUser();
    const common = { name: opts.name, description: opts.description, private: opts.private, auto_init: false, has_issues: true };
    const { data } =
      opts.owner.toLowerCase() === me.login.toLowerCase()
        ? await this.gh.repos.createForAuthenticatedUser(common)
        : await this.gh.repos.createInOrg({ org: opts.owner, ...common });
    return { ...(await this.info(data)), empty: true };
  }

  async contributors(owner: string, name: string): Promise<{ person: Person; contributions: number }[]> {
    try {
      const list = await this.gh.paginate(this.gh.repos.listContributors, { owner, repo: name, per_page: 100 });
      return list
        .filter((c) => c.login && c.type !== "Bot")
        .map((c) => ({ person: { login: c.login! }, contributions: c.contributions }));
    } catch (e) {
      // 204/409: empty repository; nothing to suggest.
      if ([204, 409].includes((e as { status?: number }).status ?? 0)) return [];
      throw e;
    }
  }

  private async info(r: GhRepo): Promise<RepositoryInfo> {
    let empty = false;
    try {
      await this.gh.repos.listCommits({ owner: r.owner.login, repo: r.name, per_page: 1 });
    } catch (e) {
      if ((e as { status?: number }).status === 409) empty = true; // "Git Repository is empty"
      else throw e;
    }
    return {
      owner: r.owner.login,
      name: r.name,
      webUrl: r.html_url,
      cloneUrl: r.clone_url,
      defaultBranch: empty ? null : (r.default_branch ?? null),
      private: r.private,
      empty,
    };
  }
}
