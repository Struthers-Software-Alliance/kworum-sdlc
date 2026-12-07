/**
 * Stale-item nudges (ADR-010): a reminder on a work item that has waited too long in a state,
 * stayed blocked or needing clarification, or passed the date committed to. Pure: what to nudge
 * and the comment to leave. SdlcService.nudge reads the items and writes the comments.
 */
import { z } from "zod";
import type { SdlcEvent, State, WorkItem } from "./types.js";
import { STATES } from "./types.js";
import { currentCommitment, endOf, type Commitment } from "./commitments.js";
import type { WipBreach } from "./wip.js";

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

export type NudgeReason =
  | {
      kind: "waiting" | "flagged" | "overdue";
      /** waiting: the state; flagged: the flag; overdue: the committed date. */
      what: string;
      days: number;
      /** The limit it passed (days), for waiting and flagged. */
      limit?: number;
    }
  | {
      /** A work-in-progress limit (ADR-017) this item took the state or its owner over. */
      kind: "wip";
      scope: "state" | "person";
      /** The state, or the owner's login. */
      what: string;
      count: number;
      limit: number;
      days: 0;
    };

export interface Nudge {
  item: WorkItem;
  reasons: NudgeReason[];
  /** Nudged already within `every` days, with nothing changed since. */
  recent: boolean;
}

const at = (iso: string) => Date.parse(iso);
const wholeDays = (ms: number) => Math.floor(ms / DAY);

/**
 * The items to nudge, and why. Initiatives and items in a terminal state never are. A
 * work-in-progress breach (`wip`) is a reason on the item that went over the limit.
 */
export function findNudges(
  entries: readonly NudgeInput[],
  policy: NudgePolicy,
  opts: { now: number; terminal: (s: State) => boolean; wip?: readonly WipBreach[] },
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
    for (const b of opts.wip ?? []) {
      if (b.latest.ref.id === item.ref.id) reasons.push({ kind: "wip", scope: b.scope, what: b.what, count: b.count, limit: b.limit, days: 0 });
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

/**
 * Whether the item's flags let a transition with these preconditions through. The reminder
 * names only the transitions that do: a blocked item cannot pass `not-blocked`, whatever else
 * is done.
 */
export function flagsAllow(flags: readonly string[], requires: readonly string[]): boolean {
  return requires.every((r) =>
    r === "not-blocked"
      ? !flags.includes("blocked")
      : r === "no-needs-clarification"
        ? !flags.includes("needs-clarification")
        : r.startsWith("flag:")
          ? flags.includes(r.slice("flag:".length))
          : true,
  );
}

/** What else the reminder says: the transitions that move it on, and what blocks it. */
export interface NudgeContext {
  /** The logins it is for: the owner, or the people who can move it on. */
  who: readonly string[];
  /** The transitions that move it on that its flags allow. */
  next: readonly string[];
  /** The open items that block it (`blocksParent`), and the state that unblocks it. */
  blockedBy?: readonly { refs: readonly string[]; until: string }[];
}

const plural = (n: number) => `${n} day${n === 1 ? "" : "s"}`;
const list = (xs: readonly string[]) => (xs.length < 2 ? xs.join("") : `${xs.slice(0, -1).join(", ")} and ${xs.at(-1)}`);

/** The reminder comment. */
export function renderNudge(n: Nudge, ctx: NudgeContext): string {
  const unblock = (ctx.blockedBy ?? [])
    .filter((b) => b.refs.length)
    .map((b) => ` It is unblocked once ${list(b.refs)} ${b.refs.length === 1 ? "reaches" : "reach"} \`${b.until}\`.`)
    .join("");
  const lines = n.reasons.map((r) =>
    r.kind === "wip"
      ? r.scope === "state"
        ? `- \`${r.what}\` holds ${r.count} items, over the team's limit of ${r.limit}, and this one entered it last. Finish work there before starting more.`
        : `- @${r.what} has ${r.count} items in progress, over the team's limit of ${r.limit} each. Finish one before taking on another.`
      : r.kind === "waiting"
      ? `- It has been in \`${r.what}\` for ${plural(r.days)} (the team's limit is ${r.limit}).${r.what === "review" ? " Its pull request needs a review (`/kw:pr-review`) and a merge." : ""}`
      : r.kind === "flagged"
        ? r.what === "blocked"
          ? `- It has been blocked for ${plural(r.days)}.${unblock || " No open item is recorded as blocking it: once what holds it back is resolved, unblock it (`/kw unblock`)."}`
          : `- It has been waiting for clarification for ${plural(r.days)}. Answer the question raised on it first.`
        : `- It is ${plural(r.days)} past the date committed to, ${r.what}.`,
  );
  const to = ctx.who.length ? `${ctx.who.map((l) => `@${l}`).join(" ")}: ` : "";
  const ask = [
    ctx.next.length ? `move it on (${ctx.next.map((t) => `\`${t}\``).join(", ")})` : null,
    n.reasons.some((r) => r.kind === "overdue") ? "commit to a new date" : null,
    "comment on why it waits",
  ].filter((x): x is string => !!x);
  const sentence = ask.length > 1 ? `${ask.slice(0, -1).join(", ")}, or ${ask.at(-1)}` : ask[0]!;
  return [
    `**SDLC** reminder: ${to}${n.item.ref.display} needs attention.`,
    "",
    ...lines,
    "",
    `${sentence[0]!.toUpperCase()}${sentence.slice(1)}.`,
    "",
    NUDGE_MARKER,
  ].join("\n");
}
