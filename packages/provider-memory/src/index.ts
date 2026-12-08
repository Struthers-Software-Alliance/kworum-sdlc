/**
 * In-memory provider: a second, backend-free implementation of the provider interfaces.
 * Used by the tests (it must pass the same conformance suite as real backends) and for local
 * skill development without touching a real tracker. Optionally persists to a JSON file so the
 * CLI and MCP server can share state.
 */
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type {
  Deployment,
  Flag,
  LinkKind,
  Person,
  PullRequestInfo,
  PullRequestRef,
  ReviewVerdict,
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
  WorkItemType,
} from "@kworum-sdlc/core";
import { sameLogin, withNotes } from "@kworum-sdlc/core";

interface Comment {
  author: string;
  /** Written by an automation account. */
  bot?: boolean;
  body: string;
  at: string;
}

interface Snapshot {
  nextId: number;
  nextPr: number;
  currentUser: Person;
  groups: Record<string, Person[]>;
  items: WorkItem[];
  events: SdlcEvent[];
  comments: Record<string, Comment[]>;
  pullRequests: PullRequestInfo[];
  deployments: Deployment[];
  branches: string[];
  /** Files "on the default branch" (repo-relative path -> content). */
  files?: Record<string, string>;
  /** The default branch's history, oldest first: each merge adds its merge commit. */
  commits?: string[];
  /** Pull request id -> its merge commit. */
  mergeCommits?: Record<string, string>;
  /** Files changed on a branch (branch -> path -> content); other files are the default branch's. */
  branchFiles?: Record<string, Record<string, string>>;
  /** Pull request id -> the reviews left on it, oldest first. */
  reviews?: Record<string, MemoryReview[]>;
  /** Tag -> the text of its hosted release. */
  releases?: Record<string, string>;
}

export interface MemoryReview {
  author: string;
  verdict: ReviewVerdict;
  body: string;
  at: string;
}

const INVERSE: Record<LinkKind, LinkKind | null> = {
  parent: null,
  blocks: "blocked-by",
  "blocked-by": "blocks",
  relates: "relates",
  "regression-of": "regressed-by",
  "regressed-by": "regression-of",
};

export interface MemoryProviderOptions {
  currentUser?: Person;
  groups?: Record<string, Person[]>;
  /** Persist state to this JSON file after every change. */
  stateFile?: string;
  /** Clock override for deterministic tests. */
  now?: () => string;
  /**
   * For local use: read files that are not set in memory from this directory (the working tree
   * stands in for the default branch, since there is no review server), and accept its local git
   * branches for pull requests (they cannot be pushed anywhere).
   */
  filesRoot?: string;
  /**
   * As one code repository of a product in several (ADR-014): its name. Its pull requests are
   * shown with it (`api!3`). Without it, they are `!3`.
   */
  repository?: string;
}

export class MemoryProvider implements TrackerProvider, RepoProvider {
  readonly backend = "memory" as const;
  private s: Snapshot;
  private readonly stateFile: string | undefined;
  private readonly now: () => string;
  private readonly filesRoot: string | undefined;
  private readonly reviewers = new Map<string, string[]>();
  /** Its name as one of a product's repositories, if it is one. */
  readonly repository: string | undefined;

  constructor(opts: MemoryProviderOptions = {}) {
    this.stateFile = opts.stateFile;
    this.filesRoot = opts.filesRoot;
    this.repository = opts.repository;
    this.now = opts.now ?? (() => new Date().toISOString());
    const loaded = this.stateFile && existsSync(this.stateFile) ? (JSON.parse(readFileSync(this.stateFile, "utf8")) as Snapshot) : null;
    this.s = loaded ?? {
      nextId: 1,
      nextPr: 1,
      currentUser: opts.currentUser ?? { login: "local-user" },
      groups: opts.groups ?? {},
      items: [],
      events: [],
      comments: {},
      pullRequests: [],
      deployments: [],
      branches: ["main"],
    };
    if (loaded && opts.currentUser) this.s.currentUser = opts.currentUser;
    if (loaded && opts.groups) this.s.groups = opts.groups;
  }

