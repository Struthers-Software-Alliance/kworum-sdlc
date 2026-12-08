/**
 * The SDLC dashboard (Phase 4): flow and quality measures worked out from work items, their
 * state history and their recorded test runs. Pure: SdlcService.dashboard gathers the data.
 *
 * Definitions:
 * - time in a stage: how long an item stayed in a state, for stays that ended in the period;
 * - cycle time: from an item's first entry into `development` (accepted) to done, for items
 *   done in the period. Done is `released`, or `uat-passed`, whichever came first, since a team
 *   that does not track production deployments stops at UAT;
 * - test pass rate: recorded test runs in the period whose every step passed;
 * - first-time pass: items whose first test run ever, recorded in the period, passed;
 * - escape rate: of the problems found in the period, the share that got past testing: defects
 *   found while their parent was in UAT, and bugs (found after release), over those plus the
 *   defects found while the parent was in testing;
 * - commitment reliability: of the items done in the period that had a committed date, the share
 *   done by the end of the date first committed to since they were accepted (commitments.ts).
 */
import type { SdlcEvent, State, WorkItem, WorkItemType } from "./types.js";
import { STATES } from "./types.js";
import { tally, type TestRun } from "./testing.js";
import { currentCommitment, endOf, measuredCommitment, type Commitment } from "./commitments.js";
import { renderForecasts, type Forecasts } from "./forecast.js";
import { wipBreaches, type WipPolicy } from "./wip.js";

const DAY = 86_400_000;
/** States work moves through, in order (the terminal ones are counts, not stages). */
const STAGES: readonly State[] = ["intake", "ready", "design", "development", "review", "testing", "uat"];
const DELIVERY: readonly WorkItemType[] = ["feature", "bug", "defect", "task"];

export interface DashboardInput {
  item: WorkItem;
  history: SdlcEvent[];
  testRuns: TestRun[];
  /** The item's commitments, oldest first. */
  commitments?: Commitment[];
}

export interface Spread {
  count: number;
  /** Days. */
  median: number | null;
  /** Days: 85% of items took no longer. */
  p85: number | null;
}

export interface Dashboard {
  from: string;
  to: string;
  days: number;
  /** Open items by state, and items that reached a terminal state in the period. */
  states: { state: State; open: number; inPeriod: number }[];
  owners: { owner: string | null; items: { ref: string; state: State; title: string }[] }[];
  attention: {
    flagged: { ref: string; title: string; flag: string; days: number }[];
    /** Open items, longest in their current state first. */
    oldest: { ref: string; title: string; state: State; owner: string | null; days: number }[];
    /** Open items past the date now committed to, latest first. */
    overdue: { ref: string; title: string; owner: string | null; due: string; days: number }[];
    /** States and people over their work-in-progress limits (policy.wip, ADR-017). */
    wip: { scope: "state" | "person"; what: string; count: number; limit: number; refs: string[] }[];
  };
  stages: ({ state: State } & Spread)[];
  cycleTime: Spread;
  testing: { runs: number; passed: number; passRate: number | null; firstTime: { items: number; passed: number } };
  /** Defects found in testing, UAT or elsewhere; bugs (found after release), and how many of them are linked as regressions. */
  problems: { inTesting: number; inUat: number; elsewhere: number; bugs: number; regressions: number; escapeRate: number | null };
  /** Items done in the period: with a committed date, done by it, whose date was moved, and without one. */
  commitments: { committed: number; onTime: number; moved: number; uncommitted: number; reliability: number | null };
  /** Expedited items (ADR-013) open now or done in the period: they skipped testing and UAT, so the team reviews them. */
  expedited: { ref: string; title: string; state: State }[];
  /** When each open initiative will be done (ADR-017), when the caller worked it out. */
  forecasts?: Forecasts;
}

const at = (iso: string) => Date.parse(iso);
const days = (ms: number) => Math.round((ms / DAY) * 100) / 100;

function spread(durations: number[]): Spread {
  if (!durations.length) return { count: 0, median: null, p85: null };
  const s = [...durations].sort((a, b) => a - b);
  const rank = (q: number) => s[Math.min(s.length - 1, Math.ceil(q * s.length) - 1)]!;
  return { count: s.length, median: days(rank(0.5)), p85: days(rank(0.85)) };
}

