/**
 * GitHub provider. State, type, priority and flags are labels; the single owner is the only
 * assignee; summary, acceptance criteria, DoD, references and links live in the issue body
 * (core's body codec). Parent links are mirrored to GitHub sub-issues so the hierarchy shows
 * in GitHub's UI. See docs/decisions/ADR-002.
 */
import { execFileSync } from "node:child_process";
import { Octokit } from "@octokit/rest";
import type {
  Deployment,
  Flag,
  LinkKind,
  Person,
  PullRequestInfo,
  PullRequestRef,
  ReviewVerdict,
  RefCodec,
  RepoProvider,
  SdlcEvent,
  State,
  TrackerProvider,
  WorkItem,
  WorkItemComment,
  WorkItemDraft,
  WorkItemPatch,
  WorkItemQuery,
  WorkItemRef,
} from "@kworum-sdlc/core";
import { parseBody, renderBody, withNotes } from "@kworum-sdlc/core";
import {
  applyLabelChange,
  closingRefs,
  eventsToHistory,
  issueToWorkItem,
  labelNames,
  priorityLabel,
  severityLabel,
  sdlcLabels,
  stateLabel,
  toPerson,
  typeLabel,
  type GhIssue,
  type GhIssueEvent,
} from "./mapping.js";

export * from "./mapping.js";
export { GitHubHosting } from "./hosting.js";
export * from "./project.js";

const INVERSE: Record<LinkKind, LinkKind | null> = {
  parent: null,
  blocks: "blocked-by",
  "blocked-by": "blocks",
  relates: "relates",
  "regression-of": "regressed-by",
  "regressed-by": "regression-of",
};

/** GitHub REST API version this provider is written and conformance-tested against. */
export const GITHUB_API_VERSION = "2026-03-10";

/** States in which a closed issue should be reopened (work is not finished). */
const OPEN_STATES: ReadonlySet<State> = new Set(["intake", "ready", "design", "development", "review"]);

export interface GitHubProviderOptions {
  owner: string;
  repo: string;
  /** Defaults to GITHUB_TOKEN / GH_TOKEN, then `gh auth token`. */
  token?: string;
  /** Inject a client (tests). */
  octokit?: Octokit;
  defaultBranch?: string;
  /** Mirror parent links to GitHub sub-issues (default true). */
  subIssues?: boolean;
  /**
   * As a code repository: the repository whose issues are the work items, when it is another one
   * (ADR-014). Its pull requests then name items as `owner/repo#12`, and are shown with this
   * repository's name. Default: this repository.
   */
  tracker?: { owner: string; repo: string };
}