  // ------------------------------------------------------------ test / dev helpers

  /** Act as a different user from now on. */
  /**
   * An issue filed outside the SDLC tools (the tracker's own page or form, test helper): no state
   * recorded, read as a feature in intake unless a type is given, its body kept as written.
   */
  fileExternally(issue: { title: string; body: string; type?: WorkItemType; author?: Person; createdAt?: string }): WorkItemRef {
    const ref = this.mkRef(String(this.s.nextId++));
    const at = issue.createdAt ?? this.now();
    this.s.items.push({
      ref,
      type: issue.type ?? "feature",
      title: issue.title,
      summary: issue.body,
      acceptanceCriteria: [],
      definitionOfDone: [],
      state: "intake",
      recordedStates: [],
      flags: [],
      owner: null,
      priority: "normal",
      links: [],
      references: [],
      notes: "",
      createdAt: at,
      updatedAt: at,
    });
    this.s.events.push({ kind: "created", ref, actor: issue.author ?? this.s.currentUser, at });
    this.save();
    return ref;
  }

  setCurrentUser(person: Person): void {
    this.s.currentUser = person;
    this.save();
  }

  setGroup(name: string, members: Person[]): void {
    this.s.groups[name] = members;
    this.save();
  }

  commentsOf(ref: WorkItemRef): Comment[] {
    return [...(this.s.comments[ref.id] ?? [])];
  }

  /** Simulate a PR being merged (normally a backend event). */
  mergePullRequest(ref: PullRequestRef, approvedBy: Person[] = [], mergedAt = new Date().toISOString()): void {
    const pr = this.s.pullRequests.find((p) => p.ref.id === ref.id);
    if (!pr) throw new Error(`No PR ${ref.display}`);
    pr.state = "merged";
    pr.approvals = approvedBy;
    pr.mergedAt = mergedAt;
    const commit = `merge-${pr.ref.id}`;
    (this.s.commits ??= []).push(commit);
    (this.s.mergeCommits ??= {})[pr.ref.id] = commit;
    this.save();
  }

  /** The newest commit on the default branch (the last merge), or null before any merge. */
  headCommit(): string | null {
    return this.s.commits?.at(-1) ?? null;
  }

  /** Simulate approving reviews on an open PR (normally people on the backend). */
  approvePullRequest(ref: PullRequestRef, approvedBy: Person[]): void {
    const pr = this.s.pullRequests.find((p) => p.ref.id === ref.id);
    if (!pr) throw new Error(`No PR ${ref.display}`);
    pr.approvals = approvedBy;
    this.save();
  }

  /** Put a file on the default branch, or on `branch` (null removes it), e.g. a merged stage document. */
  setFile(path: string, content: string | null, branch?: string): void {
    const files = branch && branch !== this.s.branches[0] ? ((this.s.branchFiles ??= {})[branch] ??= {}) : (this.s.files ??= {});
    if (content === null) delete files[path];
    else files[path] = content;
    this.save();
  }

  /** The reviews left on a pull request (for tests). */
  reviewsOf(ref: PullRequestRef): MemoryReview[] {
    return structuredClone(this.s.reviews?.[ref.id] ?? []);
  }

  /** Requested reviewers of a pull request (for tests). */
  reviewersOf(ref: PullRequestRef): string[] {
    return [...(this.reviewers.get(ref.id) ?? [])];
  }

  addDeployment(d: Omit<Deployment, "id" | "at"> & { at?: string }): void {
    this.s.deployments.push({ id: String(this.s.deployments.length + 1), at: d.at ?? this.now(), ...d });
    this.save();
  }

  // ------------------------------------------------------------ TrackerProvider