const changes = (h: readonly SdlcEvent[]) => h.filter((e): e is Extract<SdlcEvent, { kind: "state-changed" }> => e.kind === "state-changed");

/** The state an item was in at a moment, from its history (null before its first state). */
export function stateAt(history: readonly SdlcEvent[], when: number): State | null {
  let state: State | null = null;
  for (const e of changes(history)) {
    if (at(e.at) > when) break;
    state = e.to;
  }
  return state;
}

/** When the item was done: released, or its UAT passed, whichever came first. */
export function doneAt(history: readonly SdlcEvent[]): number | null {
  for (const e of history) {
    if ((e.kind === "state-changed" && e.to === "released") || (e.kind === "flag-changed" && e.flag === "uat-passed" && e.added)) return at(e.at);
  }
  return null;
}

const passed = (run: TestRun) => {
  const t = tally(run);
  return run.steps.length > 0 && t.fail === 0 && t.blocked === 0;
};

export function computeDashboard(
  entries: readonly DashboardInput[],
  opts: { now: number; days: number; terminal: (s: State) => boolean; wip?: WipPolicy; forecasts?: Forecasts },
): Dashboard {
  const { now } = opts;
  const since = now - opts.days * DAY;
  const inPeriod = (t: number) => t >= since && t <= now;
  const open = entries.filter((e) => !opts.terminal(e.item.state));
  const ref = (e: DashboardInput) => e.item.ref.display;

  const states = STATES.map((state) => ({
    state,
    open: open.filter((e) => e.item.state === state).length,
    inPeriod: opts.terminal(state)
      ? entries.filter((e) => e.item.state === state && changes(e.history).some((c) => c.to === state && inPeriod(at(c.at)))).length
      : 0,
  })).filter((s) => s.open || s.inPeriod);

  const byOwner = new Map<string | null, Dashboard["owners"][number]["items"]>();
  for (const e of open) {
    const key = e.item.owner?.login ?? null;
    byOwner.set(key, [...(byOwner.get(key) ?? []), { ref: ref(e), state: e.item.state, title: e.item.title }]);
  }
  const owners = [...byOwner].map(([owner, items]) => ({ owner, items })).sort((a, b) => b.items.length - a.items.length || String(a.owner).localeCompare(String(b.owner)));

  const flagged: Dashboard["attention"]["flagged"] = [];
  for (const e of open) {
    for (const flag of e.item.flags.filter((f) => f === "blocked" || f === "needs-clarification")) {
      const added = [...e.history].reverse().find((h) => h.kind === "flag-changed" && h.flag === flag && h.added);
      flagged.push({ ref: ref(e), title: e.item.title, flag, days: added ? days(now - at(added.at)) : 0 });
    }
  }
  flagged.sort((a, b) => b.days - a.days);

  const oldest = open
    .filter((e) => e.item.type !== "initiative")
    .map((e) => {
      const entered = [...changes(e.history)].reverse().find((c) => c.to === e.item.state);
      return { ref: ref(e), title: e.item.title, state: e.item.state, owner: e.item.owner?.login ?? null, days: entered ? days(now - at(entered.at)) : 0 };
    })
    .sort((a, b) => b.days - a.days)
    .slice(0, 10);

  const overdue: Dashboard["attention"]["overdue"] = [];
  for (const e of open.filter((x) => DELIVERY.includes(x.item.type) && doneAt(x.history) === null)) {
    const c = currentCommitment(e.commitments ?? []);
    if (c && endOf(c.date) < now) overdue.push({ ref: ref(e), title: e.item.title, owner: e.item.owner?.login ?? null, due: c.date, days: days(now - endOf(c.date)) });
  }
  overdue.sort((a, b) => b.days - a.days);

  const stays = new Map<State, number[]>();
  for (const e of entries) {
    const cs = changes(e.history);
    cs.forEach((c, i) => {
      const next = cs[i + 1];
      if (next && inPeriod(at(next.at))) stays.set(c.to, [...(stays.get(c.to) ?? []), at(next.at) - at(c.at)]);
    });
  }
  const stages = STAGES.map((state) => ({ state, ...spread(stays.get(state) ?? []) })).filter((s) => s.count);

  const cycles: number[] = [];
  for (const e of entries.filter((x) => DELIVERY.includes(x.item.type))) {
    const done = doneAt(e.history);
    const accepted = changes(e.history).find((c) => c.to === "development");
    if (done !== null && accepted && inPeriod(done)) cycles.push(done - at(accepted.at));
  }

  const runs = entries.flatMap((e) => e.testRuns).filter((r) => inPeriod(at(r.at)));
  const firsts = entries.map((e) => e.testRuns[0]).filter((r): r is TestRun => !!r && inPeriod(at(r.at)));
  const testing = {
    runs: runs.length,
    passed: runs.filter(passed).length,
    passRate: runs.length ? runs.filter(passed).length / runs.length : null,
    firstTime: { items: firsts.length, passed: firsts.filter(passed).length },
  };

  const byRef = new Map(entries.map((e) => [e.item.ref.id, e]));
  const problems = { inTesting: 0, inUat: 0, elsewhere: 0, bugs: 0, regressions: 0, escapeRate: null as number | null };
  for (const e of entries) {
    const created = e.history.find((h) => h.kind === "created")?.at ?? e.item.createdAt;
    if (!created || !inPeriod(at(created))) continue;
    if (e.item.type === "bug") problems.bugs++;
    if (e.item.type === "bug" && e.item.links.some((l) => l.kind === "regression-of")) problems.regressions++;
    if (e.item.type !== "defect") continue;
    const parent = e.item.links.find((l) => l.kind === "parent");
    const where = parent ? stateAt(byRef.get(parent.ref.id)?.history ?? [], at(created)) : null;
    if (where === "testing") problems.inTesting++;
    else if (where === "uat") problems.inUat++;
    else problems.elsewhere++;
  }
  const commitments = { committed: 0, onTime: 0, moved: 0, uncommitted: 0, reliability: null as number | null };
  for (const e of entries.filter((x) => DELIVERY.includes(x.item.type))) {
    const done = doneAt(e.history);
    if (done === null || !inPeriod(done)) continue;
    const all = e.commitments ?? [];
    const measured = measuredCommitment(all, e.history);
    if (!measured) {
      commitments.uncommitted++;
      continue;
    }
    commitments.committed++;
    if (done <= endOf(measured.date)) commitments.onTime++;
    if (all.some((c) => at(c.at) > at(measured.at) && c.date !== measured.date)) commitments.moved++;
  }
  commitments.reliability = commitments.committed ? commitments.onTime / commitments.committed : null;

  const found = problems.inTesting + problems.inUat + problems.bugs;
  problems.escapeRate = found ? (problems.inUat + problems.bugs) / found : null;

  return {
    from: new Date(since).toISOString(),
    to: new Date(now).toISOString(),
    days: opts.days,
    states,
    owners,
    attention: {
      flagged,
      oldest,
      overdue,
      wip: wipBreaches(open, opts.wip).map(({ latest: _, ...b }) => b),
    },
    stages,
    cycleTime: spread(cycles),
    testing,
    problems,
    commitments,
    expedited: entries
      .filter((e) => e.item.flags.includes("expedited") && (!opts.terminal(e.item.state) || inPeriod(doneAt(e.history) ?? at(e.item.updatedAt ?? "0"))))
      .map((e) => ({ ref: ref(e), title: e.item.title, state: e.item.state })),
    ...(opts.forecasts ? { forecasts: opts.forecasts } : {}),
  };
}