export function resolveGitHubToken(): string {
  const env = process.env.GITHUB_TOKEN || process.env.GH_TOKEN;
  if (env) return env;
  try {
    return execFileSync("gh", ["auth", "token"], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();
  } catch {
    throw new Error("No GitHub token: set GITHUB_TOKEN or sign in with `gh auth login`.");
  }
}

/** An Octokit configured the way every SDLC GitHub call expects. */
export function createOctokit(token?: string): Octokit {
  const gh = new Octokit({
    auth: token ?? resolveGitHubToken(),
    userAgent: "kworum-sdlc",
    // Failed requests are rethrown with context; don't also print them.
    log: { debug: () => {}, info: () => {}, warn: console.warn, error: () => {} },
  });
  // Pin the REST API version: the unpinned default (2022-11-28) is deprecated by GitHub.
  gh.hook.before("request", (options) => {
    options.headers["x-github-api-version"] = GITHUB_API_VERSION;
  });
  return gh;
}

const sameLoginText = (a: string, b?: string | null) => !!b && a.toLowerCase() === b.toLowerCase();

export class GitHubProvider implements TrackerProvider, RepoProvider {
  readonly backend = "github" as const;
  readonly owner: string;
  readonly repo: string;
  private readonly gh: Octokit;
  private readonly defaultBranch: string;
  /** The branch files are read from: the configured default branch, or (unset) the repository's own. */
  private readonly readBranch: string | undefined;
  private readonly subIssues: boolean;
  /** Open and recently closed pull requests' numbers and bodies, kept briefly (pullRequestsFor). */
  private pullBodies?: { at: number; pulls: Promise<{ number: number; body: string | null }[]> };
  readonly refs: RefCodec;
  /** Where the work items are: this repository, or the tracker it serves as a code repository. */
  private readonly items: { owner: string; repo: string };

  constructor(opts: GitHubProviderOptions) {
    this.owner = opts.owner;
    this.repo = opts.repo;
    this.gh = opts.octokit ?? createOctokit(opts.token);
    this.defaultBranch = opts.defaultBranch ?? "main";
    this.readBranch = opts.defaultBranch;
    this.subIssues = opts.subIssues ?? true;
    this.items = opts.tracker ?? { owner: opts.owner, repo: opts.repo };
    this.refs = {
      format: (r) => r.display,
      parse: (t) => this.parseRef(t),
    };
  }

  /** `owner/repo`: how the product's other repositories show this one's pull requests. */
  get name(): string {
    return `${this.owner}/${this.repo}`;
  }

  /** Whether the work items are in another repository (this one is a code repository of the tracker). */
  private get itemsElsewhere(): boolean {
    return !this.isThisRepo(this.items.owner, this.items.repo);
  }

  /** The work items a pull request's description closes. */
  private closedBy(body: string | null | undefined): number[] {
    return closingRefs(body, this.items.owner, this.items.repo, { bare: !this.itemsElsewhere });
  }

  /** A pull request of this repository, shown with the repository when the items are elsewhere. */
  private prRef(n: number, url?: string): PullRequestRef {
    return { backend: "github", id: String(n), display: this.itemsElsewhere ? `${this.name}#${n}` : `#${n}`, ...(url ? { url } : {}) };
  }

  closingReference(item: WorkItemRef): string {
    return `Closes ${this.itemsElsewhere ? `${this.items.owner}/${this.items.repo}` : ""}#${item.id}`;
  }

  private get base() {
    return { owner: this.owner, repo: this.repo };
  }

  private mkRef(n: number | string): WorkItemRef {
    return { backend: "github", id: String(n), display: `#${n}` };
  }

  // ------------------------------------------------------------ TrackerProvider

  parseRef(input: string): WorkItemRef | null {
    const t = input.trim();
    let m = /^#?(\d+)$/.exec(t);
    if (m) return this.mkRef(m[1]!);
    m = /^([\w.-]+)\/([\w.-]+)#(\d+)$/.exec(t) ?? /^https:\/\/github\.com\/([\w.-]+)\/([\w.-]+)\/issues\/(\d+)/.exec(t);
    if (m && this.isThisRepo(m[1]!, m[2]!)) return this.mkRef(m[3]!);
    return null;
  }

  async get(ref: WorkItemRef): Promise<WorkItem> {
    return issueToWorkItem(await this.getIssue(ref), ref, this.refs);
  }

  async query(q: WorkItemQuery): Promise<WorkItem[]> {
    let issues: GhIssue[];
    if (q.parent) {
      issues = await this.gh.paginate("GET /repos/{owner}/{repo}/issues/{issue_number}/sub_issues", {
        ...this.base,
        issue_number: Number(q.parent.id),
        per_page: 100,
      });
    } else {
      const flagLabels = q.flags ?? [];
      const stateSets: (string | undefined)[] = q.states?.length ? q.states.map(stateLabel) : [undefined];
      const owner = q.owner === null ? "none" : (q.owner ?? undefined);
      issues = [];
      for (const s of stateSets) {
        const labels = [s, ...flagLabels].filter(Boolean).join(",") || undefined;
        issues.push(
          ...(await this.gh.paginate(this.gh.issues.listForRepo, {
            ...this.base,
            state: "all",
            per_page: 100,
            ...(labels ? { labels } : {}),
            ...(owner ? { assignee: owner } : {}),
          })),
        );
      }
    }
    let items = issues
      .filter((i) => !i.pull_request)
      .map((i) => issueToWorkItem(i, this.mkRef(i.number), this.refs))
      .filter((i) => {
        if (q.states && !q.states.includes(i.state)) return false;
        if (q.types && !q.types.includes(i.type)) return false;
        if (q.flags && !q.flags.every((f) => i.flags.includes(f))) return false;
        if (q.owner === null && i.owner) return false;
        if (typeof q.owner === "string" && i.owner?.login.toLowerCase() !== q.owner.toLowerCase()) return false;
        return true;
      });
    if (q.limit) items = items.slice(0, q.limit);
    return items;
  }

  async create(draft: WorkItemDraft, init: { state: State; owner: Person | null }): Promise<WorkItemRef> {
    const body = renderBody(
      {
        summary: draft.summary,
        acceptanceCriteria: draft.acceptanceCriteria ?? [],
        definitionOfDone: draft.definitionOfDone ?? [],
        references: draft.references ?? [],
        links: [],
        notes: draft.notes ?? "",
      },
      this.refs,
    );
    // Labels and assignees are applied in separate calls, not on create: GitHub applies
    // creation-time labels asynchronously, so their events can land after later label changes
    // and scramble the history that separation-of-duties checks rely on (see ADR-002).
    const { data } = await this.gh.issues.create({ ...this.base, title: draft.title, body });
    const ref = this.mkRef(data.number);
    await this.gh.issues.setLabels({
      ...this.base,
      issue_number: data.number,
      labels: [stateLabel(init.state), typeLabel(draft.type), priorityLabel(draft.priority ?? "normal"), ...(draft.severity ? [severityLabel(draft.severity)] : [])],
    });
    if (init.owner) await this.assign(ref, init.owner);
    for (const l of draft.links ?? []) await this.link(ref, l.kind, l.ref);
    return ref;
  }

  async update(ref: WorkItemRef, patch: WorkItemPatch): Promise<void> {
    const issue = await this.getIssue(ref);
    const fields = parseBody(issue.body, this.refs);
    const next = {
      summary: patch.summary ?? fields.summary,
      acceptanceCriteria: patch.acceptanceCriteria ?? fields.acceptanceCriteria,
      definitionOfDone: patch.definitionOfDone ?? fields.definitionOfDone,
      references: patch.references ?? fields.references,
      links: patch.links ?? fields.links,
      notes: patch.notes ?? fields.notes,
    };
    await this.gh.issues.update({
      ...this.base,
      issue_number: Number(ref.id),
      ...(patch.title ? { title: patch.title } : {}),
      body: renderBody(next, this.refs),
      ...(patch.priority || patch.type || patch.severity !== undefined
        ? {
            labels: applyLabelChange(labelNames(issue.labels), {
              ...(patch.priority ? { priority: patch.priority } : {}),
              ...(patch.type ? { type: patch.type } : {}),
              ...(patch.severity !== undefined ? { severity: patch.severity } : {}),
            }),
          }
        : {}),
    });
  }

  async setState(ref: WorkItemRef, to: State): Promise<void> {
    const issue = await this.getIssue(ref);
    const labels = applyLabelChange(labelNames(issue.labels), { state: to });
    await this.gh.issues.setLabels({ ...this.base, issue_number: Number(ref.id), labels });
    const isClosed = (issue as { state?: string }).state === "closed";
    if (to === "released" || to === "cancelled") {
      if (!isClosed) {
        await this.gh.issues.update({
          ...this.base,
          issue_number: Number(ref.id),
          state: "closed",
          state_reason: to === "released" ? "completed" : "not_planned",
        });
      }
    } else if (isClosed && OPEN_STATES.has(to)) {
      await this.gh.issues.update({ ...this.base, issue_number: Number(ref.id), state: "open" });
    }
  }

  async setFlags(ref: WorkItemRef, add: Flag[], remove: Flag[]): Promise<void> {
    const issue = await this.getIssue(ref);
    const labels = applyLabelChange(labelNames(issue.labels), { addFlags: add, removeFlags: remove });
    await this.gh.issues.setLabels({ ...this.base, issue_number: Number(ref.id), labels });
  }

  async assign(ref: WorkItemRef, person: Person | null): Promise<void> {
    await this.gh.issues.update({ ...this.base, issue_number: Number(ref.id), assignees: person ? [person.login] : [] });
  }

  async comment(ref: WorkItemRef, markdown: string): Promise<void> {
    await this.gh.issues.createComment({ ...this.base, issue_number: Number(ref.id), body: markdown });
  }

  async comments(ref: WorkItemRef, opts: { limit?: number } = {}): Promise<WorkItemComment[]> {
    const list = await this.gh.paginate(this.gh.issues.listComments, { ...this.base, issue_number: Number(ref.id), per_page: 100 });
    const all = list.map((c) => ({ author: c.user ? toPerson(c.user) : null, body: c.body ?? "", at: c.created_at }));
    return opts.limit ? all.slice(-opts.limit) : all;
  }

  async link(from: WorkItemRef, kind: LinkKind, to: WorkItemRef): Promise<void> {
    await this.addBodyLink(from, kind, to);
    const inverse = INVERSE[kind];
    if (inverse) await this.addBodyLink(to, inverse, from);
    if (kind === "parent" && this.subIssues) {
      const child = await this.getIssue(from);
      try {
        await this.gh.request("POST /repos/{owner}/{repo}/issues/{issue_number}/sub_issues", {
          ...this.base,
          issue_number: Number(to.id),
          sub_issue_id: (child as unknown as { id: number }).id,
        });
      } catch (e) {
        // 422: already a sub-issue (idempotent re-link). Anything else is a real failure.
        if ((e as { status?: number }).status !== 422) throw e;
      }
    }
  }

  async history(ref: WorkItemRef): Promise<SdlcEvent[]> {
    const issue = await this.getIssue(ref);
    const raw = (await this.gh.paginate(this.gh.issues.listEvents, {
      ...this.base,
      issue_number: Number(ref.id),
      per_page: 100,
    })) as unknown as GhIssueEvent[];
    const user = (issue as { user?: { login: string } | null }).user;
    return eventsToHistory(ref, raw, issue.created_at ? { at: issue.created_at, by: user ? toPerson(user) : null } : undefined);
  }

  async currentUser(): Promise<Person> {
    const { data } = await this.gh.users.getAuthenticated();
    return toPerson(data);
  }

  async resolveGroup(group: string): Promise<Person[]> {
    const m = /^@([\w.-]+)\/([\w.-]+)$/.exec(group.trim());
    if (!m) throw new Error(`GitHub groups are written "@org/team-slug"; got "${group}"`);
    try {
      const members = await this.gh.paginate(this.gh.teams.listMembersInOrg, { org: m[1]!, team_slug: m[2]!, per_page: 100 });
      return members.map((u) => toPerson(u));
    } catch (e) {
      const status = (e as { status?: number }).status;
      if (status !== 403 && status !== 404) throw e;
      throw new Error(
        `Cannot read the members of ${group}: the token cannot see the team. A workflow token never can; use a GitHub App or a token with read:org, or name logins in roles instead of the team.`,
      );
    }
  }

  async bootstrap(opts: { dryRun?: boolean } = {}): Promise<string[]> {
    const wanted = sdlcLabels();
    const existing = await this.gh.paginate(this.gh.issues.listLabelsForRepo, { ...this.base, per_page: 100 });
    const byName = new Map(existing.map((l) => [l.name.toLowerCase(), l]));
    const changes: string[] = [];
    for (const w of wanted) {
      const have = byName.get(w.name.toLowerCase());
      if (!have) {
        changes.push(`create label ${w.name}`);
        if (!opts.dryRun) await this.gh.issues.createLabel({ ...this.base, ...w });
      } else if (have.color.toLowerCase() !== w.color || (have.description ?? "") !== w.description) {
        changes.push(`update label ${w.name}`);
        if (!opts.dryRun) await this.gh.issues.updateLabel({ ...this.base, name: have.name, color: w.color, description: w.description });
      }
    }
    return changes;
  }

  // ------------------------------------------------------------ RepoProvider

  async createBranch(name: string, from = this.defaultBranch): Promise<void> {
    const { data } = await this.gh.git.getRef({ ...this.base, ref: `heads/${from}` });
    await this.gh.git.createRef({ ...this.base, ref: `refs/heads/${name}`, sha: data.object.sha });
  }

  async openPullRequest(pr: {
    branch: string;
    base?: string;
    title: string;
    body: string;
    closes: WorkItemRef[];
    draft?: boolean;
    reviewers?: string[];
  }): Promise<PullRequestRef> {
    const already = new Set(this.closedBy(pr.body).map(String));
    const closing = pr.closes.filter((r) => !already.has(r.id)).map((r) => this.closingReference(r));
    const body = closing.length ? `${pr.body.trimEnd()}\n\n${closing.join("\n")}\n` : pr.body;
    this.pullBodies = undefined;
    const { data } = await this.gh.pulls.create({
      ...this.base,
      head: pr.branch,
      base: pr.base ?? this.defaultBranch,
      title: pr.title,
      body,
      draft: pr.draft ?? false,
    });
    const reviewers = (pr.reviewers ?? []).map((r) => r.replace(/^@/, "")).filter((r) => !sameLoginText(r, data.user?.login));
    if (reviewers.length) {
      try {
        await this.gh.pulls.requestReviewers({ ...this.base, pull_number: data.number, reviewers });
      } catch (e) {
        // 422: a reviewer is not a collaborator. The pull request is still useful; reviewers can be added by hand.
        if ((e as { status?: number }).status !== 422) throw e;
      }
    }
    return this.prRef(data.number, data.html_url);
  }

  async pullRequest(ref: PullRequestRef): Promise<PullRequestInfo> {
    const n = Number(ref.id);
    const { data } = await this.gh.pulls.get({ ...this.base, pull_number: n });
    const reviews = await this.gh.paginate(this.gh.pulls.listReviews, { ...this.base, pull_number: n, per_page: 100 });
    const latest = new Map<string, string>();
    for (const r of reviews) if (r.user && r.state !== "COMMENTED") latest.set(r.user.login, r.state);
    return {
      ref: this.prRef(data.number, data.html_url),
      title: data.title,
      state: data.merged_at ? "merged" : data.state === "closed" ? "closed" : "open",
      author: data.user ? toPerson(data.user) : null,
      branch: data.head.ref,
      base: data.base.ref,
      approvals: [...latest].filter(([, s]) => s === "APPROVED").map(([login]) => ({ login })),
      ...(data.merged_at ? { mergedAt: data.merged_at } : {}),
      workItems: this.closedBy(data.body).map((x) => this.mkRef(x)),
      body: data.body ?? "",
    };
  }

  /**
   * Pull requests that reference the item. GitHub links a pull request to the issues its body
   * mentions (a cross-reference in the issue's timeline), but not when the body was written with
   * the built-in GitHub Actions token: an agent or workflow opening the pull request leaves no link.
   * So the open and recently closed pull requests whose body closes the item count too. Only this
   * repository's pull requests: the item's issue may be in the tracker's repository (ADR-014).
   */
  async pullRequestsFor(item: WorkItemRef): Promise<PullRequestInfo[]> {
    const timeline = (await this.gh.paginate(this.gh.issues.listEventsForTimeline, {
      ...this.items,
      issue_number: Number(item.id),
      per_page: 100,
    })) as unknown as {
      event?: string;
      source?: { issue?: { number: number; pull_request?: unknown; repository?: { full_name?: string } } };
    }[];
    const numbers = new Set<number>();
    for (const e of timeline) {
      const src = e.source?.issue;
      if (e.event !== "cross-referenced" || !src?.pull_request) continue;
      const full = src.repository?.full_name;
      if (full && full.toLowerCase() !== `${this.owner}/${this.repo}`.toLowerCase()) continue;
      numbers.add(src.number);
    }
    for (const pr of await this.recentPullBodies()) {
      if (this.closedBy(pr.body).includes(Number(item.id))) numbers.add(pr.number);
    }
    const out: PullRequestInfo[] = [];
    for (const n of [...numbers].sort((a, b) => a - b)) out.push(await this.pullRequest(this.prRef(n)));
    return out;
  }

  /**
   * Every open pull request and the 100 most recently updated closed ones, for 30 seconds: one
   * listing serves a run that looks up many items (a roadmap export, a sweep).
   */
  private recentPullBodies(): Promise<{ number: number; body: string | null }[]> {
    if (this.pullBodies && Date.now() - this.pullBodies.at < 30_000) return this.pullBodies.pulls;
    const slim = (prs: { number: number; body?: string | null }[]) => prs.map((p) => ({ number: p.number, body: p.body ?? null }));
    const pulls = Promise.all([
      this.gh.paginate(this.gh.pulls.list, { ...this.base, state: "open", per_page: 100 }),
      this.gh.pulls.list({ ...this.base, state: "closed", sort: "updated", direction: "desc", per_page: 100 }).then((r) => r.data),
    ]).then(([open, closed]) => [...slim(open), ...slim(closed)]);
    this.pullBodies = { at: Date.now(), pulls };
    pulls.catch(() => {
      if (this.pullBodies?.pulls === pulls) this.pullBodies = undefined;
    });
    return pulls;
  }

  async submitReview(pr: PullRequestRef, review: { verdict: ReviewVerdict; body: string }): Promise<void> {
    const event = review.verdict === "approve" ? "APPROVE" : review.verdict === "request-changes" ? "REQUEST_CHANGES" : "COMMENT";
    await this.gh.pulls.createReview({ ...this.base, pull_number: Number(pr.id), event, body: review.body });
  }

  async readFile(path: string, branch?: string): Promise<string | null> {
    try {
      const { data } = await this.gh.repos.getContent({ ...this.base, path: path.replace(/^\.?\//, ""), ...((branch ?? this.readBranch) ? { ref: branch ?? this.readBranch } : {}) });
      if (Array.isArray(data) || data.type !== "file" || !("content" in data)) return null;
      return Buffer.from(data.content, (data.encoding as BufferEncoding) || "base64").toString("utf8");
    } catch (e) {
      if ((e as { status?: number }).status === 404) return null;
      throw e;
    }
  }

  async deployments(q: { environment: string; limit?: number }): Promise<Deployment[]> {
    let data;
    try {
      ({ data } = await this.gh.repos.listDeployments({ ...this.base, environment: q.environment, per_page: q.limit ?? 30 }));
    } catch (e) {
      if ((e as { status?: number }).status !== 403) throw e;
      throw new Error(
        `Cannot read ${this.owner}/${this.repo}'s deployments: the token has no access to them. In a workflow, add ` +
          "`deployments: read` under `permissions:` (`kw adopt --force` regenerates the workflow with it); " +
          "otherwise use a token that can read the repository's deployments.",
      );
    }
    const out: Deployment[] = [];
    for (const d of data) {
      const { data: statuses } = await this.gh.repos.listDeploymentStatuses({ ...this.base, deployment_id: d.id, per_page: 1 });
      const s = statuses[0]?.state;
      const status: Deployment["status"] =
        s === "success" || s === "failure" || s === "pending" || s === "in_progress" ? s : s === "error" ? "failure" : "unknown";
      const url = statuses[0]?.environment_url || undefined;
      out.push({ id: String(d.id), environment: d.environment, status, sha: d.sha, at: statuses[0]?.created_at ?? d.created_at, ...(url ? { url } : {}) });
    }
    return out;
  }

  async mergeCommit(pr: PullRequestRef): Promise<string | null> {
    // The pull request itself no longer carries it (REST API 2026-03-10); its "merged" event does.
    const events = await this.gh.paginate(this.gh.issues.listEvents, { ...this.base, issue_number: Number(pr.id), per_page: 100 });
    return events.find((e) => e.event === "merged")?.commit_id ?? null;
  }

  async includesCommit(commit: string, head: string): Promise<boolean> {
    if (commit === head) return true;
    try {
      const { data } = await this.gh.repos.compareCommitsWithBasehead({ ...this.base, basehead: `${commit}...${head}`, per_page: 1 });
      return data.status === "ahead" || data.status === "identical";
    } catch (e) {
      // 404: a commit the repository does not have (yet, or any more).
      if ((e as { status?: number }).status === 404) return false;
      throw e;
    }
  }

  async publishReleaseNotes(tag: string, notes: string): Promise<string | null> {
    let existing: { id: number; body?: string | null; html_url: string } | null = null;
    try {
      ({ data: existing } = await this.gh.repos.getReleaseByTag({ ...this.base, tag }));
    } catch (e) {
      if ((e as { status?: number }).status !== 404) throw e;
    }
    if (existing) {
      const body = withNotes(existing.body, notes);
      if (body !== existing.body) await this.gh.repos.updateRelease({ ...this.base, release_id: existing.id, body });
      return existing.html_url;
    }
    const { data } = await this.gh.repos.createRelease({ ...this.base, tag_name: tag, name: tag, body: withNotes(null, notes) });
    return data.html_url;
  }

  // ------------------------------------------------------------ internals

  private isThisRepo(owner: string, repo: string) {
    return owner.toLowerCase() === this.owner.toLowerCase() && repo.toLowerCase() === this.repo.toLowerCase();
  }

  private async getIssue(ref: WorkItemRef): Promise<GhIssue & { state?: string; created_at?: string }> {
    let data;
    try {
      ({ data } = await this.gh.issues.get({ ...this.base, issue_number: Number(ref.id) }));
    } catch (e) {
      if ((e as { status?: number }).status === 404) throw new Error(`Work item ${ref.display} not found in ${this.owner}/${this.repo}`);
      throw e;
    }
    if (data.pull_request) throw new Error(`${ref.display} is a pull request, not an issue`);
    return data as GhIssue & { state?: string };
  }

  private async addBodyLink(on: WorkItemRef, kind: LinkKind, to: WorkItemRef): Promise<void> {
    const issue = await this.getIssue(on);
    const fields = parseBody(issue.body, this.refs);
    if (fields.links.some((l) => l.kind === kind && l.ref.id === to.id)) return;
    fields.links.push({ kind, ref: to });
    await this.gh.issues.update({ ...this.base, issue_number: Number(on.id), body: renderBody(fields, this.refs) });
  }
}
