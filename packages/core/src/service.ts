/**
 * SdlcService: the one place where SDLC rules meet a backend. The MCP server (agents) and the
 * CLI (CI, hooks, people) both go through it, so a gate cannot be skipped by choosing a
 * different front door.
 */
import { creationOrder, type BacklogItem, type BacklogPlan } from "./backlog.js";
import type { DocumentSchemas, RepoConfig, TransitionRule } from "./config.js";
import { reviewCriteria, type CriteriaFinding } from "./criteria.js";
import type { DraftLike } from "./checks.js";
import { getCheck } from "./checks.js";
import { lintDocument, type LintResult } from "./documents.js";
import { GateEngine, lastActorInto, type Actor, type Evaluation } from "./gates.js";
import type { RepoProvider, TrackerProvider } from "./providers.js";
import { exportRoadmap, type RoadmapOptions, type RoadmapResult } from "./roadmap.js";
import { RoleDirectory, sameLogin } from "./roles.js";
import { PRIORITIES } from "./types.js";
import type {
  LinkKind,
  Person,
  PullRequestInfo,
  PullRequestRef,
  Role,
  SdlcEvent,
  State,
  WorkItem,
  WorkItemDraft,
  WorkItemPatch,
  WorkItemQuery,
  WorkItemRef,
} from "./types.js";

export class SdlcError extends Error {
  constructor(
    message: string,
    readonly reasons: string[] = [],
  ) {
    super(reasons.length ? `${message}\n- ${reasons.join("\n- ")}` : message);
    this.name = "SdlcError";
  }
}

export interface SdlcServiceOptions {
  tracker: TrackerProvider;
  repo?: RepoProvider;
  gates: GateEngine;
  roles: RoleDirectory;
  documents: DocumentSchemas;
  repoConfig?: RepoConfig;
}

export interface QueueEntry {
  item: WorkItem;
  /** The queue's transition, evaluated for the current user. */
  evaluation: Evaluation;
  criteriaFindings: CriteriaFinding[];
}

export interface SyncResult {
  ref: WorkItemRef;
  pullRequest: PullRequestRef;
  action: "transitioned" | "skipped" | "refused";
  transition?: string;
  state?: State;
  owner?: string | null;
  reason?: string;
}

const TYPE_URGENCY = ["defect", "bug", "feature", "task", "initiative"];

/** Most urgent first: priority, then defects, bugs, features, tasks, then oldest. */
export function byUrgency(a: WorkItem, b: WorkItem): number {
  const order: readonly string[] = PRIORITIES;
  return (
    order.indexOf(a.priority) - order.indexOf(b.priority) ||
    TYPE_URGENCY.indexOf(a.type) - TYPE_URGENCY.indexOf(b.type) ||
    (a.createdAt ?? "").localeCompare(b.createdAt ?? "") ||
    Number(a.ref.id) - Number(b.ref.id)
  );
}

export interface ActOptions {
  comment?: string;
  /** Act as CI/automation (only for system transitions). */
  system?: boolean;
}

export interface ItemView {
  item: WorkItem;
  gate: string;
  /** Transitions that apply to the item's state and type, evaluated for the current user. */
  transitions: Evaluation[];
}

export interface TransitionResult {
  evaluation: Evaluation;
  item: WorkItem;
  owner: Person | null;
}

export interface BacklogOptions {
  /** Validate and report only. */
  dryRun?: boolean;
  /** After creating features and bugs, move them to `ready` (mark-ready) as the reviewed plan's owner. */
  markReady?: boolean;
  /** The parent initiative, if the plan does not name one. */
  initiative?: string;
  /** Called after each item is created, so the plan file can record it (resume after a failure). */
  onCreated?: (item: BacklogItem, ref: WorkItemRef) => Promise<void> | void;
}

export interface BacklogResult {
  initiative: string | null;
  dryRun: boolean;
  /** Problems that stopped creation (nothing was created when there are any). */
  errors: string[];
  warnings: string[];
  items: { id: string; title: string; type: string; action: "create" | "skip-existing" | "created" | "failed"; ref?: string; state?: string; error?: string }[];
}

/** Initiative states in which its backlog may be created (the Initiative Summary is complete). */
const BACKLOG_PARENT_STATES: readonly WorkItem["state"][] = ["design", "development"];

export class SdlcService {
  readonly tracker: TrackerProvider;
  readonly repo: RepoProvider | undefined;
  readonly gates: GateEngine;
  readonly roles: RoleDirectory;
  readonly documents: DocumentSchemas;
  readonly repoConfig: RepoConfig | undefined;
  private me: Promise<Person> | null = null;

