/**
 * Forecasts and work-in-progress limits (ADR-017). Forecasts: when an initiative's remaining work
 * will be done, from the team's weekly throughput, by a seeded Monte Carlo simulation. WIP
 * limits: a breach is a nudge reason on the item that went over, and shows on the dashboard and
 * in the digest. Team: alice (product-owner, engineer), bob (engineer), carol (tester).
 */
import { beforeEach, describe, expect, it } from "vitest";
import {
  GateEngine,
  NUDGE_MARKER,
  RoleDirectory,
  SdlcService,
  computeForecasts,
  loadDocumentSchemas,
  loadGatesConfig,
  parseRepoConfig,
  renderDashboard,
  renderForecasts,
  simulateWeeks,
  weeklyThroughput,
  wipBreaches,
  type ForecastInput,
  type RepoConfig,
  type SdlcEvent,
  type State,
  type WorkItem,
  type WorkItemRef,
} from "@kworum-sdlc/core";
import { MemoryProvider } from "@kworum-sdlc/provider-memory";

const DAY = 86_400_000;
const WEEK = 7 * DAY;
const NOW = Date.parse("2026-12-07T12:00:00Z");
const terminal = (s: State) => s === "released" || s === "cancelled";

/** An item with a history of state changes, each at a number of days before NOW. */
function entry(id: number, type: WorkItem["type"], steps: [State, number][], extra: Partial<WorkItem> = {}): ForecastInput {
  const ref: WorkItemRef = { backend: "memory", id: String(id), display: `#${id}` };
  const history: SdlcEvent[] = steps.map(([to, daysAgo], i) => ({
    kind: "state-changed",
    ref,
    from: i ? steps[i - 1]![0] : null,
    to,
    actor: null,
    at: new Date(NOW - daysAgo * DAY).toISOString(),
  }));
  const item: WorkItem = {
    ref,
    type,
    title: `Item ${id}`,
    summary: "",
    acceptanceCriteria: [],
    definitionOfDone: [],
    state: steps.at(-1)![0],
    flags: [],
    owner: null,
    priority: "normal",
    links: [],
    references: [],
    notes: "",
    ...extra,
  };
  return { item, history };
}
const under = (parent: number) => ({ links: [{ kind: "parent" as const, ref: { backend: "memory" as const, id: String(parent), display: `#${parent}` } }] });

describe("weekly throughput", () => {
  it("counts the items finished in each whole week, oldest first, since the team started", () => {
    const entries = [
      entry(1, "feature", [["development", 30], ["released", 20]]), // 20 days ago: week 2 back
      entry(2, "bug", [["development", 10], ["released", 3]]), // this week
      entry(3, "task", [["development", 9], ["released", 2]]),
      entry(4, "initiative", [["development", 40], ["released", 1]]), // not delivery work
    ];
    // Started 30 days ago: 4 whole weeks of history, though 12 were asked for.
    expect(weeklyThroughput(entries, { now: NOW, weeks: 12 })).toEqual({ weeks: [0, 1, 0, 2] });
  });

  it("explains too little history, and no finished work", () => {
    expect(weeklyThroughput([entry(1, "feature", [["development", 10]])], { now: NOW, weeks: 12 })).toEqual({
      weeks: [],
      note: "Forecasts need 3 weeks of the team's work; it has 1 week so far.",
    });
    expect(weeklyThroughput([entry(1, "feature", [["development", 40]])], { now: NOW, weeks: 12 }).note).toBe(
      "No item was finished in the last 5 weeks, so there is no throughput to forecast from.",
    );
    expect(weeklyThroughput([], { now: NOW, weeks: 12 }).note).toMatch(/^No work item has been accepted yet/);
  });
});

