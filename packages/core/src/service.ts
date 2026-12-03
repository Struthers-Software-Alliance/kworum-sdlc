/**
 * SdlcService: the one place where SDLC rules meet a backend. The MCP server (agents) and the
 * CLI (CI, hooks, people) both go through it, so a gate cannot be skipped by choosing a
 * different front door.
 */
import type { DocumentSchemas, RepoConfig, TransitionRule } from "./config.js";
import type { DraftLike } from "./checks.js";
import { getCheck } from "./checks.js";
import { lintDocument, type LintResult } from "./documents.js";
import { GateEngine, lastActorInto, type Actor, type Evaluation } from "./gates.js";
import type { RepoProvider, TrackerProvider } from "./providers.js";
import { RoleDirectory, sameLogin } from "./roles.js";
import type {
  LinkKind,
  Person,
  Role,
  SdlcEvent,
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