  constructor(opts: SdlcServiceOptions) {
    this.tracker = opts.tracker;
    this.repo = opts.repo;
    this.gates = opts.gates;
    this.roles = opts.roles;
    this.documents = opts.documents;
    this.repoConfig = opts.repoConfig;
  }

  // ------------------------------------------------------------------ identity

  ref(input: string | WorkItemRef): WorkItemRef {
    if (typeof input !== "string") return input;
    const ref = this.tracker.parseRef(input);
    if (!ref) throw new SdlcError(`Not a work item reference: "${input}"`);
    return ref;
  }

  currentUser(): Promise<Person> {
    this.me ??= this.tracker.currentUser();
    return this.me;
  }

  async whoami(): Promise<{ person: Person; roles: Role[] }> {
    const person = await this.currentUser();
    return { person, roles: await this.roles.rolesOf(person.login) };
  }

  async actor(opts: ActOptions = {}): Promise<Actor> {
    if (opts.system) {
      const person = await this.currentUser().catch(() => null);
      return { person, roles: [], system: true };
    }
    const { person, roles } = await this.whoami();
    return { person, roles, system: false };
  }

  // ------------------------------------------------------------------ reads

  async view(input: string | WorkItemRef): Promise<ItemView> {
    const item = await this.tracker.get(this.ref(input));
    const actor = await this.actor();
    const ctx = await this.evalContext(item);
    const transitions: Evaluation[] = [];
    for (const rule of this.gates.candidates(item)) {
      transitions.push(await this.gates.evaluate(item, rule, actor, ctx));
    }
    return { item, gate: this.gates.gateOf(item.state), transitions };
  }

  query(q: WorkItemQuery): Promise<WorkItem[]> {
    return this.tracker.query(q);
  }

  history(input: string | WorkItemRef): Promise<SdlcEvent[]> {
    return this.tracker.history(this.ref(input));
  }

  lint(markdown: string, type: string): LintResult {
    return lintDocument(markdown, type, this.documents);
  }

  // ------------------------------------------------------------------ creation

  async create(draft: WorkItemDraft, opts: ActOptions = {}): Promise<{ ref: WorkItemRef; warnings: string[] }> {
    const rule = this.gates.creationRule(draft.type);
    const actor = await this.actor(opts);
    const reasons: string[] = [];

    if (!actor.system && !rule.roles.some((r) => actor.roles.includes(r))) {
      reasons.push(
        `Creating a ${draft.type} needs role ${rule.roles.join(" or ")}; ${actor.person?.login ?? "you"} has ${actor.roles.join(", ") || "no SDLC roles"}.`,
      );
    }
    const like: DraftLike = {
      type: draft.type,
      acceptanceCriteria: draft.acceptanceCriteria ?? [],
      definitionOfDone: draft.definitionOfDone ?? [],
      flags: [],
      links: draft.links ?? [],
    };
    for (const name of rule.requires) {
      const failure = await getCheck(name)(like, { getItem: (r) => this.tracker.get(r) });
      if (failure) reasons.push(failure);
    }
    if (reasons.length) throw new SdlcError(`Cannot create ${draft.type}`, reasons);

    const owner = await this.resolveOwner(rule.owner, { actor, history: [], parentOf: draft.links ?? [] });
    const ref = await this.tracker.create(draft, { state: rule.initial, owner: owner === "keep" ? null : owner });
    return { ref, warnings: [] };
  }

  async update(input: string | WorkItemRef, patch: WorkItemPatch): Promise<void> {
    await this.tracker.update(this.ref(input), patch);
  }

  // ------------------------------------------------------------------ transitions

  async evaluate(input: string | WorkItemRef, transition: string, opts: ActOptions = {}): Promise<Evaluation> {
    const item = await this.tracker.get(this.ref(input));
    return this.gates.evaluate(item, this.gates.rule(transition), await this.actor(opts), {
      ...(await this.evalContext(item)),
      comment: opts.comment,
    });
  }