describe("the Monte Carlo simulation", () => {
  it("is exact for a steady team, and repeatable", () => {
    expect(simulateWeeks([2, 2, 2], 10)).toEqual({ p50: 5, p85: 5, p95: 5 });
    expect(simulateWeeks([0, 1, 5, 2], 20, 7)).toEqual(simulateWeeks([0, 1, 5, 2], 20, 7));
  });

  it("spreads out with an uneven team, the later dates never earlier", () => {
    const w = simulateWeeks([0, 1, 5, 2], 20);
    expect(w.p50).toBeGreaterThanOrEqual(8); // 2 a week on average: 10 weeks, give or take
    expect(w.p50).toBeLessThanOrEqual(12);
    expect(w.p85).toBeGreaterThanOrEqual(w.p50);
    expect(w.p95).toBeGreaterThanOrEqual(w.p85);
  });
});

describe("initiative forecasts", () => {
  // Three finished items a week, every week for four weeks.
  const history = Array.from({ length: 12 }, (_, n) => entry(100 + n, "task", [["development", 29], ["released", 1 + Math.floor(n / 3) * 7]]));

  it("forecasts the open work at any depth, leaving out cancelled items, and explains initiatives it cannot forecast", () => {
    const f = computeForecasts(
      [
        ...history,
        entry(1, "initiative", [["intake", 60]]),
        entry(2, "feature", [["ready", 5]], under(1)),
        entry(3, "feature", [["development", 4]], under(1)),
        entry(4, "defect", [["development", 2]], under(3)), // found in #3: still the initiative's work
        entry(5, "feature", [["development", 20], ["released", 8]], under(1)),
        entry(6, "feature", [["cancelled", 3]], under(1)),
        entry(7, "initiative", [["intake", 5]]),
        entry(8, "initiative", [["intake", 50]]),
        entry(9, "feature", [["development", 20], ["released", 15]], under(8)),
        entry(10, "initiative", [["released", 1]]),
      ],
      { now: NOW, weeks: 12, terminal },
    );
    // Three a week, plus #5 (8 days ago) and #9 (15 days ago), under any initiative.
    expect(f.throughput.weeks).toEqual([3, 4, 4, 3]);
    expect(f.initiatives.map((i) => [i.ref, i.items, i.done, i.remaining, i.likely, i.note])).toEqual([
      ["#1", 4, 1, 3, { p50: "2026-12-14", p85: "2026-12-14", p95: "2026-12-14" }, undefined],
      ["#7", 0, 0, 0, null, "It has no work items yet: derive its backlog first."],
      ["#8", 1, 1, 0, null, "All its work items are done."],
    ]);
    expect(f.initiatives[0]!.elsewhere).toBe(0);
  });

  it("renders a table, and the reason where there is no forecast", () => {
    const text = renderForecasts(
      computeForecasts([...history, entry(1, "initiative", [["intake", 60]]), ...[2, 3, 4, 5, 6, 7].map((n) => entry(n, "feature", [["ready", 5]], under(1))), entry(8, "initiative", [["intake", 5]])], {
        now: NOW,
        weeks: 12,
        terminal,
      }),
    );
    expect(text).toContain("over the last 4 weeks (median 3 a week)");
    expect(text).toContain("| #1 Item 1 | 6 of 6 | 2026-12-21 | 2026-12-21 | 2026-12-21 |");
    expect(text).toContain("- #8 Item 8: It has no work items yet: derive its backlog first.");
    expect(text).toContain("Plan with the 85% date");
  });
});

describe("work-in-progress limits", () => {
  const owned = (login: string) => ({ owner: { login } });
  const open = [
    entry(1, "feature", [["development", 9]], owned("bob")),
    entry(2, "feature", [["development", 5]], owned("bob")),
    entry(3, "bug", [["development", 1]], owned("alice")),
    entry(4, "feature", [["review", 2]], owned("bob")),
    entry(5, "feature", [["uat", 2]], { ...owned("alice"), flags: ["uat-passed"] }), // done: not counted
    entry(6, "initiative", [["development", 3]], owned("bob")), // not work in progress
  ];

  it("finds the states and people over their limits, and the item that went over", () => {
    const breaches = wipBreaches(open, { states: { development: 2, review: 1 }, person: 2 });
    expect(breaches.map((b) => [b.scope, b.what, b.count, b.limit, b.refs, b.latest.ref.display])).toEqual([
      ["state", "development", 3, 2, ["#1", "#2", "#3"], "#3"],
      ["person", "bob", 3, 2, ["#1", "#2", "#4"], "#4"],
    ]);
    expect(wipBreaches(open, undefined)).toEqual([]);
  });
});

