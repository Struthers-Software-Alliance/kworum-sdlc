import { execFileSync } from "node:child_process";

export interface Author {
  name: string;
  email: string;
  commits: number;
  /** GitHub login when the email is a GitHub noreply address. */
  githubLogin?: string;
}

/** Thin, synchronous wrapper over the git CLI for one working directory. */
export class Git {
  constructor(readonly dir: string) {}

  run(args: string[]): string {
    try {
      return execFileSync("git", args, { cwd: this.dir, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trimEnd();
    } catch (e) {
      const err = e as { stderr?: string; message: string };
      throw new Error(`git ${args.join(" ")} failed: ${(err.stderr || err.message).trim()}`);
    }
  }

  tryRun(args: string[]): string | null {
    try {
      return this.run(args);
    } catch {
      return null;
    }
  }

  isRepo(): boolean {
    return this.tryRun(["rev-parse", "--is-inside-work-tree"]) === "true";
  }

  root(): string | null {
    return this.tryRun(["rev-parse", "--show-toplevel"]);
  }

  hasCommits(): boolean {
    return this.tryRun(["rev-parse", "--verify", "--quiet", "HEAD"]) !== null;
  }

  originUrl(): string | null {
    return this.tryRun(["remote", "get-url", "origin"]);
  }

  /** Commits origin has on a branch (as last fetched) that the local branch lacks; null without one or the other. */
  behindOrigin(branch: string): number | null {
    const n = this.tryRun(["rev-list", "--count", `refs/heads/${branch}..refs/remotes/origin/${branch}`]);
    return n === null ? null : Number(n);
  }

  currentBranch(): string | null {
    return this.tryRun(["branch", "--show-current"]) || null;
  }

  defaultBranch(): string | null {
    const head = this.tryRun(["symbolic-ref", "--short", "refs/remotes/origin/HEAD"]);
    if (head) return head.replace(/^origin\//, "");
    for (const b of ["main", "master", "trunk", "develop"]) {
      if (this.tryRun(["rev-parse", "--verify", "--quiet", `refs/heads/${b}`]) !== null) return b;
    }
    return this.currentBranch();
  }

  isClean(): boolean {
    return (this.tryRun(["status", "--porcelain"]) ?? "") === "";
  }

  commitCount(): number {
    return Number(this.tryRun(["rev-list", "--count", "HEAD"]) ?? 0);
  }

  lastCommitDate(): string | null {
    return this.tryRun(["log", "-1", "--format=%cI"]);
  }

  authors(limit = 5000): Author[] {
    const out = this.tryRun(["log", `-n${limit}`, "--format=%aN%x09%aE"]) ?? "";
    const byKey = new Map<string, Author>();
    for (const line of out.split("\n")) {
      const [name, email] = line.split("\t");
      if (!name || !email) continue;
      const key = email.toLowerCase();
      const a = byKey.get(key) ?? { name, email, commits: 0, githubLogin: githubLoginFromEmail(email) };
      a.commits++;
      byKey.set(key, a);
    }
    return [...byKey.values()]
      .filter((a) => !/\[bot\]|noreply@github\.com$|^bot@/i.test(a.email + a.name))
      .sort((a, b) => b.commits - a.commits || a.name.localeCompare(b.name));
  }

  /** Branch names in use: local branches and origin's branches as last fetched. Offline. */
  branchNames(): string[] {
    const refs = (this.tryRun(["for-each-ref", "--format=%(refname)", "refs/heads", "refs/remotes/origin"]) ?? "").split("\n");
    const names = refs.map((r) => r.replace(/^refs\/(heads|remotes\/origin)\//, "")).filter((n) => n && n !== "HEAD" && !n.startsWith("refs/"));
    return [...new Set(names)].sort();
  }

  /** Subjects of recent merge commits ("Merge pull request #12 from org/branch"). */
  recentMerges(n = 50): string[] {
    return (this.tryRun(["log", "--merges", `-n${n}`, "--format=%s"]) ?? "").split("\n").filter(Boolean);
  }

  /** Recent non-merge commit subjects. */
  recentSubjects(n = 50): string[] {
    return (this.tryRun(["log", "--no-merges", `-n${n}`, "--format=%s"]) ?? "").split("\n").filter(Boolean);
  }
}

export function githubLoginFromEmail(email: string): string | undefined {
  return /^(?:\d+\+)?([A-Za-z0-9-]+)@users\.noreply\.github\.com$/i.exec(email)?.[1];
}