  async transition(input: string | WorkItemRef, transition: string, opts: ActOptions = {}): Promise<TransitionResult> {
    const ref = this.ref(input);
    const item = await this.tracker.get(ref);
    const rule = this.gates.rule(transition);
    const actor = await this.actor(opts);
    const ctx = { ...(await this.evalContext(item)), comment: opts.comment };
    const evaluation = await this.gates.evaluate(item, rule, actor, ctx);
    if (!evaluation.allowed) throw new SdlcError(`${transition} refused for ${ref.display}`, evaluation.reasons);

    const owner = await this.resolveOwner(rule.owner, { actor, history: ctx.history, parentOf: item.links, item });
    if (rule.to !== item.state) await this.tracker.setState(ref, rule.to);
    const add = rule.addFlags.filter((f) => !item.flags.includes(f));
    const remove = rule.removeFlags.filter((f) => item.flags.includes(f));
    if (add.length || remove.length) await this.tracker.setFlags(ref, add, remove);
    const newOwner = owner === "keep" ? item.owner : owner;
    const unchanged = (!item.owner && !newOwner) || sameLogin(item.owner?.login, newOwner?.login);
    if (owner !== "keep" && !unchanged) {
      await this.tracker.assign(ref, newOwner);
    }
    await this.tracker.comment(ref, auditComment(rule, evaluation, actor, newOwner, opts.comment));

    return { evaluation, item: await this.tracker.get(ref), owner: newOwner };
  }

  // ------------------------------------------------------------------ queues

  /**
   * The work waiting for a transition (e.g. `accept`: the engineers' queue of ready items): the
   * items in its from-states (or the given subset) of the types it applies to, most urgent first
   * (priority; then defects, bugs, features, tasks; then oldest). Each is evaluated for the
   * current user, with mechanical findings on its acceptance criteria.
   */
  async queue(transition: string, opts: { states?: State[]; limit?: number } = {}): Promise<QueueEntry[]> {
    const rule = this.gates.rule(transition);
    const states = opts.states ? opts.states.filter((s) => rule.from.includes(s)) : rule.from;
    if (!states.length) throw new SdlcError(`${transition} applies only from ${rule.from.join(", ")}.`);
    const items = (await this.tracker.query({ states, types: rule.types })).sort(byUrgency);
    const actor = await this.actor();
    const out: QueueEntry[] = [];
    for (const item of items.slice(0, opts.limit ?? 50)) {
      const evaluation = await this.gates.evaluate(item, rule, actor, await this.evalContext(item));
      out.push({ item, evaluation, criteriaFindings: reviewCriteria(item.acceptanceCriteria) });
    }
    return out;
  }

  // ------------------------------------------------------------------ automation

  /**
   * Apply what a merged pull request triggers (rules with `trigger: pull-request-merged`, e.g.
   * review → testing) to each work item it closes. Safe to repeat: an item already moved on is
   * skipped.
   */
  async syncPullRequest(input: PullRequestRef): Promise<SyncResult[]> {
    const repo = this.requireRepo();
    const pr = await repo.pullRequest(input);
    if (pr.state !== "merged") {
      return pr.workItems.map((ref) => ({ ref, pullRequest: pr.ref, action: "skipped", reason: `${pr.ref.display} is ${pr.state}, not merged.` }));
    }
    const out: SyncResult[] = [];
    for (const ref of pr.workItems) out.push(await this.applyMerge(ref, pr));
    return out;
  }

  /**
   * Sweep: find items waiting for a merge that has already happened (an event that was missed)
   * and apply it.
   */
  async syncMerged(): Promise<SyncResult[]> {
    const repo = this.requireRepo();
    const states = [...new Set(this.mergeRules().flatMap((r) => r.from))];
    if (!states.length) return [];
    const out: SyncResult[] = [];
    for (const item of await this.tracker.query({ states })) {
      const merged = (await repo.pullRequestsFor(item.ref)).find((p) => p.state === "merged" && p.workItems.some((w) => w.id === item.ref.id));
      if (merged) out.push(await this.applyMerge(item.ref, merged));
    }
    return out;
  }

  /** Bring a roadmap file's progress up to date from the work items that reference it. */
  async exportRoadmap(text: string, opts: RoadmapOptions): Promise<RoadmapResult> {
    const items = await this.tracker.query({});
    const repo = this.repo;
    return exportRoadmap(text, { items, pullRequestsFor: (i) => (repo ? repo.pullRequestsFor(i.ref) : Promise.resolve([])) }, opts);
  }

  private mergeRules(): TransitionRule[] {
    return this.gates.config.transitions.filter((r) => r.system && r.trigger === "pull-request-merged");
  }

  private requireRepo(): RepoProvider {
    if (!this.repo) throw new SdlcError("No repository provider is configured.");
    return this.repo;
  }

