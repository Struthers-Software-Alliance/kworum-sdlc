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
import { commitDateProblem, currentCommitment, parseCommitments, renderCommitment } from "./commitments.js";
import {
  DEFAULT_PR_EXEMPT,
  branchMatches,
  independentApproval,
  designOf,
  initiativeOf,
  type PullRequestCheck,
  type PullRequestValidation,
} from "./pullrequests.js";
import { computeDashboard, type Dashboard, type DashboardInput } from "./metrics.js";
import { DEFAULT_FORECAST_WEEKS, computeForecasts, type ForecastInput, type Forecasts } from "./forecast.js";
import { wipBreaches } from "./wip.js";
import { NudgePolicySchema, findNudges, flagsAllow, renderNudge, type NudgeInput, type NudgeReason } from "./nudges.js";
import type { Digest, DigestItem, DigestPolicy, PersonDigest } from "./digest.js";
import {
  GATE_CHECK,
  expectedFlags,
  expectedState,
  flagFindings,
  parseAudits,
  recordedStates,
  reportMarker,
  type Expectation,
  type FlagFindings,
  type GateCheckMode,
} from "./integrity.js";
import { attributeHistory } from "./attribution.js";
import { TRIAGE_MARKER, renderTriage, similarItems, triageFields, triageProblems } from "./triage.js";
import { checkVersion, releaseMarker, renderReleaseNotes, tagMatches, type ReleaseTrigger } from "./release.js";
import { planStatus, reviewBranch, type DocumentWhere, type PlanStatus } from "./planning.js";
import { DATE_ARG, firstWord, parseCommand, renderHelp, renderRefusal, renderUnknown, type CommandResult } from "./commands.js";
import { GateEngine, lastActorInto, type Actor, type Evaluation } from "./gates.js";
import type { RepoProvider, TrackerProvider } from "./providers.js";
import { exportRoadmap, type RoadmapOptions, type RoadmapResult } from "./roadmap.js";
import { RoleDirectory, sameLogin } from "./roles.js";
import { documentPath } from "./documents.js";
import { traceChange, type ComplianceReport, type TracedChange } from "./compliance.js";
import { RepositorySet } from "./product.js";
import { manualTestSteps, parseTestRuns, renderTestRun, runShortfalls, validateTestRun, type TestRun, type TestStepResult } from "./testing.js";
import { PRIORITIES, REVIEW_VERDICTS, ROLES, SEVERITIES, SEVERITY_TYPES, STATES } from "./types.js";
import type {
  Flag,
  LinkKind,
  Person,
  PullRequestInfo,
  PullRequestRef,
  ReviewVerdict,
  Role,
  SdlcEvent,
  State,
  WorkItem,
  WorkItemDraft,
  WorkItemPatch,
  WorkItemQuery,
  WorkItemRef,
  WorkItemType,
} from "./types.js";

export interface PullRequestView {
  pullRequest: PullRequestInfo;
  /** pr-validate's checks, against the pull request's own files. */
  validation: PullRequestValidation;
}

export interface ReviewQueueEntry {
  item: WorkItem;
  pullRequest: PullRequestInfo;
}

export interface ReviewResult {
  pullRequest: PullRequestRef;
  verdict: ReviewVerdict;
  workItems: WorkItemRef[];
}

export interface NudgeResult {
  ref: WorkItemRef;
  title: string;
  state: State;
  reasons: NudgeReason[];
  /** Whom the reminder is for: the owner, or the people who can move the item on. */
  who: string[];
  status: "nudged" | "would-nudge" | "already-nudged";
}

export interface NudgeResults {
  /** False when `policy.nudges` is not set: nothing is nudged. */
  enabled: boolean;
  results: NudgeResult[];
}

/** The daily digest (ADR-015). Off (null) when `policy.digest` is not set. */
export type DigestResult = { enabled: false; digest: null } | { enabled: true; policy: DigestPolicy; digest: Digest };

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
  /** Clock override (milliseconds) for deterministic tests; it decides what "today" is. */
  now?: () => number;
  /**
   * Act for this person instead of the signed-in account, with their roles: an automation
   * account running the comment command they wrote (ADR-011). Its audit comments name them.
   */
  actingAs?: Person;
}

/** What triage did with an incoming issue (or would, in a dry run). */
export interface TriageResult {
  ref: WorkItemRef;
  status: "triaged" | "would-triage" | "skipped";
  /** Why it was skipped. */
  reason?: string;
  type: WorkItemType;
  /** What it lacks for the product owner (it is flagged needs-clarification). */
  problems: string[];
  /** Open items it may duplicate. */
  duplicates: string[];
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

/** What a successful deployment did to one work item (ADR-009). */
export interface DeploymentResult {
  ref: WorkItemRef;
  /** The item's merged pull request that the deployment includes. */
  pullRequest: PullRequestRef;
  /**
   * notified: told where to test it; transitioned: released; warned: in production before it was
   * done; waiting: its changes in other repositories have not shipped yet (ADR-014).
   */
  action: "notified" | "transitioned" | "warned" | "waiting";
  transition?: string;
  state?: State;
  reason?: string;
}

export interface DeploymentSync {
  environment: string;
  /** Which of the repository's environments it is; null for any other (nothing to do). */
  kind: "test" | "production" | null;
  sha: string;
  results: DeploymentResult[];
  /** Why a deployment to a known environment did nothing (another release trigger, say). */
  note?: string;
}

/** What a release did to one work item (ADR-012). */
export interface ReleasedItem {
  ref: WorkItemRef;
  /** The merged pull request the tagged commit includes (a tag release). */
  pullRequest?: PullRequestRef;
  /**
   * released; would-release (a dry run); warned: tagged before it was done, or refused; waiting:
   * its changes in other repositories have not shipped yet (ADR-014).
   */
  action: "released" | "would-release" | "warned" | "waiting";
  reason?: string;
}

/** A release by tag or by `kw release` (ADR-012). */
export interface ReleaseRun {
  version: string;
  trigger: ReleaseTrigger;
  /** Why nothing was done: the repository releases another way, or the tag is not a release. */
  skipped?: string;
  results: ReleasedItem[];
  /** The version's release notes (markdown), empty when skipped. */
  notes: string;
  /** The hosted release the notes were written into. */
  notesUrl?: string | null;
}

/** How a repository releases, in a sentence: "by deployment to production". */
export function describeTrigger(trigger: ReleaseTrigger): string {
  return trigger === "deployment" ? "by deployment to production" : trigger === "tag" ? "by pushing a release tag" : "with `kw release <version>`";
}

/** Marks the one note a deployment to an environment leaves on an item. */
export const deployedMarker = (environment: string) => `<!-- kworum:deployed ${environment} -->`;
/** Hidden in a comment: the release of a repository (`here` when the ref names none) shipped this change of the item (ADR-014). */
export const shippedMarker = (pr: PullRequestRef, here: string) => `<!-- kworum:shipped ${pr.repository ?? here} ${pr.id} -->`;

const TYPE_URGENCY = ["defect", "bug", "feature", "task", "initiative"];

/** Most urgent first: priority, then severity, then defects, bugs, features, tasks, then oldest. */
export function byUrgency(a: WorkItem, b: WorkItem): number {
  const order: readonly string[] = PRIORITIES;
  const severity = (i: WorkItem) => (i.severity ? SEVERITIES.indexOf(i.severity) : SEVERITIES.length);
  return (
    order.indexOf(a.priority) - order.indexOf(b.priority) ||
    severity(a) - severity(b) ||
    TYPE_URGENCY.indexOf(a.type) - TYPE_URGENCY.indexOf(b.type) ||
    (a.createdAt ?? "").localeCompare(b.createdAt ?? "") ||
    Number(a.ref.id) - Number(b.ref.id)
  );
}

export interface ActOptions {
  comment?: string;
  /** Act as CI/automation (only for system transitions). */
  system?: boolean;
  /** Accepting work: the date (YYYY-MM-DD) the engineer commits to having it done by. */
  committedDate?: string;
}

export interface CommitResult {
  ref: WorkItemRef;
  date: string;
  /** The commitment it replaces, if there was one. */
  previous: string | null;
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
  /** The parent whose flag this move cleared (e.g. its last open defect reached testing). */
  unblocked?: string;
  /** Lane rules applied on their own after it (ADR-013), in order: the item is where the last left it. */
  followed?: string[];
  /** Why a lane rule that applies was refused (the item stays where the move left it). */
  laneRefused?: string;
}

export interface CreateResult {
  ref: WorkItemRef;
  warnings: string[];
  /** The parent this item flagged (e.g. a defect blocks the feature it was found in). */
  flaggedParent?: { ref: string; flag: Flag };
  /** Created and expedited to development (ADR-013). */
  expedited?: boolean;
}

export interface TestRunInput {
  environment: string;
  version?: string;
  steps: TestStepResult[];
  notes?: string;
}

export interface TestRunResult {
  run: TestRun;
  /** The Manual Test Script's step numbers, when the validation report can be read. */
  scriptSteps: number[] | null;
  /** Why the run does not pass the script yet (empty when it does). */
  shortfalls: string[];
}

export interface NextView {
  person: Person;
  roles: Role[];
  /** Queues the user's roles can act on: the items they own, or nobody owns. */
  queues: { transition: string; label: string; entries: QueueEntry[] }[];
  /** The user's other unfinished items, with the transitions they could perform now. */
  mine: { item: WorkItem; next: Evaluation[] }[];
}

/** Whether `state` is at or past `until` in the lifecycle (terminal states always are). */
function reached(state: State, until: State, terminal: (s: State) => boolean): boolean {
  return terminal(state) || STATES.indexOf(state) >= STATES.indexOf(until);
}

export interface GateCheckOptions {
  /** Overrides the repository's `policy.gateCheck`. */
  mode?: GateCheckMode;
  /** A difference younger than this may be a transition still being written (default 0). */
  graceMs?: number;
  now?: () => number;
  /** Wait out the grace period and check again, instead of returning `pending`. */
  wait?: (ms: number) => Promise<void>;
}

export interface GateCheckResult {
  ref: WorkItemRef;
  mode: GateCheckMode;
  /**
   * ok: in the state its audit trail gives. untracked: never had a state (not an SDLC item).
   * off: different, and the policy is off. pending: different, but too recent to judge.
   * reported / already-reported / reverted: different, and what was done about it.
   */
  status: "ok" | "untracked" | "off" | "pending" | "reported" | "already-reported" | "reverted";
  /** The states the backend recorded. */
  recorded: State[];
  /** The state the audit trail gives (null when untracked). */
  expected: State | null;
  /** Flags changed without the tools in a way that gets round a gate, when there are any. */
  flags?: FlagFindings;
  /** Who made the change, when known. */
  changedBy?: string | null;
  message?: string;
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
  private readonly now: () => number;
  private me: Promise<Person> | null = null;

  constructor(opts: SdlcServiceOptions) {
    this.tracker = opts.tracker;
    this.repo = opts.repo;
    this.gates = opts.gates;
    this.roles = opts.roles;
    this.documents = opts.documents;
    this.repoConfig = opts.repoConfig;
    this.now = opts.now ?? Date.now;
    if (opts.actingAs) this.me = Promise.resolve(opts.actingAs);
  }

