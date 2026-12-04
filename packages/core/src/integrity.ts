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
import type { Person, State, WorkItem, WorkItemComment } from "./types.js";
import { STATES } from "./types.js";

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
    if (a.transition === GATE_CHECK) continue;
    const rule = gates.transitions.find((t) => t.name === a.transition);
    if (rule && (rule.to !== a.to || !rule.from.includes(a.from) || (rule.types && !rule.types.includes(item.type)))) continue;
    exp = { state: a.to, basis: a };
  }
  return exp;
}

/** The states the backend records for the item: normally one; none or several after a hand edit. */
export function recordedStates(item: Pick<WorkItem, "state" | "recordedStates">): State[] {
  return item.recordedStates ?? [item.state];
}

/** A marker on report comments, so the same finding is not reported twice. */
export function reportMarker(recorded: readonly State[], expected: State): string {
  return `<!-- kworum:gate-check ${recorded.join("+") || "none"}>${expected} -->`;
}