  private async applyMerge(ref: WorkItemRef, pr: PullRequestInfo): Promise<SyncResult> {
    const item = await this.tracker.get(ref);
    const base = { ref, pullRequest: pr.ref };
    const rule = this.mergeRules().find((r) => r.from.includes(item.state) && (!r.types || r.types.includes(item.type)));
    if (!rule) {
      const from = [...new Set(this.mergeRules().flatMap((r) => r.from))].join(", ");
      return { ...base, action: "skipped", reason: `${ref.display} is in ${item.state}; a merge moves items on from ${from} only.` };
    }
    try {
      const result = await this.transition(ref, rule.name, { system: true, comment: `Merged in ${pr.ref.url ?? pr.ref.display}.` });
      return { ...base, action: "transitioned", transition: rule.name, state: result.item.state, owner: result.owner?.login ?? null };
    } catch (e) {
      if (e instanceof SdlcError) return { ...base, action: "refused", transition: rule.name, reason: e.reasons.join(" ") || e.message };
      throw e;
    }
  }

  // ------------------------------------------------------------------ backlog

  /**
   * Create a reviewed backlog plan's items under its initiative. Everything is validated before
   * anything is written; items already created (with a `Work item:`) are skipped, so a failed run
   * can simply be repeated.
   */
  async createBacklog(plan: BacklogPlan, opts: BacklogOptions = {}): Promise<BacklogResult> {
    const errors = [...plan.errors];
    const warnings: string[] = [];
    const parentInput = opts.initiative ?? plan.initiative;
    const result: BacklogResult = { initiative: null, dryRun: !!opts.dryRun, errors, warnings, items: [] };

    let parent: WorkItem | null = null;
    if (!parentInput) errors.push('The plan names no initiative: add "Initiative: #<n>" above the first item.');
    else {
      try {
        parent = await this.tracker.get(this.ref(parentInput));
        result.initiative = parent.ref.display;
        if (parent.type !== "initiative") errors.push(`${parent.ref.display} is a ${parent.type}, not an initiative.`);
        else if (parent.state === "intake") {
          errors.push(`${parent.ref.display} is still in intake: finish its Initiative Summary (summary-complete) before creating its backlog.`);
        } else if (!BACKLOG_PARENT_STATES.includes(parent.state)) {
          errors.push(`${parent.ref.display} is ${parent.state}; a backlog is created while the initiative is in design or development.`);
        }
      } catch (e) {
        errors.push(e instanceof Error ? e.message : String(e));
      }
    }

    const actor = await this.actor();
    const todo = plan.items.filter((i) => !i.workItem);
    for (const type of new Set(todo.map((i) => i.type))) {
      const rule = this.gates.creationRule(type);
      if (!rule.roles.some((r) => actor.roles.includes(r))) {
        errors.push(`Creating ${type}s needs role ${rule.roles.join(" or ")}; ${actor.person?.login ?? "you"} has ${actor.roles.join(", ") || "no SDLC roles"}.`);
      }
    }
    if (opts.markReady && todo.some((i) => i.type !== "task")) {
      const mr = this.gates.rule("mark-ready");
      if (!mr.roles.some((r) => actor.roles.includes(r))) errors.push(`Marking items ready needs role ${mr.roles.join(" or ")}.`);
    }

    // Blockers that are existing work items must exist.
    const external = new Set(todo.flatMap((i) => i.blockedBy).filter((b) => !plan.items.some((x) => x.id.toLowerCase() === b.toLowerCase())));
    for (const b of external) {
      try {
        await this.tracker.get(this.ref(b));
      } catch {
        errors.push(`Blocked-by ${b} is not an existing work item.`);
      }
    }

    for (const item of todo) {
      for (const f of reviewCriteria(item.acceptanceCriteria)) warnings.push(`${item.id} ${f.criterion}: ${f.problem}`);
    }

    for (const item of plan.items) {
      result.items.push({ id: item.id, title: item.title, type: item.type, action: item.workItem ? "skip-existing" : "create", ref: item.workItem });
    }
    if (errors.length || opts.dryRun || !parent) return result;

    // Create in dependency order; resolve planned blockers to the refs just created.
    const refs = new Map<string, WorkItemRef>();
    for (const item of plan.items) if (item.workItem) refs.set(item.id.toLowerCase(), this.ref(item.workItem));
    for (const item of creationOrder(todo)) {
      const row = result.items.find((r) => r.id === item.id)!;
      try {
        const links: WorkItem["links"] = [{ kind: "parent", ref: parent.ref }];
        for (const b of item.blockedBy) links.push({ kind: "blocked-by", ref: refs.get(b.toLowerCase()) ?? this.ref(b) });
        const { ref } = await this.create({
          type: item.type,
          title: item.title,
          summary: item.summary,
          acceptanceCriteria: item.acceptanceCriteria.length ? item.acceptanceCriteria : undefined,
          definitionOfDone: item.definitionOfDone.length ? item.definitionOfDone : undefined,
          priority: item.priority,
          references: item.references,
          links,
          notes: item.notes || undefined,
        });
        refs.set(item.id.toLowerCase(), ref);
        row.action = "created";
        row.ref = ref.display;
        await opts.onCreated?.(item, ref);
        if (opts.markReady && item.type !== "task") {
          try {
            await this.transition(ref, "mark-ready");
          } catch (e) {
            warnings.push(`${item.id} (${ref.display}) was created but not marked ready: ${e instanceof SdlcError ? e.reasons.join(" ") || e.message : String(e)}`);
          }
        }
        row.state = (await this.tracker.get(ref)).state;
      } catch (e) {
        row.action = "failed";
        row.error = e instanceof SdlcError ? e.reasons.join(" ") || e.message : e instanceof Error ? e.message : String(e);
        errors.push(`${item.id} failed: ${row.error} Fix it and run again: created items are skipped.`);
        break;
      }
    }
    return result;
  }

