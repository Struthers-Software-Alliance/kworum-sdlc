/**
 * Stale-item nudges (ADR-010): a reminder on a work item that has waited too long in a state,
 * stayed blocked or needing clarification, or passed the date committed to. Pure: what to nudge
 * and the comment to leave. SdlcService.nudge reads the items and writes the comments.
 */
import { z } from "zod";
import type { SdlcEvent, State, WorkItem } from "./types.js";
import { STATES } from "./types.js";
import { currentCommitment, endOf, type Commitment } from "./commitments.js";

const DAY = 86_400_000;

/** Days in a state before a nudge, by default. States not listed are never nudged for waiting. */
export const DEFAULT_NUDGE_AFTER: Partial<Record<State, number>> = {
  ready: 14,
  development: 10,
  review: 3,
  testing: 5,
  uat: 7,
};

export const NudgePolicySchema = z.object({
  /** Days an item may wait in a state before a nudge. Replaces the defaults when given. */
  after: z.partialRecord(z.enum(STATES), z.number().int().positive()).default(DEFAULT_NUDGE_AFTER),
  /** Days an item may stay blocked or need clarification before a nudge. */
  flagged: z.number().int().positive().default(7),
  /** Nudge an item past the date committed to. */
  overdue: z.boolean().default(true),
  /** Days before the same item is nudged again, if nothing about it changed. */
  every: z.number().int().positive().default(7),
});
export type NudgePolicy = z.infer<typeof NudgePolicySchema>;

export const NUDGE_MARKER = "<!-- kworum:nudge -->";

export interface NudgeInput {
  item: WorkItem;
  history: readonly SdlcEvent[];
  comments: readonly { body: string; at: string }[];
  commitments: readonly Commitment[];
}

export interface NudgeReason {
  kind: "waiting" | "flagged" | "overdue";
  /** waiting: the state; flagged: the flag; overdue: the committed date. */
  what: string;
  days: number;
  /** The limit it passed (days), for waiting and flagged. */
  limit?: number;
}

export interface Nudge {
  item: WorkItem;
  reasons: NudgeReason[];
  /** Nudged already within `every` days, with nothing changed since. */
  recent: boolean;
}

const at = (iso: string) => Date.parse(iso);
const wholeDays = (ms: number) => Math.floor(ms / DAY);

/** The items to nudge, and why. Initiatives and items in a terminal state never are. */
export function findNudges(
  entries: readonly NudgeInput[],
  policy: NudgePolicy,
  opts: { now: number; terminal: (s: State) => boolean },
): Nudge[] {
  const out: Nudge[] = [];
  for (const e of entries) {
    const { item, history } = e;
    if (item.type === "initiative" || opts.terminal(item.state)) continue;
    const reasons: NudgeReason[] = [];

    const entered = [...history].reverse().find((h) => h.kind === "state-changed" && h.to === item.state);
    const limit = policy.after[item.state];
    if (entered && limit !== undefined) {
      const days = wholeDays(opts.now - at(entered.at));
      if (days >= limit) reasons.push({ kind: "waiting", what: item.state, days, limit });
    }

    for (const flag of item.flags.filter((f) => f === "blocked" || f === "needs-clarification")) {
      const added = [...history].reverse().find((h) => h.kind === "flag-changed" && h.flag === flag && h.added);
      if (!added) continue;
      const days = wholeDays(opts.now - at(added.at));
      if (days >= policy.flagged) reasons.push({ kind: "flagged", what: flag, days, limit: policy.flagged });
    }

    const committed = policy.overdue ? currentCommitment(e.commitments) : null;
    if (committed && endOf(committed.date) < opts.now) {
      reasons.push({ kind: "overdue", what: committed.date, days: Math.max(1, wholeDays(opts.now - endOf(committed.date))) });
    }
    if (!reasons.length) continue;

    // The last change that could have answered an earlier nudge: a state or flag change.
    const changed = [...history].reverse().find((h) => h.kind === "state-changed" || h.kind === "flag-changed")?.at;
    const since = Math.max(opts.now - policy.every * DAY, changed ? at(changed) : 0);
    const recent = e.comments.some((c) => c.body.includes(NUDGE_MARKER) && at(c.at) > since);
    out.push({ item, reasons, recent });
  }
  return out.sort((a, b) => Math.max(...b.reasons.map((r) => r.days)) - Math.max(...a.reasons.map((r) => r.days)));
}

const plural = (n: number) => `${n} day${n === 1 ? "" : "s"}`;

/** The reminder comment. `who`: the logins it is for (the owner, or the people who can move it on). */
export function renderNudge(n: Nudge, who: readonly string[], next: readonly string[]): string {
  const lines = n.reasons.map((r) =>
    r.kind === "waiting"
      ? `- It has been in \`${r.what}\` for ${plural(r.days)} (the team's limit is ${r.limit}).${r.what === "review" ? " Its pull request needs a review (`/kw:pr-review`) and a merge." : ""}`
      : r.kind === "flagged"
        ? `- It has been ${r.what === "blocked" ? "blocked" : "waiting for clarification"} for ${plural(r.days)}.`
        : `- It is ${plural(r.days)} past the date committed to, ${r.what}.`,
  );
  const to = who.length ? `${who.map((l) => `@${l}`).join(" ")}: ` : "";
  const ask = [
    next.length ? `Move it on (${next.map((t) => `\`${t}\``).join(", ")})` : "Move it on",
    n.reasons.some((r) => r.kind === "overdue") ? "commit to a new date" : null,
    "or comment on why it waits",
  ].filter(Boolean);
  return [`**SDLC** reminder: ${to}${n.item.ref.display} needs attention.`, "", ...lines, "", `${ask.join(", ")}.`, "", NUDGE_MARKER].join("\n");
}