const pct = (r: number | null) => (r === null ? "n/a" : `${Math.round(r * 100)}%`);
/** Days, or hours under a day. */
const d = (v: number | null) => (v === null ? "n/a" : v < 1 ? `${Math.round(v * 24)} h` : `${Math.round(v * 10) / 10} d`);
const who = (p: string | null) => (p ? `@${p}` : "unassigned");

function commitmentLine(c: Dashboard["commitments"]): string {
  const without = c.uncommitted ? `${c.committed ? "; " : ""}${c.uncommitted} done without one` : "";
  if (!c.committed) {
    return `- Commitment reliability: n/a, no item done in the period had a committed date${c.uncommitted ? ` (${c.uncommitted} done without one)` : ""}. Engineers commit to one when they accept work.`;
  }
  const moved = c.moved ? `; ${c.moved} had the date moved` : "";
  return `- Commitment reliability: ${pct(c.reliability)}, ${c.onTime} of ${c.committed} item(s) done by the date first committed to${moved}${without}.`;
}

/** The dashboard as markdown. */
export function renderDashboard(db: Dashboard): string {
  const out: string[] = [`## SDLC dashboard: the last ${db.days} days, to ${db.to.slice(0, 10)}`, ""];

  out.push("### Work in progress", "");
  const live = db.states.filter((s) => s.open);
  if (live.length) out.push("| State | Items |", "|---|---|", ...live.map((s) => `| ${s.state} | ${s.open} |`));
  else out.push("Nothing is open.");
  const ended = db.states.filter((s) => s.inPeriod).map((s) => `${s.inPeriod} ${s.state}`);
  if (ended.length) out.push("", `In the period: ${ended.join(", ")}.`);

  const owned = db.owners.filter((o) => o.owner);
  const waiting = db.owners.find((o) => !o.owner)?.items.length ?? 0;
  if (owned.length || waiting) {
    out.push("", "### By owner", "");
    if (owned.length) {
      out.push("| Owner | Items |", "|---|---|");
      for (const o of owned) out.push(`| ${who(o.owner)} | ${o.items.map((i) => `${i.ref} (${i.state})`).join(", ")} |`);
    }
    if (waiting) out.push(...(owned.length ? [""] : []), `Unassigned, waiting in a queue: ${waiting}.`);
  }

  out.push("", "### Needs attention", "");
  const flagged = db.attention.flagged.map((f) => `- ${f.ref} ${f.flag === "blocked" ? "blocked" : "needs clarification"} for ${d(f.days)}: ${f.title}`);
  const oldest = db.attention.oldest.slice(0, 5).map((o) => `- ${o.ref} in ${o.state} for ${d(o.days)} (${who(o.owner)}): ${o.title}`);
  const overdue = db.attention.overdue.map((o) => `- ${o.ref} past its committed date (${o.due}) by ${d(o.days)} (${who(o.owner)}): ${o.title}`);
  const wip = db.attention.wip.map((w) =>
    w.scope === "state"
      ? `- Over the WIP limit: \`${w.what}\` holds ${w.count} items (limit ${w.limit}): ${w.refs.join(", ")}`
      : `- Over the WIP limit: @${w.what} has ${w.count} items in progress (limit ${w.limit}): ${w.refs.join(", ")}`,
  );
  if (!flagged.length && !oldest.length && !overdue.length && !wip.length) out.push("Nothing.");
  if (wip.length) out.push(...wip, ...(flagged.length || overdue.length || oldest.length ? [""] : []));
  if (flagged.length) out.push(...flagged);
  if (overdue.length) out.push(...(flagged.length ? [""] : []), ...overdue);
  if (oldest.length) out.push(...(flagged.length || overdue.length ? [""] : []), "Longest in their current stage:", ...oldest);

  out.push("", "### Flow", "");
  if (db.stages.length) {
    out.push("| Stage | Stays ended | Median | 85% within |", "|---|---|---|---|");
    for (const s of db.stages) out.push(`| ${s.state} | ${s.count} | ${d(s.median)} | ${d(s.p85)} |`);
    out.push("");
  }
  out.push(
    db.cycleTime.count
      ? `Cycle time (accepted → done): ${db.cycleTime.count} item(s), median ${d(db.cycleTime.median)}, 85% within ${d(db.cycleTime.p85)}.`
      : "Cycle time (accepted → done): no item was done in the period.",
  );
  if (db.forecasts) out.push("", renderForecasts(db.forecasts));

  const t = db.testing;
  const p = db.problems;
  out.push(
    "",
    "### Quality",
    "",
    `- Test runs: ${t.runs}, ${t.passed} passed (${pct(t.passRate)}). First-time pass: ${t.firstTime.passed} of ${t.firstTime.items} item(s).`,
    `- Problems found: ${p.inTesting} in testing, ${p.inUat} in UAT, ${p.bugs} after release (bugs${p.regressions ? `, ${p.regressions} of them regressions of released work` : ""})${p.elsewhere ? `, ${p.elsewhere} other defect(s)` : ""}. Escape rate: ${pct(p.escapeRate)}.`,
    commitmentLine(db.commitments),
  );
  if (db.expedited.length) {
    out.push(
      `- Expedited, past testing and UAT: ${db.expedited.map((x) => `${x.ref} (${x.state})`).join(", ")}. Review them: test them where they run, and file defects or follow-up work.`,
    );
  }
  return out.join("\n");
}

