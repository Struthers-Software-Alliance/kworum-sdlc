/**
 * Gate check (ADR-007): is each work item in the state its audit trail says it should be in?
 *
 * Every transition the core performs leaves an audit comment (`**SDLC** \`<transition>\`: ...`).
 * The last one that is a move the gate rules can make gives the state the item should be in; a
 * new item starts in its creation rule's `initial` state. A state set any other way (by hand in
 * the backend's own interface, or with its own tools) skipped the gates. The gate check reports
 * it, or restores the recorded state, as the repository's policy says.
 *
 * This catches changes made without the SDLC tools. It is not proof against someone who also
 * writes a matching audit comment by hand: that is deliberate, and stays visible on the item.
 */
import type { GatesConfig } from "./config.js";
import type { Flag, Person, State, WorkItem, WorkItemComment } from "./types.js";
import { FLAGS, STATES } from "./types.js";

/** The name the gate check's own audit comments carry. It only ever restores a recorded state. */
export const GATE_CHECK = "gate-check";

export const GATE_CHECK_MODES = ["off", "report", "revert"] as const;
export type GateCheckMode = (typeof GATE_CHECK_MODES)[number];

export interface AuditEntry {
  transition: string;
  from: State;
  to: State;
  /** Who wrote the audit comment (the person whose tools performed the transition). */
  by: Person | null;
  at: string;
}

const AUDIT = /^\*\*SDLC\*\* `([a-z0-9-]+)`: `([a-z-]+)`(?: → `([a-z-]+)`)? by /;
const isState = (s: string | undefined): s is State => !!s && (STATES as readonly string[]).includes(s);

/** The transitions recorded in an item's comments, oldest first. */
export function parseAudits(comments: readonly WorkItemComment[]): AuditEntry[] {
  const out: AuditEntry[] = [];
  for (const c of comments) {
    const m = AUDIT.exec(c.body.trimStart());
    if (!m) continue;
    const from = m[2];
    const to = m[3] ?? m[2];
    if (!isState(from) || !isState(to)) continue;
    out.push({ transition: m[1]!, from, to, by: c.author, at: c.at });
  }
  return out;
}

export interface Expectation {
  state: State;
  /** The audit entry that put it there; null when no transition is recorded since creation. */
  basis: AuditEntry | null;
}

/**
 * The state the audit trail says the item is in. The gate check's own entries are skipped (they
 * restore, never move), and so is an entry that is not a move its transition makes (a stale or
 * hand-written one). A transition the gate rules no longer define still counts: the rules may
 * have changed since it was performed.
 */
export function expectedState(item: Pick<WorkItem, "type">, audits: readonly AuditEntry[], gates: GatesConfig): Expectation {
  let exp: Expectation = { state: gates.creation[item.type]?.initial ?? "intake", basis: null };
  for (const a of audits) {
    if (!countsAsMove(a, item, gates)) continue;
    exp = { state: a.to, basis: a };
  }
  return exp;
}

function countsAsMove(a: AuditEntry, item: Pick<WorkItem, "type">, gates: GatesConfig): boolean {
  if (a.transition === GATE_CHECK) return false;
  const rule = gates.transitions.find((t) => t.name === a.transition);
  return !rule || (rule.to === a.to && rule.from.includes(a.from) && (!rule.types || rule.types.includes(item.type)));
}

const isFlag = (s: string | undefined): s is Flag => !!s && (FLAGS as readonly string[]).includes(s);
const FLAG_SET = /^\*\*SDLC\*\* `([a-z-]+)` by /;
const FLAG_CLEARED = /^\*\*SDLC\*\* `([a-z-]+)` cleared:/;

/**
 * The flags the audit trail says the item carries: those its transitions added and did not
 * remove, and those set or cleared for it by other items (a defect blocking its parent).
 */
export function expectedFlags(item: Pick<WorkItem, "type">, comments: readonly WorkItemComment[], gates: GatesConfig): Set<Flag> {
  const flags = new Set<Flag>();
  for (const c of comments) {
    const body = c.body.trimStart();
    const [audit] = parseAudits([c]);
    if (audit) {
      if (!countsAsMove(audit, item, gates)) continue;
      const rule = gates.transitions.find((t) => t.name === audit.transition);
      for (const f of rule?.removeFlags ?? []) flags.delete(f);
      for (const f of rule?.addFlags ?? []) flags.add(f);
      continue;
    }
    const set = FLAG_SET.exec(body)?.[1];
    if (isFlag(set)) flags.add(set);
    const cleared = FLAG_CLEARED.exec(body)?.[1];
    if (isFlag(cleared)) flags.delete(cleared);
  }
  return flags;
}

export interface FlagFindings {
  /** Flags that hold an item back (`blocked`, `needs-clarification`) removed without the tools. */
  missing: Flag[];
  /** Flags that let an item through (`uat-passed`) added without the tools. */
  unexpected: Flag[];
}

/**
 * Only changes that get round a gate count. A flag is restrictive when a gate requires its
 * absence (`not-blocked`, `no-needs-clarification`), and permissive when one requires it
 * (`flag:uat-passed`). Adding a restrictive flag by hand, or removing a permissive one, only
 * holds the item back, so it is left alone.
 */
export function flagFindings(item: Pick<WorkItem, "flags">, expected: ReadonlySet<Flag>, gates: GatesConfig): FlagFindings {
  const requires = [...gates.transitions.flatMap((t) => t.requires), ...Object.values(gates.creation).flatMap((c) => c.requires)];
  const restrictive = new Set<Flag>();
  if (requires.includes("not-blocked")) restrictive.add("blocked");
  if (requires.includes("no-needs-clarification")) restrictive.add("needs-clarification");
  const permissive = new Set(requires.map((r) => /^flag:(.+)$/.exec(r)?.[1]).filter(isFlag));
  return {
    missing: [...expected].filter((f) => restrictive.has(f) && !item.flags.includes(f)),
    unexpected: item.flags.filter((f) => permissive.has(f) && !expected.has(f)),
  };
}

/** The states the backend records for the item: normally one; none or several after a hand edit. */
export function recordedStates(item: Pick<WorkItem, "state" | "recordedStates">): State[] {
  return item.recordedStates ?? [item.state];
}

/** A marker on report comments, so the same finding is not reported twice. */
export function reportMarker(recorded: readonly State[], expected: State, flags: FlagFindings = { missing: [], unexpected: [] }): string {
  const f = [...flags.missing.map((x) => ` -${x}`), ...flags.unexpected.map((x) => ` +${x}`)].join("");
  return `<!-- kworum:gate-check ${recorded.join("+") || "none"}>${expected}${f} -->`;
}
