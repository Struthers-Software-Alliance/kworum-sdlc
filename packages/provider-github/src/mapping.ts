/** Pure mapping between GitHub issue data and the SDLC domain model (see ADR-002). */
import type { Flag, Person, Priority, SdlcEvent, Severity, State, WorkItem, WorkItemRef, WorkItemType } from "@kworum-sdlc/core";
import { BODY_MARKER, FLAGS, PRIORITIES, SEVERITIES, STATES, WORK_ITEM_TYPES, parseBody, type RefCodec } from "@kworum-sdlc/core";

export const STATE_PREFIX = "state:";
export const TYPE_PREFIX = "type:";
export const PRIORITY_PREFIX = "priority:";
export const SEVERITY_PREFIX = "severity:";

export const stateLabel = (s: State) => `${STATE_PREFIX}${s}`;
export const typeLabel = (t: WorkItemType) => `${TYPE_PREFIX}${t}`;
export const priorityLabel = (p: Priority) => `${PRIORITY_PREFIX}${p}`;
export const severityLabel = (s: Severity) => `${SEVERITY_PREFIX}${s}`;

export interface LabelMeta {
  state: State;
  type: WorkItemType;
  priority: Priority;
  severity?: Severity;
  flags: Flag[];
  /** Problems such as two state labels at once (the gate-check workflow reports these). */
  problems: string[];
  /** Every state label, when there is not exactly one (none, or several after a hand edit). */
  recordedStates?: State[];
}

const pick = <T extends string>(labels: string[], prefix: string, allowed: readonly T[]): T[] =>
  labels
    .filter((l) => l.startsWith(prefix))
    .map((l) => l.slice(prefix.length) as T)
    .filter((v) => allowed.includes(v));

export function labelsToMeta(labels: string[]): LabelMeta {
  const problems: string[] = [];
  const states = pick(labels, STATE_PREFIX, STATES);
  const types = pick(labels, TYPE_PREFIX, WORK_ITEM_TYPES);
  const priorities = pick(labels, PRIORITY_PREFIX, PRIORITIES);
  const severities = pick(labels, SEVERITY_PREFIX, SEVERITIES);
  if (states.length > 1) problems.push(`Several state labels: ${states.join(", ")}`);
  if (types.length > 1) problems.push(`Several type labels: ${types.join(", ")}`);
  if (priorities.length > 1) problems.push(`Several priority labels: ${priorities.join(", ")}`);
  if (severities.length > 1) problems.push(`Several severity labels: ${severities.join(", ")}`);
  return {
    state: states[0] ?? "intake",
    type: types[0] ?? "feature",
    priority: priorities[0] ?? "normal",
    ...(severities[0] ? { severity: severities[0] } : {}),
    flags: labels.filter((l): l is Flag => (FLAGS as readonly string[]).includes(l)),
    problems,
    ...(states.length === 1 ? {} : { recordedStates: states }),
  };
}

export interface LabelChange {
  state?: State;
  type?: WorkItemType;
  priority?: Priority;
  /** null removes it. */
  severity?: Severity | null;
  addFlags?: Flag[];
  removeFlags?: Flag[];
}

/** The full new label set: SDLC families replaced, unrelated labels preserved. */
export function applyLabelChange(current: string[], change: LabelChange): string[] {
  let out = [...current];
  const replace = (prefix: string, value: string | undefined) => {
    if (value === undefined) return;
    out = out.filter((l) => !l.startsWith(prefix));
    out.push(prefix + value);
  };
  replace(STATE_PREFIX, change.state);
  replace(TYPE_PREFIX, change.type);
  replace(PRIORITY_PREFIX, change.priority);
  if (change.severity === null) out = out.filter((l) => !l.startsWith(SEVERITY_PREFIX));
  else replace(SEVERITY_PREFIX, change.severity);
  for (const f of change.removeFlags ?? []) out = out.filter((l) => l !== f);
  for (const f of change.addFlags ?? []) if (!out.includes(f)) out.push(f);
  return out;
}

export interface LabelSpec {
  name: string;
  color: string;
  description: string;
}

const COLORS = { state: "0e8a16", type: "1d76db", priority: "d93f0b", severity: "b60205", flag: "fbca04" };
const STATE_TEXT: Record<State, string> = {
  intake: "Intake (requirements not ready)",
  ready: "Requirements ready, awaiting engineering acceptance",
  design: "In design",
  development: "Accepted, in development",
  review: "Pull request in review",
  testing: "Merged, in manual testing",
  uat: "User acceptance",
  released: "Released to production",
  cancelled: "Cancelled",
};
const FLAG_TEXT: Record<Flag, string> = {
  "needs-clarification": "Returned to the product owner",
  blocked: "Blocked",
  "uat-passed": "Passed user acceptance",
  expedited: "Expedited production fix: testing and UAT skipped, reviewed afterwards",
};

