/**
 * A product built in several code repositories (ADR-014). One repository is the home: its
 * configuration (tracker, roles, policy, workflow, document types) is the product's, and its
 * `repositories` lists the others. Each code repository's configuration `extends` the home and
 * holds only what is its own. The core sees all of them as one RepositorySet.
 */
import type { RepoProvider } from "./providers.js";
import type { Deployment, PullRequestInfo, PullRequestRef, ReviewVerdict, WorkItemRef } from "./types.js";

/** Where a repository is: on a hosting service (`github:my-org/shop`), or a folder. */
export type RepositorySource = { kind: "hosted"; backend: string; name: string; ref?: string } | { kind: "path"; path: string };

/** Parse `extends` or a `repositories` entry: `<backend>:<name>[@<ref>]`, or a folder path. */
export function repositorySource(spec: string, setting: string): RepositorySource {
  const s = spec.trim();
  const drive = /^[a-z]:[\\/]/i.test(s);
  const hosted = drive ? null : /^([a-z][a-z-]+):([^@\s]+)(?:@(\S+))?$/.exec(s);
  if (hosted) return { kind: "hosted", backend: hosted[1]!, name: hosted[2]!, ...(hosted[3] ? { ref: hosted[3] } : {}) };
  if (!s || (!drive && /^[a-z][a-z-]*:/i.test(s))) {
    throw new Error(`${setting} "${spec}" is not a repository: write <backend>:<name> (for example github:my-org/shop) or a folder path.`);
  }
  return { kind: "path", path: s };
}

export function describeRepository(s: RepositorySource): string {
  return s.kind === "hosted" ? `${s.backend}:${s.name}${s.ref ? `@${s.ref}` : ""}` : s.path;
}

/** Settings a code repository holds for itself: never taken from the home. */
export const OWN_SETTINGS = ["repo", "stack", "context", "exports"] as const;
/** Settings a code repository may set to differ from the home's. */
export const OVERRIDABLE_SETTINGS = ["environments", "release"] as const;
/** Policy settings a code repository may set to differ from the home's. */
export const OVERRIDABLE_POLICY = ["prValidate"] as const;

type Raw = Record<string, unknown>;
const isObject = (v: unknown): v is Raw => !!v && typeof v === "object" && !Array.isArray(v);

/**
 * What is wrong with a code repository's configuration that extends a home: settings that are the
 * product's (they must be the same in every repository, so they live in the home), and a missing
 * `repo`. Empty when it is fine.
 */
export function extendsProblems(local: Raw, home: string): string[] {
  const allowed = new Set<string>(["version", "extends", ...OWN_SETTINGS, ...OVERRIDABLE_SETTINGS, "policy"]);
  const shared: string[] = Object.keys(local).filter((k) => !allowed.has(k));
  if (isObject(local.policy)) {
    shared.push(...Object.keys(local.policy).filter((k) => !(OVERRIDABLE_POLICY as readonly string[]).includes(k)).map((k) => `policy.${k}`));
  }
  const problems = shared.map(
    (k) => `\`${k}\` is the product's, set in its home (${home}): every repository applies the same, so remove it here and change it there.`,
  );
  if (!isObject(local.repo)) problems.push("`repo` must name this repository: a repository that extends a home describes only itself.");
  return problems;
}

/** Problems with a home's own configuration as a home. */
export function homeProblems(home: Raw, source: string): string[] {
  return home.extends !== undefined
    ? [`${source} extends ${String(home.extends)}: a home cannot extend another. Point this repository's \`extends\` at ${String(home.extends)} instead.`]
    : [];
}

function deepMerge(base: unknown, over: unknown): unknown {
  if (!isObject(base) || !isObject(over)) return over === undefined ? base : over;
  const out: Raw = { ...base };
  for (const [k, v] of Object.entries(over)) out[k] = deepMerge(base[k], v);
  return out;
}

/**
 * A code repository's effective configuration: the home's, with this repository's own settings
 * and overrides. The home's own `repo`, `stack`, `context` and `exports` describe the home, so
 * they are dropped; `repositories` is kept, so every repository knows the product's others.
 */