describe("forecasts and limits through the service", () => {
  const roles = { "product-owner": ["alice"], engineer: ["alice", "bob"], tester: ["carol"] };
  let t = 0;
  let mem: MemoryProvider;
  beforeEach(() => {
    t = Date.parse("2026-10-01T09:00:00Z");
    mem = new MemoryProvider({ currentUser: { login: "alice" }, now: () => new Date(t).toISOString() });
  });
  const as = (login: string, policy: Record<string, unknown> = {}) => {
    const config: RepoConfig = parseRepoConfig({ tracker: { backend: "memory" }, repo: { backend: "memory" }, roles, policy });
    mem.setCurrentUser({ login });
    return new SdlcService({ tracker: mem, repo: mem, gates: new GateEngine(loadGatesConfig()), roles: new RoleDirectory(config.roles, mem), documents: loadDocumentSchemas(), repoConfig: config, now: () => t });
  };
  const feature = async (title: string, parent?: WorkItemRef) =>
    (
      await as("alice").create({
        type: "feature",
        title,
        summary: `${title}.`,
        acceptanceCriteria: [{ id: "AC-1", text: `Given a form, when ${title.toLowerCase()}, then it works.` }],
        ...(parent ? { links: [{ kind: "parent" as const, ref: parent }] } : {}),
      })
    ).ref;

  it("forecasts an initiative from the items finished each week, and refuses a feature", async () => {
    const { ref: initiative } = await as("alice").create({ type: "initiative", title: "Checkout", summary: "A new checkout." });
    const work = [];
    for (let n = 0; n < 6; n++) work.push(await feature(`Step ${n}`, initiative));
    // Two finished a week for three weeks.
    for (let week = 0; week < 3; week++) {
      for (const ref of work.slice(week * 2, week * 2 + 2)) await mem.setState(ref, "development");
      t += 6 * DAY;
      for (const ref of work.slice(week * 2, week * 2 + 2)) await mem.setState(ref, "released");
      t += DAY;
    }
    const open = [];
    for (let n = 0; n < 4; n++) open.push(await feature(`Next ${n}`, initiative));

    const f = await as("alice").forecast({ ref: initiative });
    expect(f.throughput.weeks).toEqual([2, 2, 2]);
    expect(f.initiatives).toMatchObject([{ ref: initiative.display, items: 10, done: 6, remaining: 4, likely: { p50: "2026-11-05", p85: "2026-11-05" } }]);
    await expect(as("alice").forecast({ ref: open[0]! })).rejects.toThrow(/is a feature/);

    // The dashboard carries the same forecast.
    expect(renderDashboard(await as("alice").dashboard())).toContain(`| ${initiative.display} Checkout | 4 of 10 | 2026-11-05 |`);
  });

  it("reminds the owner of the item that took a state over its limit, and lists it on the dashboard", async () => {
    const policy = { nudges: {}, wip: { states: { development: 1 } } };
    const first = await feature("Exports");
    const second = await feature("Themes");
    for (const ref of [first, second]) {
      await as("alice", policy).transition(ref, "mark-ready");
      t += DAY;
      await as("bob", policy).transition(ref, "accept");
    }
    const { results } = await as("ci", policy).nudge();
    expect(results.map((r) => [r.ref.display, r.who, r.reasons])).toEqual([
      [second.display, ["bob"], [{ kind: "wip", scope: "state", what: "development", count: 2, limit: 1, days: 0 }]],
    ]);
    const comment = mem.commentsOf(second).find((c) => c.body.includes(NUDGE_MARKER))!.body;
    expect(comment).toContain("- `development` holds 2 items, over the team's limit of 1, and this one entered it last. Finish work there before starting more.");
    expect(renderDashboard(await as("alice", policy).dashboard())).toContain(`- Over the WIP limit: \`development\` holds 2 items (limit 1): ${first.display}, ${second.display}`);
  });
});