/** Every label the SDLC uses on GitHub. */
export function sdlcLabels(): LabelSpec[] {
  return [
    ...STATES.map((s) => ({ name: stateLabel(s), color: COLORS.state, description: `SDLC: ${STATE_TEXT[s]}` })),
    ...WORK_ITEM_TYPES.map((t) => ({ name: typeLabel(t), color: COLORS.type, description: `SDLC work item type: ${t}` })),
    ...PRIORITIES.map((p) => ({ name: priorityLabel(p), color: COLORS.priority, description: `SDLC priority: ${p}` })),
    ...SEVERITIES.map((v) => ({ name: severityLabel(v), color: COLORS.severity, description: `SDLC severity (bugs and defects): ${v}` })),
    ...FLAGS.map((f) => ({ name: f, color: COLORS.flag, description: `SDLC: ${FLAG_TEXT[f]}` })),
  ];
}

/** Minimal shape of a GitHub issue we read (REST v3). */
export interface GhIssue {
  number: number;
  title: string;
  body?: string | null;
  html_url?: string;
  labels: (string | { name?: string | null })[];
  assignees?: ({ login: string; name?: string | null } | null)[] | null;
  created_at?: string;
  updated_at?: string;
  pull_request?: unknown;
  state?: string;
}

export const labelNames = (labels: GhIssue["labels"]): string[] =>
  labels.map((l) => (typeof l === "string" ? l : (l.name ?? ""))).filter(Boolean);

export function issueToWorkItem(issue: GhIssue, ref: WorkItemRef, refs: RefCodec): WorkItem {
  const meta = labelsToMeta(labelNames(issue.labels));
  const body = parseBody(issue.body, refs);
  const assignee = issue.assignees?.find(Boolean) ?? null;
  return {
    ref,
    type: meta.type,
    title: issue.title,
    summary: body.summary,
    acceptanceCriteria: body.acceptanceCriteria,
    definitionOfDone: body.definitionOfDone,
    state: meta.state,
    flags: meta.flags,
    owner: assignee ? toPerson(assignee) : null,
    priority: meta.priority,
    ...(meta.severity ? { severity: meta.severity } : {}),
    links: body.links,
    references: body.references,
    notes: body.notes,
    url: issue.html_url,
    createdAt: issue.created_at,
    updatedAt: issue.updated_at,
    ...(meta.recordedStates ? { recordedStates: meta.recordedStates } : {}),
    ...(issue.state === "closed" ? { closed: true } : {}),
    ...(issue.body?.trimStart().startsWith(BODY_MARKER) ? { writtenByTools: true } : {}),
  };
}

/** A GitHub account. Apps and the workflow token act as accounts of type "Bot". */
export const toPerson = (u: { login: string; name?: string | null; type?: string | null }): Person => ({
  login: u.login,
  ...(u.name ? { name: u.name } : {}),
  ...(u.type === "Bot" ? { bot: true } : {}),
});

/** Minimal shape of an issue event (GET /repos/{o}/{r}/issues/{n}/events). */
export interface GhIssueEvent {
  id?: number;
  event: string;
  created_at: string;
  actor?: { login: string } | null;
  label?: { name: string } | null;
  assignee?: { login: string } | null;
}

/** Convert raw issue events (any order) into SDLC events, oldest first. */
export function eventsToHistory(ref: WorkItemRef, raw: GhIssueEvent[], created?: { at: string; by: Person | null }): SdlcEvent[] {
  // Timestamps have one-second resolution; event ids break ties in recording order.
  const events = [...raw].sort((a, b) => a.created_at.localeCompare(b.created_at) || (a.id ?? 0) - (b.id ?? 0));
  const out: SdlcEvent[] = [];
  if (created) out.push({ kind: "created", ref, actor: created.by, at: created.at });
  let state: State | null = null;
  for (const e of events) {
    const actor = e.actor ? toPerson(e.actor) : null;
    const name = e.label?.name ?? "";
    if (e.event === "labeled" && name.startsWith(STATE_PREFIX)) {
      const to = name.slice(STATE_PREFIX.length) as State;
      if (!(STATES as readonly string[]).includes(to) || to === state) continue;
      out.push({ kind: "state-changed", ref, from: state, to, actor, at: e.created_at });
      state = to;
    } else if ((e.event === "labeled" || e.event === "unlabeled") && (FLAGS as readonly string[]).includes(name)) {
      out.push({ kind: "flag-changed", ref, flag: name as Flag, added: e.event === "labeled", actor, at: e.created_at });
    } else if (e.event === "assigned" && e.assignee) {
      out.push({ kind: "owner-changed", ref, owner: toPerson(e.assignee), actor, at: e.created_at });
    } else if (e.event === "unassigned") {
      out.push({ kind: "owner-changed", ref, owner: null, actor, at: e.created_at });
    }
  }
  return out;
}

/** Issue numbers a PR body closes ("Closes #12", "fixes owner/repo#3" for the same repo). */
export function closingRefs(body: string | null | undefined, owner: string, repo: string, opts: { bare?: boolean } = {}): number[] {
  const out = new Set<number>();
  const re = /\b(?:close[sd]?|fix(?:e[sd])?|resolve[sd]?)\s*:?\s+(?:([\w.-]+)\/([\w.-]+))?#(\d+)/gi;
  for (const m of (body ?? "").matchAll(re)) {
    // A bare #12 is the pull request's own repository's issue: it counts only when that repository holds the items.
    const sameRepo = m[1] ? m[1].toLowerCase() === owner.toLowerCase() && m[2]!.toLowerCase() === repo.toLowerCase() : opts.bare !== false;
    if (sameRepo) out.add(Number(m[3]));
  }
  return [...out];
}