  parseRef(input: string): WorkItemRef | null {
    const m = /^(?:mem)?#?(\d+)$/i.exec(input.trim());
    return m ? this.mkRef(m[1]!) : null;
  }

  async get(ref: WorkItemRef): Promise<WorkItem> {
    return structuredClone(this.find(ref));
  }

  async query(q: WorkItemQuery): Promise<WorkItem[]> {
    let items = this.s.items.filter((i) => {
      // Like a tracker filtering on its state field: an item with no state recorded matches none.
      if (q.states && (!q.states.includes(i.state) || i.recordedStates?.length === 0)) return false;
      if (q.types && !q.types.includes(i.type)) return false;
      if (q.flags && !q.flags.every((f) => i.flags.includes(f))) return false;
      if (q.owner === null && i.owner) return false;
      if (typeof q.owner === "string" && !sameLogin(i.owner?.login, q.owner)) return false;
      if (q.parent && !i.links.some((l) => l.kind === "parent" && l.ref.id === q.parent!.id)) return false;
      return true;
    });
    if (q.limit) items = items.slice(0, q.limit);
    return structuredClone(items);
  }

  async create(draft: WorkItemDraft, init: { state: State; owner: Person | null }): Promise<WorkItemRef> {
    const ref = this.mkRef(String(this.s.nextId++));
    const at = this.now();
    this.s.items.push({
      ref,
      type: draft.type,
      title: draft.title,
      summary: draft.summary,
      acceptanceCriteria: draft.acceptanceCriteria ?? [],
      definitionOfDone: draft.definitionOfDone ?? [],
      state: init.state,
      flags: [],
      owner: init.owner,
      priority: draft.priority ?? "normal",
      ...(draft.severity ? { severity: draft.severity } : {}),
      links: [],
      references: draft.references ?? [],
      notes: draft.notes ?? "",
      createdAt: at,
      updatedAt: at,
    });
    const actor = this.s.currentUser;
    this.s.events.push({ kind: "created", ref, actor, at });
    this.s.events.push({ kind: "state-changed", ref, from: null, to: init.state, actor, at });
    if (init.owner) this.s.events.push({ kind: "owner-changed", ref, owner: init.owner, actor, at });
    for (const l of draft.links ?? []) this.addLink(ref, l.kind, l.ref);
    this.save();
    return ref;
  }

  async update(ref: WorkItemRef, patch: WorkItemPatch): Promise<void> {
    const item = this.find(ref);
    const { links, severity, ...fields } = patch;
    Object.assign(item, Object.fromEntries(Object.entries(fields).filter(([, v]) => v !== undefined)));
    if (severity === null) delete item.severity;
    else if (severity) item.severity = severity;
    if (links) {
      item.links = [];
      for (const l of links) this.addLink(ref, l.kind, l.ref);
    }
    this.touch(item);
  }

  async setState(ref: WorkItemRef, to: State): Promise<void> {
    const item = this.find(ref);
    // An item filed outside the tools is read as intake with no state recorded: record it.
    if (item.state === to && !item.recordedStates) return;
    delete item.recordedStates;
    this.s.events.push({ kind: "state-changed", ref, from: item.state, to, actor: this.s.currentUser, at: this.now() });
    item.state = to;
    this.touch(item);
  }

  async setFlags(ref: WorkItemRef, add: Flag[], remove: Flag[]): Promise<void> {
    const item = this.find(ref);
    for (const f of add) {
      if (item.flags.includes(f)) continue;
      item.flags.push(f);
      this.s.events.push({ kind: "flag-changed", ref, flag: f, added: true, actor: this.s.currentUser, at: this.now() });
    }
    for (const f of remove) {
      if (!item.flags.includes(f)) continue;
      item.flags = item.flags.filter((x) => x !== f);
      this.s.events.push({ kind: "flag-changed", ref, flag: f, added: false, actor: this.s.currentUser, at: this.now() });
    }
    this.touch(item);
  }

