/**
 * In-memory provider: a second, backend-free implementation of the provider interfaces.
 * Used by the tests (it must pass the same conformance suite as real backends) and for local
 * skill development without touching a real tracker. Optionally persists to a JSON file so the
 * CLI and MCP server can share state.
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import type {
  Deployment,
  Flag,
  LinkKind,
  Person,
  PullRequestInfo,
  PullRequestRef,
  RepoProvider,
  SdlcEvent,
  State,
  TrackerProvider,
  WorkItem,
  WorkItemDraft,
  WorkItemPatch,
  WorkItemQuery,
  WorkItemRef,
} from "@kworum-sdlc/core";
import { sameLogin } from "@kworum-sdlc/core";

interface Comment {
  author: string;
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
}

const INVERSE: Record<LinkKind, LinkKind | null> = {
  parent: null,
  blocks: "blocked-by",
  "blocked-by": "blocks",
  relates: "relates",
};

export interface MemoryProviderOptions {
  currentUser?: Person;
  groups?: Record<string, Person[]>;
  /** Persist state to this JSON file after every change. */
  stateFile?: string;
  /** Clock override for deterministic tests. */
  now?: () => string;
}

export class MemoryProvider implements TrackerProvider, RepoProvider {
  readonly backend = "memory" as const;
  private s: Snapshot;
  private readonly stateFile: string | undefined;
  private readonly now: () => string;

  constructor(opts: MemoryProviderOptions = {}) {
    this.stateFile = opts.stateFile;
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
  mergePullRequest(ref: PullRequestRef, approvedBy: Person[] = []): void {
    const pr = this.s.pullRequests.find((p) => p.ref.id === ref.id);
    if (!pr) throw new Error(`No PR ${ref.display}`);
    pr.state = "merged";
    pr.approvals = approvedBy;
    this.save();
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
      if (q.states && !q.states.includes(i.state)) return false;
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
    const { links, ...fields } = patch;
    Object.assign(item, Object.fromEntries(Object.entries(fields).filter(([, v]) => v !== undefined)));
    if (links) {
      item.links = [];
      for (const l of links) this.addLink(ref, l.kind, l.ref);
    }
    this.touch(item);
  }

  async setState(ref: WorkItemRef, to: State): Promise<void> {
    const item = this.find(ref);
    if (item.state === to) return;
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
    (this.s.comments[ref.id] ??= []).push({ author: this.s.currentUser.login, body: markdown, at: this.now() });
    this.save();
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

  async openPullRequest(pr: { branch: string; title: string; body: string; closes: WorkItemRef[] }): Promise<PullRequestRef> {
    if (!this.s.branches.includes(pr.branch)) throw new Error(`No branch ${pr.branch}`);
    const id = String(this.s.nextPr++);
    const ref: PullRequestRef = { backend: "memory", id, display: `!${id}` };
    this.s.pullRequests.push({
      ref,
      title: pr.title,
      state: "open",
      author: this.s.currentUser,
      branch: pr.branch,
      approvals: [],
      workItems: pr.closes,
    });
    this.save();
    return ref;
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

  // ------------------------------------------------------------ internals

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
