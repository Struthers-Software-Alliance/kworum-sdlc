/** Everything `init` / `adopt` can learn about a directory without asking. Read-only. */
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { basename, join, resolve } from "node:path";
import { parse as parseYaml } from "yaml";
import { Git, type Author } from "./git.js";

/** The CI workflow setup writes on GitHub (see render.ts renderWorkflow). */
export const WORKFLOW_PATH = ".github/workflows/kworum.yml";
import { parseRemote, type Remote } from "./remote.js";
import { firstParagraph, listFiles, scanCi, scanDocs, scanStack, type CiFacts, type DocFact, type StackFacts } from "./scan.js";

export interface RepoFacts {
  /** Repository root (git top level when inside a repository). */
  dir: string;
  exists: boolean;
  /** No files other than .git. */
  empty: boolean;
  git: {
    isRepo: boolean;
    hasCommits: boolean;
    clean: boolean;
    origin: Remote | null;
    defaultBranch: string | null;
    currentBranch: string | null;
    /** Commits origin's default branch (as last fetched) has that the local one lacks. */
    behind: number | null;
    commitCount: number;
    lastCommit: string | null;
    authors: Author[];
    /** Branch names in use, locally and on origin. */
    branches: string[];
    /** How work reached the default branch so far: pull-request merges and branch names. */
    conventions: { pullRequestMerges: number; branchSamples: string[] };
  };
  stack: StackFacts;
  ci: CiFacts;
  docs: DocFact[];
  has: { claudeMd: boolean; sdlcConfig: boolean; testingMd: boolean; teamReadme: boolean; workflow: boolean };
  /** The existing .kworum/config.yml, parsed (null when absent or not a YAML mapping). */
  config: Record<string, unknown> | null;
  guess: { name: string; description?: string };
}

export function gatherFacts(dirInput: string): RepoFacts {
  let dir = resolve(dirInput);
  const exists = existsSync(dir);
  const git = new Git(dir);
  const isRepo = exists && git.isRepo();
  if (isRepo) dir = resolve(git.root() ?? dir);
  const g = new Git(dir);
  const hasCommits = isRepo && g.hasCommits();
  const files = exists ? listFiles(dir) : [];
  const stack = scanStack(dir, files);
  const docs = scanDocs(dir, files);
  const merges = hasCommits ? g.recentMerges(100) : [];
  const branchSamples = [
    ...new Set(merges.map((s) => /^Merge pull request #\d+ from [^/]+\/(.+)$/.exec(s)?.[1]).filter((b): b is string => !!b)),
  ].slice(0, 5);
  const readme = docs.find((d) => /^readme\./i.test(d.path));
  const defaultBranch = hasCommits ? g.defaultBranch() : null;

  return {
    dir,
    exists,
    empty: !exists || readdirSync(dir).every((f) => f === ".git"),
    git: {
      isRepo,
      hasCommits,
      clean: isRepo ? g.isClean() : true,
      origin: isRepo && g.originUrl() ? parseRemote(g.originUrl()!) : null,
      defaultBranch,
      currentBranch: isRepo ? g.currentBranch() : null,
      behind: defaultBranch ? g.behindOrigin(defaultBranch) : null,
      commitCount: hasCommits ? g.commitCount() : 0,
      lastCommit: hasCommits ? g.lastCommitDate() : null,
      authors: hasCommits ? g.authors() : [],
      branches: isRepo ? g.branchNames() : [],
      conventions: { pullRequestMerges: merges.filter((s) => s.startsWith("Merge pull request #")).length, branchSamples },
    },
    stack,
    ci: scanCi(dir, files),
    docs,
    has: {
      claudeMd: files.includes("CLAUDE.md"),
      sdlcConfig: files.includes(".kworum/config.yml"),
      testingMd: files.includes(".claude/testing.md"),
      teamReadme: files.includes("docs/sdlc/README.md"),
      workflow: files.includes(WORKFLOW_PATH),
    },
    config: files.includes(".kworum/config.yml") ? readConfig(join(dir, ".kworum/config.yml")) : null,
    guess: {
      name: stack.manifest?.name?.replace(/^@[^/]+\//, "") || basename(dir),
      description: stack.manifest?.description || (readme ? firstParagraph(dir, readme.path) : undefined),
    },
  };
}

function readConfig(path: string): Record<string, unknown> | null {
  try {
    const v = parseYaml(readFileSync(path, "utf8")) as unknown;
    return v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}