  async assign(ref: WorkItemRef, person: Person | null): Promise<void> {
    const item = this.find(ref);
    item.owner = person;
    this.s.events.push({ kind: "owner-changed", ref, owner: person, actor: this.s.currentUser, at: this.now() });
    this.touch(item);
  }

  async comment(ref: WorkItemRef, markdown: string): Promise<void> {
    this.find(ref);
    const me = this.s.currentUser;
    (this.s.comments[ref.id] ??= []).push({ author: me.login, ...(me.bot ? { bot: true } : {}), body: markdown, at: this.now() });
    this.save();
  }

  async comments(ref: WorkItemRef, opts: { limit?: number } = {}): Promise<WorkItemComment[]> {
    this.find(ref);
    const all = (this.s.comments[ref.id] ?? []).map((c) => ({ author: { login: c.author, ...(c.bot ? { bot: true } : {}) }, body: c.body, at: c.at }));
    return opts.limit ? all.slice(-opts.limit) : all;
  }

  async link(from: WorkItemRef, kind: LinkKind, to: WorkItemRef): Promise<void> {
    this.addLink(from, kind, to);
    this.save();
  }

  async history(ref: WorkItemRef): Promise<SdlcEvent[]> {
    this.find(ref);
    return structuredClone(this.s.events.filter((e) => e.ref.id === ref.id));
  }

  async currentUser(): Promise<Person> {
    return { ...this.s.currentUser };
  }

  async bootstrap(): Promise<string[]> {
    return []; // nothing to create: the memory backend stores the vocabulary natively
  }

  async resolveGroup(group: string): Promise<Person[]> {
    const members = this.s.groups[group];
    if (!members) throw new Error(`Unknown group ${group}`);
    return structuredClone(members);
  }

  // ------------------------------------------------------------ RepoProvider

  async createBranch(name: string): Promise<void> {
    if (this.s.branches.includes(name)) throw new Error(`Branch ${name} already exists`);
    this.s.branches.push(name);
    this.save();
  }