  // ------------------------------------------------------------------ other writes

  /** Hand the item to someone else outside a transition (recorded). */
  async assign(input: string | WorkItemRef, login: string | null, opts: ActOptions = {}): Promise<void> {
    const ref = this.ref(input);
    const actor = await this.actor(opts);
    if (!actor.system && actor.roles.length === 0) {
      throw new SdlcError(`Reassigning ${ref.display} needs an SDLC role.`);
    }
    const person = login ? { login: login.replace(/^@/, "") } : null;
    await this.tracker.assign(ref, person);
    const by = actor.person ? `@${actor.person.login}` : "automation";
    const to = person ? `@${person.login}` : "nobody (queue)";
    await this.tracker.comment(ref, `**SDLC** owner → ${to} by ${by}${opts.comment ? `\n\n> ${quote(opts.comment)}` : ""}`);
  }

  async comment(input: string | WorkItemRef, markdown: string): Promise<void> {
    await this.tracker.comment(this.ref(input), markdown);
  }

  async link(from: string | WorkItemRef, kind: LinkKind, to: string | WorkItemRef): Promise<void> {
    await this.tracker.link(this.ref(from), kind, this.ref(to));
  }

  // ------------------------------------------------------------------ internals

  private async evalContext(item: WorkItem) {
    return {
      history: await this.tracker.history(item.ref),
      getItem: (r: WorkItemRef) => this.tracker.get(r),
      pullRequestsFor: this.repo ? (r: WorkItemRef) => this.repo!.pullRequestsFor(r) : undefined,
      readFile: this.repo ? (path: string) => this.repo!.readFile(path) : undefined,
      childrenOf: (r: WorkItemRef) => this.tracker.query({ parent: r }),
      documents: this.documents,
    };
  }

  private async resolveOwner(
    rule: string,
    ctx: { actor: Actor; history: SdlcEvent[]; parentOf: WorkItem["links"]; item?: WorkItem },
  ): Promise<Person | null | "keep"> {
    if (rule === "keep") return "keep";
    if (rule === "none") return null;
    if (rule === "actor") return ctx.actor.person;
    const role = /^role:(.+)$/.exec(rule)?.[1];
    if (role) {
      const members = await this.roles.membersOf(role as Role);
      return members.length === 1 ? members[0]! : null;
    }
    const m = /^actorOf:([a-z]+)(@parent)?$/.exec(rule);
    if (m) {
      const state = m[1] as WorkItem["state"];
      let history = ctx.history;
      if (m[2]) {
        const parent = ctx.parentOf.find((l) => l.kind === "parent");
        if (!parent) return null;
        history = await this.tracker.history(parent.ref);
      }
      return lastActorInto(history, state);
    }
    throw new SdlcError(`Unknown owner rule "${rule}"`);
  }
}

function quote(text: string): string {
  return text.trim().replace(/\n/g, "\n> ");
}

function auditComment(
  rule: TransitionRule,
  ev: Evaluation,
  actor: Actor,
  owner: Person | null,
  comment?: string,
): string {
  const by = actor.system ? "automation" : actor.person ? `@${actor.person.login}` : "unknown";
  const move = ev.from === ev.to ? `\`${ev.to}\`` : `\`${ev.from}\` → \`${ev.to}\``;
  const lines = [`**SDLC** \`${rule.name}\`: ${move} by ${by} · owner: ${owner ? `@${owner.login}` : "unassigned"}`];
  if (rule.addFlags.length) lines.push(`Flags added: ${rule.addFlags.map((f) => `\`${f}\``).join(", ")}`);
  if (comment?.trim()) lines.push("", `> ${quote(comment)}`);
  for (const w of ev.warnings) lines.push("", `⚠️ ${w}`);
  return lines.join("\n");
}