export function mergeProductConfig(home: Raw, local: Raw): Raw {
  const out: Raw = { ...home };
  for (const k of OWN_SETTINGS) {
    if (k in local) out[k] = local[k];
    else delete out[k];
  }
  for (const k of OVERRIDABLE_SETTINGS) if (k in local) out[k] = deepMerge(home[k], local[k]);
  if (isObject(local.policy)) {
    const policy: Raw = isObject(home.policy) ? { ...home.policy } : {};
    for (const k of OVERRIDABLE_POLICY) if (k in local.policy) policy[k] = local.policy[k];
    out.policy = policy;
  }
  out.extends = local.extends;
  return out;
}

/** One repository of the product, by the name its pull requests are shown with. */
export interface NamedRepository {
  name: string;
  provider: RepoProvider;
}

/**
 * The product's repositories as one RepoProvider: the one this runs in (`here`) and the others.
 * Branches, new pull requests, deployments and release notes are here's. A pull request is read
 * and reviewed in its own repository (its ref's `repository`). An item's pull requests are looked
 * up in all of them. A file on the default branch is read from the first repository that has it,
 * here first; a file on a branch, from here.
 */
export class RepositorySet implements RepoProvider {
  readonly backend: RepoProvider["backend"];
  readonly publishReleaseNotes?: (tag: string, notes: string) => Promise<string | null>;
  readonly closingReference?: (item: WorkItemRef) => string;

  constructor(
    readonly here: NamedRepository,
    readonly others: NamedRepository[],
  ) {
    this.backend = here.provider.backend;
    const p = here.provider;
    if (p.publishReleaseNotes) this.publishReleaseNotes = (tag, notes) => p.publishReleaseNotes!(tag, notes);
    if (p.closingReference) this.closingReference = (item) => p.closingReference!(item);
  }

  /** Whether a pull request is in the repository this runs in. */
  isHere(ref: PullRequestRef): boolean {
    return !ref.repository || ref.repository === this.here.name;
  }

  /** The repository a pull request is in. */
  repositoryOf(ref: PullRequestRef): RepoProvider {
    if (this.isHere(ref)) return this.here.provider;
    const other = this.others.find((r) => r.name === ref.repository);
    if (!other) throw new Error(`${ref.display} is in ${ref.repository}, which is not one of this product's repositories (${this.names().join(", ")}).`);
    return other.provider;
  }

  names(): string[] {
    return [this.here.name, ...this.others.map((r) => r.name)];
  }

  private tagged(name: string, pr: PullRequestInfo): PullRequestInfo {
    return { ...pr, ref: { ...pr.ref, repository: name } };
  }

  private nameOf(ref: PullRequestRef): string {
    return this.isHere(ref) ? this.here.name : ref.repository!;
  }

  createBranch(name: string, from?: string): Promise<void> {
    return this.here.provider.createBranch(name, from);
  }

  async openPullRequest(pr: Parameters<RepoProvider["openPullRequest"]>[0]): Promise<PullRequestRef> {
    return { ...(await this.here.provider.openPullRequest(pr)), repository: this.here.name };
  }

  async pullRequest(ref: PullRequestRef): Promise<PullRequestInfo> {
    return this.tagged(this.nameOf(ref), await this.repositoryOf(ref).pullRequest(ref));
  }

  async pullRequestsFor(item: WorkItemRef): Promise<PullRequestInfo[]> {
    const all = await Promise.all([this.here, ...this.others].map(async (r) => (await r.provider.pullRequestsFor(item)).map((p) => this.tagged(r.name, p))));
    return all.flat();
  }

  deployments(q: { environment: string; limit?: number }): Promise<Deployment[]> {
    return this.here.provider.deployments(q);
  }

  mergeCommit(pr: PullRequestRef): Promise<string | null> {
    return this.repositoryOf(pr).mergeCommit(pr);
  }

  includesCommit(commit: string, head: string): Promise<boolean> {
    return this.here.provider.includesCommit(commit, head);
  }

  async readFile(path: string, branch?: string): Promise<string | null> {
    if (branch) return this.here.provider.readFile(path, branch);
    for (const r of [this.here, ...this.others]) {
      const text = await r.provider.readFile(path);
      if (text !== null) return text;
    }
    return null;
  }

  submitReview(pr: PullRequestRef, review: { verdict: ReviewVerdict; body: string }): Promise<void> {
    return this.repositoryOf(pr).submitReview(pr, review);
  }
}