  async openPullRequest(pr: { branch: string; title: string; body: string; closes: WorkItemRef[]; reviewers?: string[] }): Promise<PullRequestRef> {
    if (!this.s.branches.includes(pr.branch) && !this.localBranch(pr.branch)) throw new Error(`No branch ${pr.branch}`);
    const id = String(this.s.nextPr++);
    if (pr.reviewers?.length) this.reviewers.set(id, pr.reviewers);
    const where = this.repository ? `${this.repository}/` : "";
    const ref: PullRequestRef = { backend: "memory", id, display: `${this.repository ?? ""}!${id}`, url: `memory:${where}pull/${id}` };
    this.s.pullRequests.push({
      ref,
      title: pr.title,
      state: "open",
      author: this.s.currentUser,
      branch: pr.branch,
      base: this.s.branches[0] ?? "main",
      approvals: [],
      // Like a hosting service: the items it is told it closes, and those its description closes.
      workItems: [...pr.closes, ...[...pr.body.matchAll(/\bCloses #(\d+)\b/gi)].map((m) => this.mkRef(m[1]!)).filter((r) => !pr.closes.some((c) => c.id === r.id))],
      body: pr.body,
    });
    this.save();
    return ref;
  }

  closingReference(item: WorkItemRef): string {
    return `Closes #${item.id}`;
  }

  async pullRequest(ref: PullRequestRef): Promise<PullRequestInfo> {
    const pr = this.s.pullRequests.find((p) => p.ref.id === ref.id);
    if (!pr) throw new Error(`No PR ${ref.display}`);
    return structuredClone(pr);
  }

  async pullRequestsFor(item: WorkItemRef): Promise<PullRequestInfo[]> {
    return structuredClone(this.s.pullRequests.filter((p) => p.workItems.some((w) => w.id === item.id)));
  }

  async deployments(q: { environment: string; limit?: number }): Promise<Deployment[]> {
    const list = this.s.deployments.filter((d) => d.environment === q.environment).reverse();
    return structuredClone(q.limit ? list.slice(0, q.limit) : list);
  }

  async publishReleaseNotes(tag: string, notes: string): Promise<string | null> {
    (this.s.releases ??= {})[tag] = withNotes(this.s.releases[tag], notes);
    this.save();
    return `memory:releases/${tag}`;
  }

  /** A hosted release's text (for tests), or put one there as a team would. */
  releaseText(tag: string, text?: string): string | undefined {
    if (text !== undefined) {
      (this.s.releases ??= {})[tag] = text;
      this.save();
    }
    return this.s.releases?.[tag];
  }

  async mergeCommit(pr: PullRequestRef): Promise<string | null> {
    return this.s.mergeCommits?.[pr.id] ?? null;
  }

  async includesCommit(commit: string, head: string): Promise<boolean> {
    const history = this.s.commits ?? [];
    const at = history.indexOf(commit);
    return commit === head || (at >= 0 && at <= history.indexOf(head));
  }

  async submitReview(ref: PullRequestRef, review: { verdict: ReviewVerdict; body: string }): Promise<void> {
    const pr = this.s.pullRequests.find((p) => p.ref.id === ref.id);
    if (!pr) throw new Error(`No PR ${ref.display}`);
    if (pr.state !== "open") throw new Error(`${ref.display} is ${pr.state}`);
    const me = this.s.currentUser;
    ((this.s.reviews ??= {})[ref.id] ??= []).push({ author: me.login, ...review, at: this.now() });
    // Like GitHub: a reviewer's latest approving or change-requesting review counts.
    if (review.verdict !== "comment") {
      pr.approvals = pr.approvals.filter((a) => a.login.toLowerCase() !== me.login.toLowerCase());
      if (review.verdict === "approve") pr.approvals.push(me);
    }
    this.save();
  }

  async readFile(path: string, branch?: string): Promise<string | null> {
    const clean = path.replace(/^\.?\//, "");
    const onBranch = branch ? this.s.branchFiles?.[branch]?.[clean] : undefined;
    if (onBranch !== undefined) return onBranch;
    const inMemory = this.s.files?.[clean];
    if (inMemory !== undefined) return inMemory;
    if (!this.filesRoot) return null;
    const full = join(this.filesRoot, clean);
    return existsSync(full) && statSync(full).isFile() ? readFileSync(full, "utf8") : null;
  }

  // ------------------------------------------------------------ internals

  /** Whether the local checkout at filesRoot has this branch. */
  private localBranch(name: string): boolean {
    if (!this.filesRoot) return false;
    try {
      execFileSync("git", ["rev-parse", "--verify", "--quiet", `refs/heads/${name}`], { cwd: this.filesRoot, stdio: "ignore" });
      return true;
    } catch {
      return false;
    }
  }

  private mkRef(id: string): WorkItemRef {
    return { backend: "memory", id, display: `#${id}` };
  }

  private find(ref: WorkItemRef): WorkItem {
    const item = this.s.items.find((i) => i.ref.id === ref.id);
    if (!item) throw new Error(`Work item ${ref.display} not found`);
    return item;
  }

  private addLink(from: WorkItemRef, kind: LinkKind, to: WorkItemRef): void {
    const a = this.find(from);
    const target = this.find(to);
    if (!a.links.some((l) => l.kind === kind && l.ref.id === to.id)) a.links.push({ kind, ref: target.ref });
    const inverse = INVERSE[kind];
    if (inverse && !target.links.some((l) => l.kind === inverse && l.ref.id === from.id)) {
      target.links.push({ kind: inverse, ref: a.ref });
    }
  }

  private touch(item: WorkItem): void {
    item.updatedAt = this.now();
    this.save();
  }

  private save(): void {
    if (!this.stateFile) return;
    mkdirSync(dirname(this.stateFile), { recursive: true });
    writeFileSync(this.stateFile, JSON.stringify(this.s, null, 2));
  }
}