  private today(): string {
    return new Date(this.now()).toISOString().slice(0, 10);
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

  /**
   * The item, its gate, and its transitions evaluated for the current user. With `withComment`,
   * as if they give the comment a transition may require (how to ask is shown, not refused).
   */
  async view(input: string | WorkItemRef, opts: { withComment?: boolean } = {}): Promise<ItemView> {
    const item = await this.tracker.get(this.ref(input));
    const actor = await this.actor();
    const ctx = { ...(await this.evalContext(item)), ...(opts.withComment ? { comment: "(given with the command)" } : {}) };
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
    return this.historyOf(this.ref(input));
  }

  /** The item's history, with changes an automation account made for a person credited to them. */
  private async historyOf(ref: WorkItemRef): Promise<SdlcEvent[]> {
    const history = await this.tracker.history(ref);
    if (!history.some((e) => e.kind === "state-changed" && e.actor?.bot)) return history;
    return attributeHistory(history, await this.tracker.comments(ref));
  }

  lint(markdown: string, type: string): LintResult {
    return lintDocument(markdown, type, this.documents);
  }

  // ------------------------------------------------------------------ creation

  /**
   * Create a work item in its type's initial state. With `expedite` (a bug for a production
   * problem, ADR-013), it then takes the `expedite` transition straight to development, with
   * `comment` as the reason.
   */
  async create(draft: WorkItemDraft, opts: ActOptions & { expedite?: boolean } = {}): Promise<CreateResult> {
    const rule = this.gates.creationRule(draft.type);
    const actor = await this.actor(opts);
    const reasons: string[] = [];
    if (!actor.system && !rule.roles.some((r) => actor.roles.includes(r))) {
      reasons.push(
        `Creating a ${draft.type} needs role ${rule.roles.join(" or ")}; ${actor.person?.login ?? "you"} has ${actor.roles.join(", ") || "no SDLC roles"}.`,
      );
    }
    if (draft.severity && !SEVERITY_TYPES.includes(draft.type)) {
      reasons.push(`Severity is for bugs and defects; a ${draft.type} has a priority only.`);
    }
    if (opts.expedite) {
      const ex = this.gates.config.transitions.find((t) => t.name === "expedite");
      if (!ex || (ex.types && !ex.types.includes(draft.type))) {
        reasons.push(`Only ${ex?.types?.join(" or ") ?? "nothing"} can be expedited; a ${draft.type} goes through the usual steps.`);
      } else if (!actor.system && !ex.roles.some((r) => actor.roles.includes(r))) {
        reasons.push(`Expediting needs role ${ex.roles.join(" or ")}; ${actor.person?.login ?? "you"} has ${actor.roles.join(", ") || "no SDLC roles"}. Create it without expediting, and ask one of them.`);
      }
      if (!opts.comment?.trim()) reasons.push("Say why it cannot wait (the comment): it is recorded as the reason for the shortcut.");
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
    for (const l of draft.links ?? []) {
      if (l.kind === "regressed-by") reasons.push("A new item is not regressed by another: link the bug to it instead (the bug's regression-of).");
      if (l.kind === "regression-of") reasons.push(...regressionProblems({ type: draft.type }, await this.tracker.get(l.ref)));
    }
    if (reasons.length) throw new SdlcError(`Cannot create ${draft.type}`, reasons);

    const owner = await this.resolveOwner(rule.owner, { actor, history: [], parentOf: draft.links ?? [] });
    const ref = await this.tracker.create(draft, { state: rule.initial, owner: owner === "keep" ? null : owner });
    const flaggedParent = await this.flagParent(draft, ref);
    if (opts.expedite) {
      const t = await this.transition(ref, "expedite", { comment: opts.comment });
      return { ref, warnings: t.evaluation.warnings, expedited: true, ...(flaggedParent ? { flaggedParent } : {}) };
    }
    return { ref, warnings: [], ...(flaggedParent ? { flaggedParent } : {}) };
  }

  /** `blocksParent`: a new item of this type flags its (unfinished) parent, and says why there. */
  private async flagParent(draft: WorkItemDraft, ref: WorkItemRef): Promise<{ ref: string; flag: Flag } | null> {
    const rule = this.gates.creationRule(draft.type).blocksParent;
    const link = (draft.links ?? []).find((l) => l.kind === "parent");
    if (!rule || !link) return null;
    const parent = await this.tracker.get(link.ref);
    if (this.gates.isTerminal(parent.state)) return null;
    if (!parent.flags.includes(rule.flag)) await this.tracker.setFlags(parent.ref, [rule.flag], []);
    await this.tracker.comment(
      parent.ref,
      `**SDLC** \`${rule.flag}\` by ${draft.type} ${ref.display}: ${draft.title}\n\n` +
        `The flag clears once every ${draft.type} of this item has reached \`${rule.until}\`.`,
    );
    return { ref: parent.ref.display, flag: rule.flag };
  }

  /**
   * The other half of `blocksParent`: once the moved item, and every other child of its type,
   * has reached `until` (or a terminal state), the parent's flag is cleared.
   */
  private async releaseParent(item: WorkItem): Promise<string | undefined> {
    const rule = this.gates.config.creation[item.type]?.blocksParent;
    const link = item.links.find((l) => l.kind === "parent");
    const done = (s: State) => reached(s, rule!.until, (x) => this.gates.isTerminal(x));
    if (!rule || !link || !done(item.state)) return undefined;
    const parent = await this.tracker.get(link.ref);
    if (!parent.flags.includes(rule.flag)) return undefined;
    for (const sibling of await this.tracker.query({ parent: parent.ref, types: [item.type] })) {
      if (sibling.ref.id === item.ref.id) continue;
      // The list may lag; the item itself is read fresh.
      if (!done((await this.tracker.get(sibling.ref)).state)) return undefined;
    }
    await this.tracker.setFlags(parent.ref, [], [rule.flag]);
    await this.tracker.comment(
      parent.ref,
      `**SDLC** \`${rule.flag}\` cleared: ${item.type} ${item.ref.display} reached \`${item.state}\`, and no other ${item.type} of this item is open.`,
    );
    return parent.ref.display;
  }

  /** Change an item's fields. Its type changes only through retype, which checks who may. */
  async update(input: string | WorkItemRef, patch: Omit<WorkItemPatch, "type">): Promise<void> {
    const { type: _type, ...rest } = patch as WorkItemPatch;
    const ref = this.ref(input);
    if (rest.severity) {
      const item = await this.tracker.get(ref);
      if (!SEVERITY_TYPES.includes(item.type)) throw new SdlcError(`${ref.display} not changed`, [`Severity is for bugs and defects; ${ref.display} is a ${item.type}, which has a priority only.`]);
    }
    await this.tracker.update(ref, rest);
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
    const committed = opts.committedDate?.trim();
    const commitProblem = !committed
      ? null
      : rule.to !== "development" || item.state === "development"
        ? `A committed date is given when work is accepted (a move into development), not with ${transition}. To change one, use commit.`
        : commitDateProblem(committed, this.today());
    const reasons = [...evaluation.reasons, ...(commitProblem ? [commitProblem] : [])];
    if (!evaluation.allowed || commitProblem) throw new SdlcError(`${transition} refused for ${ref.display}`, reasons);

    const owner = await this.resolveOwner(rule.owner, { actor, history: ctx.history, parentOf: item.links, item });
    // A transition also repairs an item recorded in no state, or several (a hand edit).
    if (rule.to !== item.state || item.recordedStates) await this.tracker.setState(ref, rule.to);
    const add = rule.addFlags.filter((f) => !item.flags.includes(f));
    const remove = rule.removeFlags.filter((f) => item.flags.includes(f));
    if (add.length || remove.length) await this.tracker.setFlags(ref, add, remove);
    const newOwner = owner === "keep" ? item.owner : owner;
    const unchanged = (!item.owner && !newOwner) || sameLogin(item.owner?.login, newOwner?.login);
    if (owner !== "keep" && !unchanged) {
      await this.tracker.assign(ref, newOwner);
    }
    await this.tracker.comment(ref, auditComment(rule, evaluation, actor, newOwner, opts.comment));
    if (committed) await this.tracker.comment(ref, renderCommitment(committed));

    const after = await this.tracker.get(ref);
    const unblocked = await this.releaseParent(after);
    const result: TransitionResult = { evaluation, item: after, owner: newOwner, ...(unblocked ? { unblocked } : {}) };
    return this.followLanes(result);
  }

  /**
   * Apply the rules a lane adds for the state an item just entered (`trigger: entered`,
   * ADR-013): automated testing, waived UAT. Each is a system transition with its own audit
   * comment. One that is refused leaves the item where it is, with a comment saying why, once
   * per entry into the state.
   */
  private async followLanes(result: TransitionResult): Promise<TransitionResult> {
    const item = result.item;
    const rule = this.gates.config.transitions.find(
      (r) =>
        r.system &&
        r.trigger === "entered" &&
        r.from.includes(item.state) &&
        (!r.types || r.types.includes(item.type)) &&
        // a rule that would change nothing (uat → uat, its flag already set) has been applied
        !(r.to === item.state && r.addFlags.every((f) => item.flags.includes(f)) && !r.removeFlags.some((f) => item.flags.includes(f))),
    );
    if (!rule) return result;
    try {
      const next = await this.transition(item.ref, rule.name, { system: true, comment: rule.note });
      return { ...next, evaluation: result.evaluation, owner: next.owner, followed: [rule.name, ...(next.followed ?? [])], ...(result.unblocked && !next.unblocked ? { unblocked: result.unblocked } : {}) };
    } catch (e) {
      if (!(e instanceof SdlcError)) throw e;
      const why = e.reasons.join(" ") || e.message;
      const manual = this.gates.candidates(item).find((r) => !r.system && r.queue)?.name;
      await this.tracker.comment(
        item.ref,
        `**SDLC** \`${rule.name}\` not applied: ${why} ${item.ref.display} stays in \`${item.state}\`${manual ? `, for the usual step (\`${manual}\`)` : ""}.`,
      );
      return { ...result, laneRefused: why };
    }
  }

  // ------------------------------------------------------------------ commitments

  /**
   * Commit to a date an accepted item will be done by, or change the date (with the reason).
   * The item's owner or an engineer may, while it is being built, reviewed, tested or in UAT.
   */
  async commit(input: string | WorkItemRef, date: string, opts: { comment?: string } = {}): Promise<CommitResult> {
    const ref = this.ref(input);
    const item = await this.tracker.get(ref);
    const actor = await this.actor();
    const previous = currentCommitment(parseCommitments(await this.tracker.comments(ref)))?.date ?? null;
    const reasons: string[] = [];
    const open: State[] = ["development", "review", "testing", "uat"];
    if (!open.includes(item.state)) reasons.push(`${ref.display} is in ${item.state}: commit to a date once the work is accepted (development) and until it is done.`);
    else if (item.flags.includes("uat-passed")) reasons.push(`${ref.display} has passed UAT: it is done, so there is nothing left to commit to.`);
    const owns = sameLogin(item.owner?.login, actor.person?.login);
    if (!owns && !actor.roles.includes("engineer")) {
      reasons.push(`Committing to a date is for the item's owner or an engineer; ${actor.person?.login ?? "you"} is neither.`);
    }
    const problem = commitDateProblem(date.trim(), this.today());
    if (problem) reasons.push(problem);
    if (previous === date.trim()) reasons.push(`${ref.display} is already committed to ${previous}.`);
    if (previous && !opts.comment?.trim()) reasons.push(`Say why the date changes from ${previous} (a comment), so the team can see what moved it.`);
    if (reasons.length) throw new SdlcError(`commit refused for ${ref.display}`, reasons);
    await this.tracker.comment(ref, renderCommitment(date.trim(), { ...(previous ? { previous } : {}), reason: opts.comment }));
    return { ref, date: date.trim(), previous };
  }

  // ------------------------------------------------------------------ test runs

  /**
   * Record a tester's results for the item's manual test script (ADR-006). Returns the run and,
   * when the validation report can be read, whether it covers and passes every step.
   */
  async recordTestRun(input: string | WorkItemRef, run: TestRunInput): Promise<TestRunResult> {
    const ref = this.ref(input);
    const item = await this.tracker.get(ref);
    const actor = await this.actor();
    const reasons: string[] = [];
    if (!actor.roles.length) reasons.push(`Recording a test run needs an SDLC role; ${actor.person?.login ?? "you"} has none.`);
    if (item.state !== "testing" && item.state !== "uat") {
      reasons.push(`${ref.display} is in ${item.state}: test runs are recorded while an item is in testing or uat.`);
    }
    reasons.push(...validateTestRun(run));
    if (reasons.length) throw new SdlcError(`Cannot record a test run on ${ref.display}`, reasons);

    const recorded: TestRun = {
      by: actor.person?.login ?? null,
      at: new Date(this.now()).toISOString(),
      environment: run.environment.trim(),
      ...(run.version?.trim() ? { version: run.version.trim() } : {}),
      steps: run.steps.map((s) => ({ ...s, observed: s.observed.trim(), ...(s.evidence?.length ? { evidence: s.evidence } : {}) })),
      ...(run.notes?.trim() ? { notes: run.notes.trim() } : {}),
    };
    await this.tracker.comment(ref, renderTestRun(recorded));
    const scriptSteps = await this.scriptSteps(item);
    return { run: recorded, scriptSteps, shortfalls: scriptSteps ? runShortfalls(recorded, scriptSteps) : [] };
  }

  /** The test runs recorded on an item, oldest first. */
  async testRuns(input: string | WorkItemRef): Promise<{ runs: TestRun[]; scriptSteps: number[] | null }> {
    const ref = this.ref(input);
    const item = await this.tracker.get(ref);
    return { runs: parseTestRuns(await this.tracker.comments(ref)), scriptSteps: await this.scriptSteps(item) };
  }

  /** The Manual Test Script's step numbers from the item's merged validation report, or null. */
  private async scriptSteps(item: WorkItem): Promise<number[] | null> {
    const path = documentPath(item.references, "validation-report");
    const text = path && this.repo ? await this.repo.readFile(path) : null;
    return text === null ? null : manualTestSteps(text);
  }

  // ------------------------------------------------------------------ what next

  /**
   * What the current user can do now: each queue (a transition marked `queue:` in the gate
   * rules) their roles can act on, with the items they own or nobody owns; then their other
   * unfinished items, with the transitions they could perform on each.
   */
  async next(opts: { limit?: number } = {}): Promise<NextView> {
    const { person, roles } = await this.whoami();
    const actor: Actor = { person, roles, system: false };
    const queues: NextView["queues"] = [];
    const listed = new Set<string>();
    for (const rule of this.gates.config.transitions) {
      if (!rule.queue || rule.system || !rule.roles.some((r) => roles.includes(r))) continue;
      const entries = (await this.queue(rule.name, { limit: opts.limit })).filter(
        (e) => !e.item.owner || sameLogin(e.item.owner.login, person.login),
      );
      if (!entries.length) continue;
      entries.forEach((e) => listed.add(e.item.ref.id));
      queues.push({ transition: rule.name, label: rule.queue, entries });
    }

    const open = STATES.filter((s) => !this.gates.isTerminal(s));
    const mine: NextView["mine"] = [];
    for (const item of (await this.tracker.query({ owner: person.login, states: open })).sort(byUrgency)) {
      if (listed.has(item.ref.id)) continue;
      const ctx = await this.evalContext(item);
      const next: Evaluation[] = [];
      for (const rule of this.gates.candidates(item)) {
        if (rule.system || !rule.roles.some((r) => roles.includes(r))) continue;
        next.push(await this.gates.evaluate(item, rule, actor, ctx));
      }
      mine.push({ item, next });
    }
    return { person, roles, queues, mine };
  }

  // ------------------------------------------------------------------ planning

  /**
   * Where an initiative's planning stands (`/kw:plan`): each step, done or not, who takes it and
   * with which skill, and the next. Documents are looked for on the default branch, then on the
   * review branch the planning skill pushes them to. Without a ref: every open initiative.
   */
  async planStatus(input?: string | WorkItemRef): Promise<PlanStatus[]> {
    const initiatives = input
      ? [await this.tracker.get(this.ref(input))]
      : (await this.tracker.query({ types: ["initiative"] })).filter((i) => !this.gates.isTerminal(i.state));
    const { roles } = await this.whoami();
    const out: PlanStatus[] = [];
    for (const initiative of initiatives) {
      if (initiative.type !== "initiative") {
        throw new SdlcError(`${initiative.ref.display} is a ${initiative.type}`, ['Planning is for initiatives: `kw_query_work_items` with `types: ["initiative"]` lists them.']);
      }
      const folder = initiative.references.find((r) => /^docs\/sdlc\/[^/]+\/$/.test(r)) ?? null;
      const where = async (kind: string, step: Parameters<typeof reviewBranch>[1]): Promise<DocumentWhere> => {
        if (!folder || !this.repo) return "none";
        const path = documentPath(initiative.references, kind) ?? `${folder}${kind}.md`;
        if ((await this.repo.readFile(path)) !== null) return "merged";
        return (await this.repo.readFile(path, reviewBranch(folder, step)).catch(() => null)) !== null ? "branch" : "none";
      };
      out.push(
        planStatus({
          initiative,
          folder,
          documents: {
            "initiative-summary": await where("initiative-summary", "summary"),
            "architecture-proposal": await where("architecture-proposal", "architecture"),
            "infrastructure-request": await where("infrastructure-request", "infrastructure"),
            "backlog-plan": await where("backlog-plan", "backlog"),
            "foundation-plan": await where("foundation-plan", "foundation"),
          },
          children: await this.tracker.query({ parent: initiative.ref }),
          terminal: (s) => this.gates.isTerminal(s),
          roles,
        }),
      );
    }
    return out;
  }

  // ------------------------------------------------------------------ queues

  /**
   * Make a transition on every item in its queue, with one comment: batched UAT sign-off
   * (`uat-pass`, ADR-013), say. Each item goes through the gates on its own; those refused are
   * listed with the reasons, and the rest still move. A dry run only evaluates.
   */
  async transitionQueue(transition: string, opts: ActOptions & { dryRun?: boolean } = {}): Promise<{ ref: WorkItemRef; title: string; done: boolean; dryRun?: boolean; reasons: string[] }[]> {
    const rule = this.gates.rule(transition);
    if (rule.system || !rule.queue) throw new SdlcError(`${transition} has no queue`, [`Only a step people take from a queue can be done for a whole queue: ${this.gates.config.transitions.filter((r) => r.queue && !r.system).map((r) => r.name).join(", ")}.`]);
    const out: { ref: WorkItemRef; title: string; done: boolean; dryRun?: boolean; reasons: string[] }[] = [];
    for (const entry of await this.queue(transition, { limit: 500 })) {
      const base = { ref: entry.item.ref, title: entry.item.title };
      if (opts.dryRun) {
        const ev = await this.evaluate(entry.item.ref, transition, opts);
        out.push({ ...base, done: false, dryRun: true, reasons: ev.allowed ? [] : ev.reasons });
        continue;
      }
      try {
        await this.transition(entry.item.ref, transition, opts);
        out.push({ ...base, done: true, reasons: [] });
      } catch (e) {
        if (!(e instanceof SdlcError)) throw e;
        out.push({ ...base, done: false, reasons: e.reasons.length ? e.reasons : [e.message] });
      }
    }
    return out;
  }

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
    // Items sent back carry the flag this transition clears (needs-clarification, for
    // mark-ready): they come first. Items that already carry what it adds have nothing left to
    // do (uat-pass on an item that has passed UAT).
    const sentBack = (i: WorkItem) => (rule.removeFlags.some((f) => i.flags.includes(f)) ? 0 : 1);
    const done = (i: WorkItem) => rule.to === i.state && rule.addFlags.length > 0 && rule.addFlags.every((f) => i.flags.includes(f));
    const items = (await this.tracker.query({ states, types: rule.types }))
      .filter((i) => !done(i))
      .sort((a, b) => sentBack(a) - sentBack(b) || byUrgency(a, b));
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

  /**
   * A successful deployment (ADR-009). To the test environment: each item in testing or UAT whose
   * change it includes gets one note, so the tester and the product owner know where to try it.
   * To production: each item it includes moves on by the rules with `trigger:
   * deployed-to-production` (uat → released once UAT has passed); an item that is not done yet
   * gets one warning instead. Safe to repeat.
   */
  async syncDeployment(d: { environment: string; sha: string; url?: string }): Promise<DeploymentSync> {
    const repo = this.requireRepo();
    const envs = this.repoConfig?.environments ?? {};
    const kind = d.environment === envs.production ? "production" : d.environment === envs.test ? "test" : null;
    const out: DeploymentSync = { environment: d.environment, kind, sha: d.sha, results: [] };
    if (!kind) return out;
    if (kind === "production" && this.releaseTrigger() !== "deployment") {
      return { ...out, note: `nothing to do: this repository releases ${describeTrigger(this.releaseTrigger())} (release.trigger in .kworum/config.yml)` };
    }
    // One note per environment, and per repository when the product has several.
    const marker = deployedMarker(repo instanceof RepositorySet ? `${d.environment} ${repo.here.name}` : d.environment);
    const rules = this.releaseRules();
    const where = "`" + d.environment + "` at " + d.sha.slice(0, 7) + (d.url ? ` (${d.url})` : "");
    const states = [...new Set<State>(["testing", "uat", ...rules.flatMap((r) => r.from)])];
    for (const item of await this.tracker.query({ states })) {
      const pr = await this.deployedChange(repo, item, d.sha);
      if (!pr) continue;
      const base = { ref: item.ref, pullRequest: pr.ref };
      const change = pr.ref.display; // the backend links it
      const noted = async () => (await this.tracker.comments(item.ref)).some((c) => c.body.includes(marker));

      if (kind === "test") {
        if (await noted()) continue;
        await this.tracker.comment(item.ref, `**SDLC** deployed: ${where} includes this item's change (${change}). Test it there.\n\n${marker}`);
        out.results.push({ ...base, action: "notified" });
        continue;
      }

      const waiting = await this.changesStillToShip(item, pr, where);
      if (waiting.length) {
        out.results.push({ ...base, action: "waiting", reason: `Its changes in other repositories have not shipped yet: ${waiting.map((p) => p.ref.display).join(", ")}.` });
        continue;
      }
      const released = await this.releaseItem(item, `Deployed to ${where}.`, `${d.environment}@${d.sha.slice(0, 7)}`);
      if (released.done) {
        out.results.push({ ...base, action: "transitioned", transition: released.transition, state: released.state });
        continue;
      }
      const reason = released.reason;
      if (await noted()) continue;
      await this.tracker.comment(
        item.ref,
        `**SDLC** deployed before it was done: ${where} includes this item's change (${change}). ${reason} The daily sweep releases it once it is ready.\n\n${marker}`,
      );
      out.results.push({ ...base, action: "warned", reason });
    }
    return out;
  }

  /** Sweep: apply the latest successful deployment to each environment (an event that was missed). */
  async syncDeployments(): Promise<DeploymentSync[]> {
    const repo = this.requireRepo();
    const envs = this.repoConfig?.environments ?? {};
    const out: DeploymentSync[] = [];
    for (const environment of new Set([envs.test, envs.production])) {
      if (!environment) continue;
      const latest = (await repo.deployments({ environment, limit: 20 })).find((x) => x.status === "success");
      if (latest) out.push(await this.syncDeployment({ environment, sha: latest.sha, url: latest.url }));
    }
    return out;
  }

  /** The item's latest merged pull request in this repository, if the deployed commit includes it. */
  private async deployedChange(repo: RepoProvider, item: WorkItem, sha: string): Promise<PullRequestInfo | null> {
    const here = (p: PullRequestInfo) => !(repo instanceof RepositorySet) || repo.isHere(p.ref);
    const merged = (await repo.pullRequestsFor(item.ref))
      .filter((p) => p.state === "merged" && here(p) && p.workItems.some((w) => w.id === item.ref.id))
      .sort((a, b) => (b.mergedAt ?? "").localeCompare(a.mergedAt ?? ""));
    const last = merged[0];
    const commit = last ? await repo.mergeCommit(last.ref) : null;
    return last && commit && (await repo.includesCommit(commit, sha)) ? last : null;
  }

  /**
   * An item built in several of the product's repositories (ADR-014) is released by the release
   * that ships the last of its changes. This repository's release includes `pr`: record that it
   * shipped (once), and return the latest merged change of each other repository that has not
   * shipped yet. Empty for an item built here only, or once every change has shipped.
   */
  private async changesStillToShip(item: WorkItem, pr: PullRequestInfo, where: string): Promise<PullRequestInfo[]> {
    const repo = this.repo;
    if (!(repo instanceof RepositorySet)) return [];
    const latest = new Map<string, PullRequestInfo>();
    for (const p of await repo.pullRequestsFor(item.ref)) {
      if (p.state !== "merged" || repo.isHere(p.ref) || !p.workItems.some((w) => w.id === item.ref.id)) continue;
      const have = latest.get(p.ref.repository!);
      if (!have || (p.mergedAt ?? "") > (have.mergedAt ?? "")) latest.set(p.ref.repository!, p);
    }
    if (!latest.size) return [];
    const comments = await this.tracker.comments(item.ref);
    const shipped = (p: PullRequestInfo) => comments.some((c) => c.body.includes(shippedMarker(p.ref, repo.here.name)));
    const waiting = [...latest.values()].filter((p) => !shipped(p));
    if (waiting.length && !shipped(pr)) {
      await this.tracker.comment(
        item.ref,
        `**SDLC** shipped: ${where} includes this item's change in ${repo.here.name} (${pr.ref.display}). It is released once its other changes ship too: ${waiting.map((p) => p.ref.display).join(", ")}.\n\n${shippedMarker(pr.ref, repo.here.name)}`,
      );
    }
    return waiting;
  }

  private releaseRules(): TransitionRule[] {
    return this.gates.config.transitions.filter((r) => r.system && r.trigger === "released");
  }

  /** What releases work here (ADR-012): the setting, or by default a production deployment if there is one. */
  releaseTrigger(): ReleaseTrigger {
    return this.repoConfig?.release.trigger ?? (this.repoConfig?.environments.production ? "deployment" : "manual");
  }

  /**
   * Release one item by the `released` rules, recording the version; or say why not (it is not
   * done, or no rule moves it from its state).
   */
  private async releaseItem(
    item: WorkItem,
    comment: string,
    version: string,
  ): Promise<{ done: true; transition: string; state: State } | { done: false; reason: string }> {
    const rule = this.releaseRules().find((r) => r.from.includes(item.state) && (!r.types || r.types.includes(item.type)));
    if (!rule) return { done: false, reason: "It is in `" + item.state + "`, not ready for release." };
    try {
      const result = await this.transition(item.ref, rule.name, { system: true, comment: `${comment}\n\n${releaseMarker(version)}` });
      return { done: true, transition: rule.name, state: result.item.state };
    } catch (e) {
      if (!(e instanceof SdlcError)) throw e;
      return { done: false, reason: e.reasons.join(" ") || e.message };
    }
  }

  /**
   * A pushed tag (ADR-012, `release.trigger: tag`): each item whose merged change the tagged
   * commit includes is released in that version; one that is not done yet gets one warning, and
   * a later tag releases it. The notes go into the tag's hosted release. Safe to repeat.
   */
  async releaseTag(t: { tag: string; sha: string }): Promise<ReleaseRun> {
    const trigger = this.releaseTrigger();
    const run: ReleaseRun = { version: t.tag, trigger, results: [], notes: "" };
    if (trigger !== "tag") return { ...run, skipped: `This repository releases ${describeTrigger(trigger)}, not by tag (release.trigger in .kworum/config.yml).` };
    const pattern = this.repoConfig?.release.tags ?? "v*";
    if (!tagMatches(pattern, t.tag)) return { ...run, skipped: `${t.tag} is not a release tag (release.tags: "${pattern}").` };
    const repo = this.requireRepo();
    const at = `\`${t.tag}\` (${t.sha.slice(0, 7)})`;
    const early = `<!-- kworum:tagged-early ${t.tag} -->`;
    const states = [...new Set<State>(["testing", "uat", ...this.releaseRules().flatMap((r) => r.from)])];
    for (const item of await this.tracker.query({ states })) {
      const pr = await this.deployedChange(repo, item, t.sha);
      if (!pr) continue;
      const waiting = await this.changesStillToShip(item, pr, at);
      if (waiting.length) {
        run.results.push({ ref: item.ref, pullRequest: pr.ref, action: "waiting", reason: `Its changes in other repositories have not shipped yet: ${waiting.map((p) => p.ref.display).join(", ")}.` });
        continue;
      }
      const released = await this.releaseItem(item, `Released in ${at}.`, t.tag);
      if (released.done) {
        run.results.push({ ref: item.ref, pullRequest: pr.ref, action: "released" });
        continue;
      }
      if ((await this.tracker.comments(item.ref)).some((c) => c.body.includes(early))) continue;
      await this.tracker.comment(
        item.ref,
        `**SDLC** tagged before it was done: ${at} includes this item's change (${pr.ref.display}). ${released.reason} The next release tag that includes it releases it once it is ready.\n\n${early}`,
      );
      run.results.push({ ref: item.ref, pullRequest: pr.ref, action: "warned", reason: released.reason });
    }
    const notes = await this.releaseNotes(t.tag, { updatedSince: this.now() - 30 * 86_400_000 });
    run.notes = notes.notes;
    if (notes.items.length && this.repoConfig?.release.notes !== false && repo.publishReleaseNotes) {
      run.notesUrl = await repo.publishReleaseNotes(t.tag, notes.notes);
    }
    return run;
  }

  /**
   * `kw release <version>` (ADR-012, `release.trigger: manual`): release every item whose UAT has
   * passed, in that version, by someone holding a role in `release.roles`.
   */
  async release(version: string, opts: { dryRun?: boolean; comment?: string } = {}): Promise<ReleaseRun> {
    const v = version.trim();
    const trigger = this.releaseTrigger();
    const actor = await this.actor();
    const may = this.repoConfig?.release.roles ?? ["product-owner"];
    const reasons: string[] = [];
    const bad = checkVersion(v);
    if (bad) reasons.push(bad);
    if (trigger !== "manual") {
      reasons.push(
        `This repository releases ${describeTrigger(trigger)} (release.trigger in .kworum/config.yml), so \`kw release\` would give \`released\` a second meaning. ${trigger === "tag" ? "Push the tag instead" : "Deploy to production instead"}, or set \`release.trigger: manual\`.`,
      );
    }
    if (!actor.roles.some((r) => may.includes(r))) {
      reasons.push(`Releasing needs role ${may.join(" or ")} (release.roles); ${actor.person?.login ?? "you"} ${actor.roles.length ? `has ${actor.roles.join(", ")}` : "has no SDLC role"}.`);
    }
    if (reasons.length) throw new SdlcError(`Nothing released`, reasons);

    const rules = this.releaseRules();
    const ready = (await this.tracker.query({ states: [...new Set(rules.flatMap((r) => r.from))] })).filter(
      (i) => i.flags.includes("uat-passed") && rules.some((r) => r.from.includes(i.state) && (!r.types || r.types.includes(i.type))),
    );
    const run: ReleaseRun = { version: v, trigger, results: [], notes: "" };
    if (opts.dryRun) {
      return { ...run, results: ready.map((i) => ({ ref: i.ref, action: "would-release" })), notes: renderReleaseNotes(v, ready) };
    }
    const by = actor.person ? ` by @${actor.person.login}` : "";
    for (const item of ready) {
      const released = await this.releaseItem(item, `Released in \`${v}\`${by}.${opts.comment?.trim() ? `\n\n${opts.comment.trim()}` : ""}`, v);
      run.results.push(released.done ? { ref: item.ref, action: "released" } : { ref: item.ref, action: "warned", reason: released.reason });
    }
    run.notes = (await this.releaseNotes(v)).notes;
    return run;
  }

  /** The notes of a version: the released items whose release recorded it (ADR-012). */
  async releaseNotes(version: string, opts: { updatedSince?: number } = {}): Promise<{ version: string; items: WorkItem[]; notes: string }> {
    const marker = releaseMarker(version.trim());
    const items: WorkItem[] = [];
    for (const item of await this.tracker.query({ states: ["released"] })) {
      if (opts.updatedSince && item.updatedAt && Date.parse(item.updatedAt) < opts.updatedSince) continue;
      if ((await this.tracker.comments(item.ref)).some((c) => c.body.includes(marker))) items.push(item);
    }
    return { version: version.trim(), items, notes: renderReleaseNotes(version.trim(), items) };
  }

  /**
   * The compliance export: every work item released in the period (`from` to `to`, YYYY-MM-DD,
   * both days included; `to` is today when not given), traced to its requirement, the people who
   * approved each step, its pull requests, test runs and validation report, with the exceptions a
   * reviewer should look at first. Initiatives are not changes, so they are left out.
   */
  async audit(opts: { from: string; to?: string }): Promise<ComplianceReport> {
    const now = this.now();
    const to = opts.to ?? new Date(now).toISOString().slice(0, 10);
    const isDay = (d: string) => {
      const ms = /^\d{4}-\d{2}-\d{2}$/.test(d) ? Date.parse(`${d}T00:00:00Z`) : Number.NaN;
      return !Number.isNaN(ms) && new Date(ms).toISOString().startsWith(d);
    };
    const reasons: string[] = [];
    if (!isDay(opts.from)) reasons.push(`The period's first day, "${opts.from}", is not a date: write it as YYYY-MM-DD.`);
    if (!isDay(to)) reasons.push(`The period's last day, "${to}", is not a date: write it as YYYY-MM-DD.`);
    if (!reasons.length && opts.from > to) reasons.push(`The period starts (${opts.from}) after it ends (${to}): swap them.`);
    if (reasons.length) throw new SdlcError("Cannot audit", reasons);

    const start = Date.parse(`${opts.from}T00:00:00Z`);
    const end = Date.parse(`${to}T00:00:00Z`) + 86_400_000;
    const parents = new Map<string, { ref: string; title: string } | null>();
    const parentOf = async (item: WorkItem) => {
      const link = item.links.find((l) => l.kind === "parent");
      if (!link) return null;
      if (!parents.has(link.ref.id)) {
        const p = await this.tracker.get(link.ref).catch(() => null);
        parents.set(link.ref.id, p ? { ref: p.ref.display, title: p.title } : { ref: link.ref.display, title: "" });
      }
      return parents.get(link.ref.id)!;
    };
    const entries: TracedChange[] = [];
    for (const item of await this.tracker.query({ states: ["released"] })) {
      if (item.type === "initiative") continue;
      // Not changed since before the period: released before it.
      if (item.updatedAt && Date.parse(item.updatedAt) < start) continue;
      const history = await this.historyOf(item.ref);
      const released = [...history].reverse().find((e) => e.kind === "state-changed" && e.to === "released");
      const at = released ? Date.parse(released.at) : Number.NaN;
      if (!(at >= start && at < end)) continue;
      const path = documentPath(item.references, "validation-report");
      entries.push(
        traceChange(
          {
            item,
            history,
            comments: await this.tracker.comments(item.ref),
            pullRequests: this.repo ? await this.repo.pullRequestsFor(item.ref) : [],
            report: { path, text: path && this.repo ? await this.repo.readFile(path) : null },
            parent: await parentOf(item),
          },
          this.documents,
        ),
      );
    }
    entries.sort((a, b) => a.releasedAt.localeCompare(b.releasedAt));
    return { from: opts.from, to, generatedAt: new Date(now).toISOString(), entries };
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
    const rules = this.mergeRules().filter((r) => r.from.includes(item.state) && (!r.types || r.types.includes(item.type)));
    if (!rules.length) {
      const from = [...new Set(this.mergeRules().flatMap((r) => r.from))].join(", ");
      return { ...base, action: "skipped", reason: `${ref.display} is in ${item.state}; a merge moves items on from ${from} only.` };
    }
    // Several can apply (merge-expedited, then merge): the first whose requirements pass, or the
    // last, the general one, to report why not.
    let rule = rules.at(-1)!;
    if (rules.length > 1) {
      const actor = await this.actor({ system: true });
      const ctx = await this.evalContext(item);
      for (const r of rules) {
        if ((await this.gates.evaluate(item, r, actor, ctx)).allowed) {
          rule = r;
          break;
        }
      }
    }
    try {
      const result = await this.transition(ref, rule.name, { system: true, comment: `Merged in ${pr.ref.url ?? pr.ref.display}.` });
      return { ...base, action: "transitioned", transition: rule.name, state: result.item.state, owner: result.owner?.login ?? null };
    } catch (e) {
      if (e instanceof SdlcError) return { ...base, action: "refused", transition: rule.name, reason: e.reasons.join(" ") || e.message };
      throw e;
    }
  }

  // ------------------------------------------------------------------ pull request validation

  /**
   * pr-validate (ADR-008): does the pull request deliver accepted work, with its validation
   * report, approved by someone other than its author? `readFile` reads the pull request's own
   * files (in CI, the checked-out merge commit), since its report is not merged yet.
   */
  async validatePullRequest(input: PullRequestRef, opts: { readFile: (path: string) => Promise<string | null> }): Promise<PullRequestValidation> {
    const pr = await this.requireRepo().pullRequest(input);
    const checks: PullRequestCheck[] = [];
    const done = (kind: PullRequestValidation["kind"]): PullRequestValidation => ({
      pullRequest: pr.ref,
      kind,
      passed: checks.every((c) => c.passed),
      checks,
    });

    // A review left after the merge (or on a closed pull request) changes nothing to check.
    if (pr.state !== "open") {
      checks.push({ name: pr.state, passed: true, detail: `${pr.ref.display} is ${pr.state}: there is nothing left to check.` });
      return done("exempt");
    }

    const exempt = [...DEFAULT_PR_EXEMPT, ...(this.repoConfig?.policy.prValidate.exempt ?? [])].find((g) => branchMatches(g, pr.branch));
    if (exempt) {
      checks.push({ name: "exempt", passed: true, detail: `Branch \`${pr.branch}\` matches \`${exempt}\`, so it is not checked.` });
      return done("exempt");
    }

    if (pr.workItems.length) {
      for (const ref of pr.workItems) {
        const item = await this.tracker.get(ref);
        checks.push(acceptedCheck(item));
        if (item.type !== "initiative") checks.push(await this.reportCheck(item, opts.readFile));
      }
      checks.push(independentApproval(pr));
      return done("work");
    }

    const named = initiativeOf(pr.body);
    if (named) {
      const ref = this.tracker.parseRef(named);
      const item = ref ? await this.tracker.get(ref).catch(() => null) : null;
      checks.push(
        item?.type === "initiative"
          ? { name: "initiative", passed: true, detail: `A stage document for ${item.ref.display} (\`${item.state}\`): merging it is its review.` }
          : { name: "initiative", passed: false, detail: `"Initiative: ${named}" does not name an initiative.` },
      );
      checks.push(independentApproval(pr));
      return done("stage-document");
    }

    const designFor = designOf(pr.body);
    if (designFor) {
      const ref = this.tracker.parseRef(designFor);
      const item = ref ? await this.tracker.get(ref).catch(() => null) : null;
      if (!item || item.type === "initiative") {
        checks.push({ name: "design", passed: false, detail: `"Design: ${designFor}" does not name a feature or bug.` });
      } else {
        checks.push(
          item.state === "design"
            ? { name: "design", passed: true, detail: `The design of ${item.ref.display}: merging it is its review.` }
            : {
                name: "design",
                passed: false,
                detail: `${item.ref.display} is in \`${item.state}\`, not \`design\`: a design is reviewed while its item is in design (the product owner's \`request-design\` puts it there).`,
              },
        );
        checks.push(await this.designCheck(item, opts.readFile));
      }
      checks.push(independentApproval(pr));
      return done("design");
    }

    const closing = this.repo?.closingReference?.({ backend: this.tracker.backend, id: "<n>", display: "#<n>" }) ?? "Closes #<n>";
    checks.push({
      name: "work item",
      passed: false,
      detail:
        `It closes no work item. Add \`${closing}\` for the item it delivers, or create one first ` +
        "(`/kw:create-task` for engineering work nobody outside the team will notice). A stage " +
        "document's pull request names its initiative instead (`Initiative: #<n>`), and a design's " +
        "names its item (`Design: #<n>`). Branches matching `policy.prValidate.exempt` are not checked.",
    });
    return done("unlinked");
  }

  // ------------------------------------------------------------------ pull request review

  /**
   * A pull request reference from its number (`12`, `#12`, `!12`), or in another of the product's
   * repositories, as it is shown (`my-org/shop-api#12`, ADR-014).
   */
  pullRequestRef(input: string | PullRequestRef): PullRequestRef {
    if (typeof input !== "string") return input;
    const repo = this.requireRepo();
    const m = /^(?:(.+?)[#!])?[#!]?(\d+)$/.exec(input.trim());
    if (!m) throw new SdlcError(`Not a pull request number: "${input}"`);
    const [, repository, id] = m as unknown as [string, string | undefined, string];
    if (repository && repo instanceof RepositorySet && !repo.isHere({ backend: repo.backend, id, display: "", repository })) {
      if (!repo.names().includes(repository)) {
        throw new SdlcError(`No pull request "${input}"`, [`${repository} is not one of this product's repositories: ${repo.names().join(", ")}.`]);
      }
      return { backend: repo.backend, id, display: input.trim(), repository };
    }
    if (repository && !(repo instanceof RepositorySet)) {
      throw new SdlcError(`No pull request "${input}"`, ["This repository is its product's only one (no `repositories` or `extends` in .kworum/config.yml): give the pull request's number."]);
    }
    return { backend: repo.backend, id, display: `#${id}` };
  }

  /** A pull request, with pr-validate's checks run against its own files (read from its branch, in its repository). */
  async pullRequestView(input: string | PullRequestRef): Promise<PullRequestView> {
    const repo = this.requireRepo();
    const pullRequest = await repo.pullRequest(this.pullRequestRef(input));
    const own = repo instanceof RepositorySet ? repo.repositoryOf(pullRequest.ref) : repo;
    const validation = await this.validatePullRequest(pullRequest.ref, { readFile: (path) => own.readFile(path, pullRequest.branch) });
    return { pullRequest, validation };
  }

  /**
   * Open pull requests that deliver work in review and wait for the current user: written by
   * someone else, and not yet approved by them.
   */
  async reviewQueue(): Promise<ReviewQueueEntry[]> {
    const repo = this.requireRepo();
    const me = (await this.actor()).person?.login;
    const out: ReviewQueueEntry[] = [];
    const seen = new Set<string>();
    for (const item of await this.tracker.query({ states: ["review"] })) {
      for (const pr of await repo.pullRequestsFor(item.ref)) {
        const key = `${pr.ref.repository ?? ""}#${pr.ref.id}`;
        if (pr.state !== "open" || seen.has(key)) continue;
        if (sameLogin(pr.author?.login, me) || pr.approvals.some((a) => sameLogin(a.login, me))) continue;
        seen.add(key);
        out.push({ item, pullRequest: pr });
      }
    }
    return out;
  }

  /**
   * Leave a review as the current user. Someone other than the author reviews, so the approval
   * pr-validate requires is independent; and only work that passes pr-validate's other checks
   * (accepted, with its validation report) can be approved.
   */
  async reviewPullRequest(input: string | PullRequestRef, review: { verdict: ReviewVerdict; body: string }): Promise<ReviewResult> {
    const repo = this.requireRepo();
    const { pullRequest: pr, validation } = await this.pullRequestView(input);
    const actor = await this.actor();
    const who = actor.person?.login ?? "you";
    const reasons: string[] = [];
    if (!(REVIEW_VERDICTS as readonly string[]).includes(review.verdict)) reasons.push(`The verdict is one of: ${REVIEW_VERDICTS.join(", ")}.`);
    if (pr.state !== "open") reasons.push(`${pr.ref.display} is ${pr.state}: only an open pull request can be reviewed.`);
    if (!actor.roles.length) reasons.push(`Reviewing needs an SDLC role; ${who} has none.`);
    if (sameLogin(pr.author?.login, actor.person?.login)) {
      reasons.push(`${pr.ref.display} is ${who}'s own pull request: someone other than its author reviews it, so the approval is independent.`);
    }
    if (!review.body.trim()) reasons.push("A review needs a summary: what was checked, and what was found.");
    if (review.verdict === "approve" && pr.state === "open") {
      const failing = validation.checks.filter((c) => !c.passed && c.name !== "independent approval");
      if (failing.length) {
        reasons.push(
          `It does not pass pr-validate yet (${failing.map((c) => `${c.name}: ${c.detail}`).join(" ")}). Request changes instead, saying what is missing.`,
        );
      }
    }
    if (reasons.length) throw new SdlcError(`Review refused for ${pr.ref.display}`, reasons);
    await repo.submitReview(pr.ref, { verdict: review.verdict, body: review.body.trim() });
    return { pullRequest: pr.ref, verdict: review.verdict, workItems: pr.workItems };
  }

  /** pr-validate, for a design's pull request: the item's design document is in it, complete. */
  private async designCheck(item: WorkItem, readFile: (path: string) => Promise<string | null>): Promise<PullRequestCheck> {
    const name = `${item.ref.display} design`;
    const path = documentPath(item.references, "design") ?? `docs/sdlc/work/${item.ref.id}/design.md`;
    const text = await readFile(path);
    if (text === null) return { name, passed: false, detail: `\`${path}\` is not in this pull request: \`/kw:design\` writes it.` };
    const lint = lintDocument(text, "design", this.documents);
    return lint.ok ? { name, passed: true, detail: `\`${path}\` has every section.` } : { name, passed: false, detail: `\`${path}\`: ${lint.errors.join("; ")}` };
  }

  private async reportCheck(item: WorkItem, readFile: (path: string) => Promise<string | null>): Promise<PullRequestCheck> {
    const name = `${item.ref.display} validation report`;
    const path = documentPath(item.references, "validation-report") ?? `docs/sdlc/work/${item.ref.id}/validation-report.md`;
    const text = await readFile(path);
    if (text === null) return { name, passed: false, detail: `\`${path}\` is not in this pull request: \`/kw:dev-complete\` writes it.` };
    const lint = lintDocument(text, "validation-report", this.documents);
    if (!lint.ok) return { name, passed: false, detail: `\`${path}\`: ${lint.errors.join("; ")}` };
    if (item.type === "task") return { name, passed: true, detail: `\`${path}\` has every section.` };
    const steps = manualTestSteps(text);
    if (!steps.length) {
      return { name, passed: false, detail: `\`${path}\` has no numbered steps under "## Manual Test Script": the tester runs them.` };
    }
    return { name, passed: true, detail: `\`${path}\` has every section, and a manual test script of ${steps.length} step(s).` };
  }

  // ------------------------------------------------------------------ dashboard

  /**
   * Flow and quality measures for the last `days` days (default 30): work in progress, what
   * needs attention, time in each stage, cycle time, test pass rate and escape rate. Reads every
   * open item and every item changed in the period, with its history and test runs.
   */
  async dashboard(opts: { days?: number; now?: () => number } = {}): Promise<Dashboard> {
    const now = (opts.now ?? this.now)();
    const days = opts.days ?? 30;
    const since = now - days * 86_400_000;
    const forecastSince = now - DEFAULT_FORECAST_WEEKS * 7 * 86_400_000;
    const items = await this.sdlcItems();
    const entries: DashboardInput[] = [];
    const forecastInputs: ForecastInput[] = [];
    for (const item of items) {
      const changed = !this.gates.isTerminal(item.state) || !item.updatedAt ? now : Date.parse(item.updatedAt);
      if (changed >= since) {
        const [history, comments] = await Promise.all([this.tracker.history(item.ref), this.tracker.comments(item.ref)]);
        entries.push({ item, history, testRuns: parseTestRuns(comments), commitments: parseCommitments(comments) });
        forecastInputs.push({ item, history });
      } else if (changed >= forecastSince) {
        // Done before the period, but within the weeks the forecast samples.
        forecastInputs.push({ item, history: await this.tracker.history(item.ref) });
      }
    }
    const terminal = (s: State) => this.gates.isTerminal(s);
    const forecasts = computeForecasts(forecastInputs, { now, weeks: DEFAULT_FORECAST_WEEKS, terminal });
    return computeDashboard(entries, { now, days, terminal, wip: this.repoConfig?.policy.wip, forecasts });
  }

  /**
   * Forecasts (ADR-017): when each open initiative (or the one given) will be done, from how many
   * items the team finished each week over the last `weeks` weeks (default 12), by Monte Carlo
   * simulation. Reads every open item and every item changed in those weeks, with its history.
   */
  async forecast(opts: { ref?: string | WorkItemRef; weeks?: number; now?: () => number } = {}): Promise<Forecasts> {
    const now = (opts.now ?? this.now)();
    const weeks = opts.weeks ?? DEFAULT_FORECAST_WEEKS;
    const since = now - weeks * 7 * 86_400_000;
    const inputs: ForecastInput[] = [];
    for (const item of await this.sdlcItems()) {
      if (this.gates.isTerminal(item.state) && item.updatedAt && Date.parse(item.updatedAt) < since) continue;
      inputs.push({ item, history: await this.tracker.history(item.ref) });
    }
    const forecasts = computeForecasts(inputs, { now, weeks, terminal: (s) => this.gates.isTerminal(s) });
    if (opts.ref === undefined) return forecasts;
    const ref = this.ref(opts.ref);
    const initiative = await this.tracker.get(ref);
    if (initiative.type !== "initiative") {
      throw new SdlcError(`${ref.display} is a ${initiative.type}`, ['Forecasts are for initiatives: `kw_query_work_items` with `types: ["initiative"]` lists them.']);
    }
    if (this.gates.isTerminal(initiative.state)) throw new SdlcError(`${ref.display} is ${initiative.state}`, ["Forecasts are for open initiatives."]);
    return { ...forecasts, initiatives: forecasts.initiatives.filter((i) => i.ref === ref.display) };
  }

  /** Every SDLC item: those the backend records a state for (an issue nobody triaged is not one). */
  private async sdlcItems(): Promise<WorkItem[]> {
    return (await this.tracker.query({})).filter((i) => i.recordedStates?.length !== 0);
  }

  // ------------------------------------------------------------------ nudges

  /**
   * Stale-item nudges (ADR-010): a reminder on each open item that waited too long in its state,
   * stayed blocked or needing clarification, or passed its committed date, as `policy.nudges`
   * says. It is for the item's owner, or, with none, the people in the roles of its queues. An
   * item is nudged again only after `every` days, or once something about it changed.
   */
  async nudge(opts: { dryRun?: boolean; now?: () => number } = {}): Promise<NudgeResults> {
    const policy = this.repoConfig?.policy.nudges;
    if (!policy) return { enabled: false, results: [] };
    const now = (opts.now ?? this.now)();
    const open = (await this.tracker.query({ states: [...STATES] })).filter((i) => !this.gates.isTerminal(i.state) && i.type !== "initiative");
    const entries: NudgeInput[] = [];
    for (const item of open) {
      const [history, comments] = await Promise.all([this.tracker.history(item.ref), this.tracker.comments(item.ref)]);
      entries.push({ item, history, comments, commitments: parseCommitments(comments) });
    }
    const results: NudgeResult[] = [];
    const wip = wipBreaches(entries, this.repoConfig?.policy.wip);
    for (const n of findNudges(entries, policy, { now, terminal: (s) => this.gates.isTerminal(s), wip })) {
      // The transitions that move it on: its queues, or else those that need no comment (not a
      // rejection or a cancellation).
      const manual = this.gates.candidates(n.item).filter((r) => !r.system);
      const withQueue = manual.filter((r) => r.queue);
      const queues = withQueue.length ? withQueue : manual.filter((r) => !r.requires.includes("comment-required"));
      let who = n.item.owner ? [n.item.owner.login] : [];
      if (!who.length) {
        const members = new Map<string, string>();
        for (const role of new Set(queues.flatMap((r) => r.roles ?? []))) {
          for (const p of await this.roles.membersOf(role as Role)) members.set(p.login.toLowerCase(), p.login);
        }
        who = [...members.values()];
      }
      const base = { ref: n.item.ref, title: n.item.title, state: n.item.state, reasons: n.reasons, who };
      if (n.recent) {
        results.push({ ...base, status: "already-nudged" });
        continue;
      }
      // Only the transitions its flags let through, and what blocks it when it is blocked.
      const next = queues.filter((r) => flagsAllow(n.item.flags, r.requires)).map((r) => r.name);
      if (!opts.dryRun) await this.tracker.comment(n.item.ref, renderNudge(n, { who, next, blockedBy: await this.blockers(n.item) }));
      results.push({ ...base, status: opts.dryRun ? "would-nudge" : "nudged" });
    }
    return { enabled: true, results };
  }

  // ------------------------------------------------------------------ digest

  /**
   * The daily digest (ADR-015), as `policy.digest` says: for each person in an SDLC role, the
   * items waiting in the queues their roles work (nobody's, or theirs), and the open items they
   * own that passed a nudge limit (`policy.nudges`, or its defaults when reminders are off).
   * People with nothing waiting or stale are left out. Writes nothing: the caller posts it.
   */
  async digest(opts: { now?: () => number } = {}): Promise<DigestResult> {
    const policy = this.repoConfig?.policy.digest;
    if (!policy) return { enabled: false, digest: null };
    const now = (opts.now ?? this.now)();
    const open = (await this.tracker.query({ states: [...STATES] })).filter((i) => !this.gates.isTerminal(i.state)).sort(byUrgency);
    const item = (i: WorkItem): DigestItem => ({ ref: i.ref.display, title: i.title, state: i.state, ...(i.url ? { url: i.url } : {}) });

    // Each queue's items, as `queue` finds them: those that still have its step to take.
    const queues = this.gates.config.transitions
      .filter((r) => r.queue && !r.system)
      .map((rule) => {
        const done = (i: WorkItem) => rule.to === i.state && rule.addFlags.length > 0 && rule.addFlags.every((f) => i.flags.includes(f));
        const items = open.filter((i) => rule.from.includes(i.state) && (!rule.types || rule.types.includes(i.type)) && !done(i));
        return { rule, items };
      });

    // Stale work: the nudge reasons of each owned item (initiatives are never stale). With
    // work-in-progress limits, every open item counts towards them, owned or not.
    const wipPolicy = this.repoConfig?.policy.wip;
    const counted = open.filter((i) => i.type !== "initiative" && (wipPolicy || i.owner));
    const entries: NudgeInput[] = [];
    for (const i of counted) {
      const [history, comments] = await Promise.all([this.tracker.history(i.ref), this.tracker.comments(i.ref)]);
      entries.push({ item: i, history, comments, commitments: parseCommitments(comments) });
    }
    const nudgePolicy = this.repoConfig?.policy.nudges ?? NudgePolicySchema.parse({});
    const stale = findNudges(entries, nudgePolicy, { now, terminal: (s) => this.gates.isTerminal(s), wip: wipBreaches(entries, wipPolicy) });

    // Everyone in a role, in the order of the roles.
    const people = new Map<string, { login: string; roles: Role[] }>();
    for (const role of ROLES) {
      for (const p of await this.roles.membersOf(role)) {
        const key = p.login.toLowerCase();
        const entry = people.get(key) ?? { login: p.login, roles: [] };
        entry.roles.push(role);
        people.set(key, entry);
      }
    }

    const out: PersonDigest[] = [];
    for (const p of people.values()) {
      const mine = (i: WorkItem) => !!i.owner && sameLogin(i.owner.login, p.login);
      const theirQueues = queues
        .filter((q) => q.rule.roles.some((r) => p.roles.includes(r)))
        .map((q) => ({ transition: q.rule.name, label: q.rule.queue!, items: q.items.filter((i) => !i.owner || mine(i)).map(item) }))
        .filter((q) => q.items.length);
      const theirStale = stale.filter((n) => mine(n.item)).map((n) => ({ ...item(n.item), reasons: n.reasons }));
      if (!theirQueues.length && !theirStale.length) continue;
      out.push({ login: p.login, roles: p.roles, queues: theirQueues, stale: theirStale, owned: open.filter(mine).length });
    }
    return { enabled: true, policy, digest: { date: new Date(now).toISOString().slice(0, 10), people: out } };
  }

  /** The open items holding a flag on this one (`blocksParent`: its defects, by default). */
  private async blockers(item: WorkItem): Promise<{ refs: string[]; until: State }[]> {
    const out: { refs: string[]; until: State }[] = [];
    for (const [type, rule] of Object.entries(this.gates.config.creation)) {
      const blocks = rule?.blocksParent;
      if (!blocks || !item.flags.includes(blocks.flag)) continue;
      const children = await this.tracker.query({ parent: item.ref, types: [type as WorkItemType] });
      const open = children.filter((c) => !reached(c.state, blocks.until, (s) => this.gates.isTerminal(s)));
      if (open.length) out.push({ refs: open.map((c) => c.ref.display), until: blocks.until });
    }
    return out;
  }

  // ------------------------------------------------------------------ gate check

  /**
   * Gate check (ADR-007): compare the state the backend records for the item with the state its
   * audit trail gives, and report or restore a state changed without the SDLC tools, as
   * `policy.gateCheck` (or `opts.mode`) says. The tools write the audit comment just after the
   * state, so a difference younger than `graceMs` is waited out (with `wait`) or left `pending`.
   */
  async gateCheck(input: string | WorkItemRef, opts: GateCheckOptions = {}): Promise<GateCheckResult> {
    const ref = this.ref(input);
    const mode = opts.mode ?? this.repoConfig?.policy.gateCheck ?? "report";
    const item = await this.tracker.get(ref);
    const recorded = recordedStates(item);
    const history = await this.historyOf(ref);
    const changes = history.filter((e): e is Extract<SdlcEvent, { kind: "state-changed" }> => e.kind === "state-changed");
    const base = { ref, mode, recorded };
    // Never given a state: not an SDLC work item (an issue from before the SDLC, say).
    if (!changes.length && !recorded.length) return { ...base, status: "untracked", expected: null };

    const comments = await this.tracker.comments(ref);
    const exp = expectedState(item, parseAudits(comments), this.gates.config);
    const flags = flagFindings(item, expectedFlags(item, comments, this.gates.config), this.gates.config);
    const stateOk = recorded.length === 1 && recorded[0] === exp.state;
    const flagsOk = !flags.missing.length && !flags.unexpected.length;
    if (stateOk && flagsOk) return { ...base, status: "ok", expected: exp.state };
    const differs = { ...base, expected: exp.state, ...(flagsOk ? {} : { flags }) };
    if (mode === "off") return { ...differs, status: "off" };

    const now = opts.now ?? Date.now;
    const graceMs = opts.graceMs ?? 0;
    const times = [history.at(-1)?.at, item.updatedAt, comments.at(-1)?.at].filter((t): t is string => !!t).map((t) => Date.parse(t));
    const age = times.length ? now() - Math.max(...times) : Infinity;
    if (age < graceMs) {
      if (!opts.wait) return { ...differs, status: "pending" };
      await opts.wait(graceMs - age);
      return this.gateCheck(ref, { ...opts, graceMs: 0, wait: undefined });
    }

    const lastChange = (match: (e: SdlcEvent) => boolean) => [...history].reverse().find(match)?.actor ?? null;
    const changedBy = !stateOk
      ? recorded.length
        ? lastChange((e) => e.kind === "state-changed" && recorded.includes(e.to))
        : null
      : lastChange((e) => e.kind === "flag-changed" && [...flags.missing, ...flags.unexpected].includes(e.flag));
    const message = this.gateCheckMessage(item, { recorded, stateOk, flags }, exp, changedBy, mode);
    const found = { ...differs, changedBy: changedBy?.login ?? null, message };
    if (mode === "report") {
      const marker = reportMarker(recorded, exp.state, flags);
      const since = [...history].reverse().find((e) => e.kind === "state-changed" || e.kind === "flag-changed")?.at ?? "";
      if (comments.some((c) => c.at >= since && c.body.includes(marker))) return { ...found, status: "already-reported" };
      await this.tracker.comment(ref, `**SDLC** gate check: ${message}\n\n${marker}`);
      return { ...found, status: "reported" };
    }
    if (!stateOk) await this.tracker.setState(ref, exp.state);
    if (!flagsOk) await this.tracker.setFlags(ref, flags.missing, flags.unexpected);
    const move = stateOk ? `\`${exp.state}\`` : `\`${recorded.join("+") || "none"}\` → \`${exp.state}\``;
    await this.tracker.comment(ref, `**SDLC** \`${GATE_CHECK}\`: ${move} by automation\n\n${message}`);
    return { ...found, status: "reverted" };
  }

  /** Gate check every work item that has a state (a sweep for missed events). Nothing waits. */
  async gateCheckAll(opts: Omit<GateCheckOptions, "wait"> = {}): Promise<GateCheckResult[]> {
    const seen = new Set<string>();
    const out: GateCheckResult[] = [];
    for (const item of await this.tracker.query({ states: [...STATES] })) {
      if (seen.has(item.ref.id)) continue;
      seen.add(item.ref.id);
      out.push(await this.gateCheck(item.ref, opts));
    }
    return out;
  }

  private gateCheckMessage(
    item: WorkItem,
    found: { recorded: State[]; stateOk: boolean; flags: FlagFindings },
    exp: Expectation,
    changedBy: Person | null,
    mode: GateCheckMode,
  ): string {
    const { recorded, stateOk, flags } = found;
    const list = (states: readonly string[]) => states.map((s) => `\`${s}\``).join(", ");
    const changes: string[] = [];
    if (!stateOk) {
      changes.push(
        recorded.length === 0
          ? "its state was removed"
          : recorded.length > 1
            ? `it is recorded in several states at once (${list(recorded)})`
            : `it was moved to \`${recorded[0]}\``,
      );
    }
    if (flags.missing.length) changes.push(`${list(flags.missing)} was taken off`);
    if (flags.unexpected.length) changes.push(`${list(flags.unexpected)} was put on`);
    const what = changes.join(", and ");
    const by = changedBy ? ` by @${changedBy.login}` : "";
    const basis = exp.basis
      ? `The last recorded transition is \`${exp.basis.transition}\`${exp.basis.by ? ` by @${exp.basis.by.login}` : ""} on ${exp.basis.at.slice(0, 10)}, into \`${exp.state}\`.`
      : `No transition is recorded since it was created in \`${exp.state}\`.`;
    const fixes = [
      ...(stateOk ? [] : [`its state back to \`${exp.state}\``]),
      ...(flags.missing.length ? [`${list(flags.missing)} back on`] : []),
      ...(flags.unexpected.length ? [`${list(flags.unexpected)} off`] : []),
    ].join(", ");
    const outcome =
      mode === "revert"
        ? `Restored: ${fixes}.`
        : `This repository reports such changes rather than undoing them (\`policy.gateCheck: report\`): put ${fixes}, then move it with a transition.`;
    const open = this.gates
      .candidates({ state: exp.state, type: item.type })
      .filter((r) => !r.system)
      .map((r) => r.name);
    const how = open.length
      ? `To move it on, use the SDLC skills, or \`kw transition ${item.ref.display} <transition>\` (from \`${exp.state}\`: ${list(open)}).`
      : "";
    return [`${item.ref.display}: ${what}${by} without the SDLC tools, so its gates did not run. ${basis}`, outcome, how].filter(Boolean).join("\n\n");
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

  /**
   * Change a feature into a bug, or a bug into a feature: both start in intake, so the item keeps
   * its place. Before work starts, by someone who may create the new type.
   */
  async retype(input: string | WorkItemRef, type: WorkItemType, opts: ActOptions = {}): Promise<void> {
    const ref = this.ref(input);
    const item = await this.tracker.get(ref);
    const actor = await this.actor(opts);
    const reasons: string[] = [];
    const swappable: WorkItemType[] = ["feature", "bug"];
    if (!swappable.includes(type) || !swappable.includes(item.type)) {
      reasons.push(`Only a feature and a bug can be swapped (${ref.display} is a ${item.type}). For other types, create a new item and cancel this one.`);
    } else if (item.type === type) {
      reasons.push(`${ref.display} is already a ${type}.`);
    }
    if (!["intake", "ready"].includes(item.state)) reasons.push(`${ref.display} is in \`${item.state}\`: its type is fixed once work has started.`);
    const may = this.gates.config.creation[type]?.roles ?? [];
    if (!actor.system && !actor.roles.some((r) => may.includes(r))) {
      reasons.push(`Making it a ${type} needs role ${may.join(" or ")}; ${actor.person?.login ?? "you"} ${actor.roles.length ? `has ${actor.roles.join(", ")}` : "has no SDLC role"}.`);
    }
    if (reasons.length) throw new SdlcError(`${ref.display} not changed to a ${type}`, reasons);
    await this.tracker.update(ref, { type });
    const by = actor.person ? `@${actor.person.login}` : "automation";
    await this.tracker.comment(ref, `**SDLC** type → ${type} (was ${item.type}) by ${by}${opts.comment?.trim() ? `\n\n> ${quote(opts.comment)}` : ""}`);
  }

  /**
   * Triage an issue filed outside the SDLC tools (plan Phase 7, item 2): record it in intake,
   * turn its form answers into the summary and acceptance criteria, ask its author for what the
   * product owner will need (and flag it `needs-clarification`), and name likely duplicates.
   * Items the tools created, initiatives, closed issues and items triaged before are skipped.
   */
  async triage(input: string | WorkItemRef, opts: { dryRun?: boolean } = {}): Promise<TriageResult> {
    const ref = this.ref(input);
    const item = await this.tracker.get(ref);
    const skip = (reason: string): TriageResult => ({ ref, status: "skipped", reason, type: item.type, problems: [], duplicates: [] });
    if (item.recordedStates?.length !== 0) return skip("an SDLC work item already");
    if (item.writtenByTools) return skip("written by the SDLC tools: its state labels are on their way, or the gate check restores them");
    if (item.type === "initiative") return skip("an initiative: planned with /kw:plan-initiative");
    if (item.closed) return skip("closed");
    const comments = await this.tracker.comments(ref);
    if (comments.some((c) => c.body.includes(TRIAGE_MARKER))) return skip("triaged already");

    const fields = triageFields(item);
    // The form used says the type: an issue form's label can arrive after the issue.
    const type = fields.type;
    const problems = triageProblems(type, fields.acceptanceCriteria, reviewCriteria(fields.acceptanceCriteria));
    const open = (await this.tracker.query({ states: STATES.filter((s) => !this.gates.isTerminal(s)) })).filter((o) => o.ref.id !== ref.id && !o.closed);
    const duplicates = similarItems(item.title, open);
    const result: TriageResult = { ref, status: opts.dryRun ? "would-triage" : "triaged", type, problems, duplicates: duplicates.map((d) => d.ref.display) };
    if (opts.dryRun) return result;

    if (fields.fromForm) {
      const retyped = type !== item.type ? { type } : {};
      await this.tracker.update(ref, { summary: fields.summary, acceptanceCriteria: fields.acceptanceCriteria, notes: fields.notes, ...retyped });
    }
    await this.tracker.setState(ref, "intake");
    if (problems.length && !item.flags.includes("needs-clarification")) await this.tracker.setFlags(ref, ["needs-clarification"], []);
    const created = (await this.tracker.history(ref)).find((e) => e.kind === "created")?.actor;
    const author = created && !created.bot ? created.login : null;
    await this.tracker.comment(ref, renderTriage({ author, type, problems, duplicates }));
    return result;
  }

  /**
   * Triage the issues filed outside the tools in the last `days` days (default 7), or with `all`,
   * every open one: the daily sweep's catch-up for an event it missed, or bringing in the issues
   * a repository had before it adopted the SDLC.
   */
  async triageRecent(opts: { days?: number; all?: boolean; dryRun?: boolean } = {}): Promise<TriageResult[]> {
    const since = this.now() - (opts.days ?? 7) * 86_400_000;
    const incoming = (await this.tracker.query({})).filter(
      (i) => i.recordedStates?.length === 0 && !i.closed && !i.writtenByTools && i.type !== "initiative" && (opts.all || (i.createdAt ? Date.parse(i.createdAt) >= since : false)),
    );
    const out: TriageResult[] = [];
    for (const i of incoming) out.push(await this.triage(i.ref, { dryRun: opts.dryRun }));
    return out;
  }

  /**
   * Flag an item blocked by hand, saying what blocks it. Recorded, so the gate check expects the
   * flag; a defect blocks its parent on its own (`blocksParent`).
   */
  async block(input: string | WorkItemRef, why: string, opts: ActOptions = {}): Promise<void> {
    const ref = this.ref(input);
    const item = await this.tracker.get(ref);
    const actor = await this.actor(opts);
    const reasons: string[] = [];
    if (!actor.system && !actor.roles.length) reasons.push(`Blocking ${ref.display} needs an SDLC role; ${actor.person?.login ?? "you"} holds none. Ask someone who does, or add the login under roles in .kworum/config.yml.`);
    if (this.gates.isTerminal(item.state)) reasons.push(`${ref.display} is \`${item.state}\`: there is nothing left to block.`);
    else if (item.flags.includes("blocked")) reasons.push(`${ref.display} is already blocked.`);
    if (!why.trim()) reasons.push("Say what blocks it, for whoever picks it up: `/kw block waiting for the payments API`, or `kw block <ref> --comment <why>`.");
    if (reasons.length) throw new SdlcError(`${ref.display} not blocked`, reasons);
    await this.tracker.setFlags(ref, ["blocked"], []);
    await this.tracker.comment(ref, `**SDLC** \`blocked\` by ${actor.person ? `@${actor.person.login}` : "automation"}\n\n> ${quote(why)}`);
  }

  /** Clear a `blocked` flag set by hand. One an open item holds (a defect) clears when it is done. */
  async unblock(input: string | WorkItemRef, opts: ActOptions = {}): Promise<void> {
    const ref = this.ref(input);
    const item = await this.tracker.get(ref);
    const actor = await this.actor(opts);
    const reasons: string[] = [];
    if (!actor.system && !actor.roles.length) reasons.push(`Unblocking ${ref.display} needs an SDLC role; ${actor.person?.login ?? "you"} holds none. Ask someone who does, or add the login under roles in .kworum/config.yml.`);
    if (!item.flags.includes("blocked")) reasons.push(`${ref.display} is not blocked.`);
    for (const b of await this.blockers(item)) {
      reasons.push(`${b.refs.join(", ")} still ${b.refs.length === 1 ? "blocks" : "block"} ${ref.display}: it is unblocked once ${b.refs.length === 1 ? "it reaches" : "they reach"} \`${b.until}\`.`);
    }
    if (reasons.length) throw new SdlcError(`${ref.display} not unblocked`, reasons);
    await this.tracker.setFlags(ref, [], ["blocked"]);
    const by = actor.person ? `@${actor.person.login}` : "automation";
    await this.tracker.comment(ref, `**SDLC** \`blocked\` cleared: by ${by}${opts.comment?.trim() ? `\n\n> ${quote(opts.comment)}` : ""}`);
  }

  /**
   * Run a comment command (ADR-011) as the current person: the one the service acts for. A change
   * leaves its audit comment; a refusal, an unknown command and help are answered here.
   */
  async command(input: string | WorkItemRef, body: string): Promise<CommandResult> {
    const cmd = parseCommand(body);
    if (!cmd) return { status: "ignored" };
    const ref = this.ref(input);
    const { login } = await this.currentUser();
    const rules = this.gates.config.transitions;
    try {
      const [word, after] = firstWord(cmd.rest);
      switch (cmd.verb) {
        case "help": {
          const view = await this.view(ref, { withComment: true });
          await this.tracker.comment(ref, renderHelp(login, view.item, view.transitions, rules));
          return { status: "help", verb: cmd.verb };
        }
        case "assign":
          if (!word) throw new SdlcError("No one named", ["Say who: `/kw assign @login`, or `/kw assign none` to put it back in its queue."]);
          await this.assign(ref, word.toLowerCase() === "none" ? null : word, { comment: after || undefined });
          break;
        case "commit":
          if (!DATE_ARG.test(word)) throw new SdlcError("No date", ["Give the date it will be done by: `/kw commit 2026-12-31`, and why when you move one."]);
          await this.commit(ref, word, { comment: after || undefined });
          break;
        case "block":
          await this.block(ref, cmd.rest);
          break;
        case "unblock":
          await this.unblock(ref, { comment: cmd.rest || undefined });
          break;
        case "type":
          if (word !== "bug" && word !== "feature") throw new SdlcError("No type", ["Say which: `/kw type bug` or `/kw type feature`."]);
          await this.retype(ref, word, { comment: after || undefined });
          break;
        default: {
          const rule = rules.find((r) => r.name === cmd.verb);
          if (!rule) {
            await this.tracker.comment(ref, renderUnknown(cmd, login, rules.filter((r) => !r.system).map((r) => r.name)));
            return { status: "unknown", verb: cmd.verb };
          }
          const date = DATE_ARG.test(word) ? word : undefined;
          const comment = (date ? after : cmd.rest) || undefined;
          await this.transition(ref, rule.name, { comment, committedDate: date });
        }
      }
      return { status: "done", verb: cmd.verb };
    } catch (e) {
      const reasons = e instanceof SdlcError && e.reasons.length ? e.reasons : [(e as Error).message];
      await this.tracker.comment(ref, renderRefusal(cmd, login, reasons));
      return { status: "refused", verb: cmd.verb, reasons };
    }
  }

  async comment(input: string | WorkItemRef, markdown: string): Promise<void> {
    await this.tracker.comment(this.ref(input), markdown);
  }

  /**
   * Link two items; the backend records the inverse. A regression (`regression-of`, or its
   * inverse `regressed-by` given the other way round) links a bug to a released item only.
   */
  async link(from: string | WorkItemRef, kind: LinkKind, to: string | WorkItemRef): Promise<void> {
    let [a, k, b] = [this.ref(from), kind, this.ref(to)];
    if (k === "regressed-by") [a, k, b] = [b, "regression-of", a];
    if (k === "regression-of") {
      const bug = await this.tracker.get(a);
      const problems = regressionProblems({ type: bug.type, display: bug.ref.display }, await this.tracker.get(b));
      if (problems.length) throw new SdlcError(`${a.display} not linked to ${b.display}`, problems);
    }
    await this.tracker.link(a, k, b);
  }

  // ------------------------------------------------------------------ internals

  private async evalContext(item: WorkItem) {
    return {
      history: await this.historyOf(item.ref),
      getItem: (r: WorkItemRef) => this.tracker.get(r),
      pullRequestsFor: this.repo ? (r: WorkItemRef) => this.repo!.pullRequestsFor(r) : undefined,
      readFile: this.repo ? (path: string) => this.repo!.readFile(path) : undefined,
      childrenOf: (r: WorkItemRef) => this.tracker.query({ parent: r }),
      comments: (r: WorkItemRef) => this.tracker.comments(r),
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
        history = await this.historyOf(parent.ref);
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

/** Why an item cannot be recorded as a regression of `of` (none when it can). */
function regressionProblems(bug: { type: WorkItemType; display?: string }, of: WorkItem): string[] {
  const out: string[] = [];
  if (bug.type !== "bug") {
    out.push(`A regression is reported as a bug; ${bug.display ?? "this"} is a ${bug.type}. A problem found in work before its release is a defect under that item instead.`);
  }
  if (of.type === "initiative") out.push(`${of.ref.display} is an initiative: link the released feature or bug whose behaviour broke.`);
  else if (of.state !== "released") {
    out.push(`${of.ref.display} is in \`${of.state}\`, not released: only released work can regress. A problem found in it now is a defect under it (type defect, parent ${of.ref.display}).`);
  }
  return out;
}

/** pr-validate: the item a pull request closes has been accepted, and is not yet merged. */
function acceptedCheck(item: WorkItem): PullRequestCheck {
  const name = `${item.ref.display} accepted`;
  const at = `${item.ref.display} is in \`${item.state}\``;
  if (item.type === "initiative") {
    return {
      name,
      passed: false,
      detail: `${item.ref.display} is an initiative: a pull request closes the work items under it. A stage document's pull request names it instead (\`Initiative: ${item.ref.display}\`).`,
    };
  }
  switch (item.state) {
    case "development":
    case "review":
      return { name, passed: true, detail: `${at}.` };
    case "intake":
    case "ready":
    case "design":
      return {
        name,
        passed: false,
        detail: `${at}: nobody has accepted it. An engineer accepts it first (\`/kw:review-queue\`, or \`kw transition ${item.ref.display} accept\`), so code is written only for accepted work.`,
      };
    case "cancelled":
      return { name, passed: false, detail: `${item.ref.display} is cancelled.` };
    default:
      return {
        name,
        passed: false,
        detail: `${at}: its work has already merged. A fix goes in a defect under it (\`/kw:create-work-item\`), on its own branch and pull request.`,
      };
  }
}
