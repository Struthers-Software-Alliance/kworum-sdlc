/**
 * Commitments (Phase 4, commitment reliability; decided 2026-12-03): the engineer who accepts a
 * work item may commit to a date it will be done by. Done is the dashboard's: released, or UAT
 * passed, whichever comes first.
 *
 * A commitment is a comment with a marker, like a test run, so it stays visible on the item and
 * every change to it is kept. Reliability is measured against the first commitment made since
 * the item was last accepted: moving the date later keeps the item honest about when it will be
 * done, but does not make the measure look better.
 */
import type { SdlcEvent, WorkItemComment } from "./types.js";

export interface Commitment {
  /** YYYY-MM-DD: done by the end of that day (UTC). */
  date: string;
  by: string | null;
  at: string;
}

const MARKER = /<!-- kworum:committed (\d{4}-\d{2}-\d{2}) -->/;

/** The comment that records a commitment, or a change to one (`previous`, with a reason). */
export function renderCommitment(date: string, opts: { previous?: string; reason?: string } = {}): string {
  const head = opts.previous ? `**SDLC** re-committed: done by **${date}** (was ${opts.previous}).` : `**SDLC** committed: done by **${date}**.`;
  return [head, ...(opts.reason?.trim() ? ["", opts.reason.trim()] : []), "", `<!-- kworum:committed ${date} -->`].join("\n");
}

/** The commitments recorded on an item, oldest first. */
export function parseCommitments(comments: readonly WorkItemComment[]): Commitment[] {
  const out: Commitment[] = [];
  for (const c of comments) {
    const m = MARKER.exec(c.body);
    if (m) out.push({ date: m[1]!, by: c.author?.login ?? null, at: c.at });
  }
  return out;
}

/** Why a date cannot be committed to, or null. `today` is YYYY-MM-DD (UTC). */
export function commitDateProblem(date: string, today: string): string | null {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || Number.isNaN(Date.parse(`${date}T00:00:00Z`)) || new Date(`${date}T00:00:00Z`).toISOString().slice(0, 10) !== date) {
    return `"${date}" is not a date: give it as YYYY-MM-DD, e.g. ${today}.`;
  }
  if (date < today) return `${date} is in the past: commit to today (${today}) or later.`;
  return null;
}

/** The end of a committed day (UTC), in milliseconds. */
export const endOf = (date: string) => Date.parse(`${date}T23:59:59.999Z`);

/**
 * The commitment that counts: the first one made since the item last entered `development` from
 * `ready` (it was accepted), or the first one at all when the history does not show that.
 */
export function measuredCommitment(commitments: readonly Commitment[], history: readonly SdlcEvent[]): Commitment | null {
  const accepted = history.filter((e) => e.kind === "state-changed" && e.from === "ready" && e.to === "development").at(-1);
  const since = accepted ? Date.parse(accepted.at) : -Infinity;
  return commitments.find((c) => Date.parse(c.at) >= since) ?? null;
}

/** The commitment in force: the latest one. */
export const currentCommitment = (commitments: readonly Commitment[]): Commitment | null => commitments.at(-1) ?? null;
