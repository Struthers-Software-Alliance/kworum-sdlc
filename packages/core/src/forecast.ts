/**
 * Forecasts (ADR-017): when each open initiative's remaining work will be done, from how many
 * items the team finished each week, by Monte Carlo simulation. No estimates: the only input is
 * the team's own throughput. Pure: SdlcService.forecast gathers the items and their histories.
 */
import type { SdlcEvent, State, WorkItem, WorkItemType } from "./types.js";
import { doneAt } from "./metrics.js";

const DAY = 86_400_000;
const WEEK = 7 * DAY;
/** Weeks of throughput a forecast samples, by default. */
export const DEFAULT_FORECAST_WEEKS = 12;
/** Fewer weeks of history than this is not enough to forecast from. */
export const MIN_FORECAST_WEEKS = 3;
const TRIALS = 10_000;
/** A simulation that needs more weeks than this stops: the forecast says "more than 10 years". */
const MAX_WEEKS = 520;
/** The types whose items are work the team finishes; initiatives are made of them. */
const DELIVERY: readonly WorkItemType[] = ["feature", "bug", "defect", "task"];

export interface ForecastInput {
  item: WorkItem;
  history: readonly SdlcEvent[];
}

export interface Throughput {
  /** Items finished in each whole week, oldest first; empty when there is too little history. */
  weeks: number[];
  /** Why there is no usable history, when there is none. */
  note?: string;
}

export interface InitiativeForecast {
  ref: string;
  title: string;
  state: State;
  /** Its delivery items, at any depth, not counting cancelled ones. */
  items: number;
  done: number;
  remaining: number;
  /** Open delivery items outside this initiative, which share the team's throughput. */
  elsewhere: number;
  /** The dates by which its remaining work is done, with 50%, 85% and 95% likelihood. */
  likely: { p50: string; p85: string; p95: string } | null;
  /** Why there is no forecast, or what to read into it. */
  note?: string;
}

export interface Forecasts {
  /** The weeks of throughput sampled. */
  throughput: Throughput;
  initiatives: InitiativeForecast[];
}

/**
 * Items finished each week (done: released, or UAT passed) over the last `weeks` weeks, or since
 * the team started using the SDLC (its first accepted item), whichever is shorter.
 */
export function weeklyThroughput(entries: readonly ForecastInput[], opts: { now: number; weeks: number }): Throughput {
  const delivery = entries.filter((e) => DELIVERY.includes(e.item.type));
  const accepted = delivery
    .flatMap((e) => e.history.filter((h) => h.kind === "state-changed" && h.to === "development").map((h) => Date.parse(h.at)))
    .sort((a, b) => a - b)[0];
  if (accepted === undefined) return { weeks: [], note: "No work item has been accepted yet, so the team has no throughput to forecast from." };
  const since = Math.max(opts.now - opts.weeks * WEEK, accepted);
  const whole = Math.floor((opts.now - since) / WEEK);
  if (whole < MIN_FORECAST_WEEKS) {
    return { weeks: [], note: `Forecasts need ${MIN_FORECAST_WEEKS} weeks of the team's work; it has ${whole === 1 ? "1 week" : `${whole} weeks`} so far.` };
  }
  const counts: number[] = Array.from({ length: whole }, () => 0);
  for (const e of delivery) {
    const done = doneAt(e.history);
    if (done === null || done > opts.now) continue;
    const back = Math.floor((opts.now - done) / WEEK);
    if (back < whole) counts[whole - 1 - back]!++;
  }
  if (counts.every((c) => c === 0)) {
    return { weeks: [], note: `No item was finished in the last ${whole} weeks, so there is no throughput to forecast from.` };
  }
  return { weeks: counts };
}

/** A small seeded generator, so the same history always gives the same forecast. */
function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * Weeks to finish `remaining` items, at 50%, 85% and 95% likelihood: each trial draws past weeks
 * at random (with replacement) until their items add up to the remaining work.
 */
export function simulateWeeks(weeks: readonly number[], remaining: number, seed = 1): { p50: number; p85: number; p95: number } {
  const rand = mulberry32(seed);
  const trials: number[] = [];
  for (let t = 0; t < TRIALS; t++) {
    let left = remaining;
    let n = 0;
    while (left > 0 && n < MAX_WEEKS) {
      left -= weeks[Math.floor(rand() * weeks.length)]!;
      n++;
    }
    trials.push(n);
  }
  trials.sort((a, b) => a - b);
  const at = (q: number) => trials[Math.min(trials.length - 1, Math.ceil(q * trials.length) - 1)]!;
  return { p50: at(0.5), p85: at(0.85), p95: at(0.95) };
}

const iso = (ms: number) => new Date(ms).toISOString().slice(0, 10);

/** The forecast of each open initiative, from the items and histories given (every open item, and those done in the window). */
export function computeForecasts(
  entries: readonly ForecastInput[],
  opts: { now: number; weeks: number; terminal: (s: State) => boolean },
): Forecasts {
  const throughput = weeklyThroughput(entries, opts);
  const byParent = new Map<string, ForecastInput[]>();
  for (const e of entries) {
    const parent = e.item.links.find((l) => l.kind === "parent");
    if (parent) byParent.set(parent.ref.id, [...(byParent.get(parent.ref.id) ?? []), e]);
  }
  const descendants = (id: string, seen = new Set<string>()): ForecastInput[] =>
    (byParent.get(id) ?? []).flatMap((c) => (seen.has(c.item.ref.id) ? [] : (seen.add(c.item.ref.id), [c, ...descendants(c.item.ref.id, seen)])));
  const isDone = (e: ForecastInput) => doneAt(e.history) !== null;
  const isOpen = (e: ForecastInput) => DELIVERY.includes(e.item.type) && !opts.terminal(e.item.state) && !isDone(e);
  const openTotal = entries.filter(isOpen).length;

  const initiatives = entries
    .filter((e) => e.item.type === "initiative" && !opts.terminal(e.item.state))
    .map((e): InitiativeForecast => {
      const work = descendants(e.item.ref.id).filter((d) => DELIVERY.includes(d.item.type) && d.item.state !== "cancelled");
      const done = work.filter(isDone).length;
      const remaining = work.filter(isOpen).length;
      const base = { ref: e.item.ref.display, title: e.item.title, state: e.item.state, items: work.length, done, remaining, elsewhere: openTotal - remaining };
      if (!work.length) return { ...base, likely: null, note: "It has no work items yet: derive its backlog first." };
      if (!remaining) return { ...base, likely: null, note: "All its work items are done." };
      if (!throughput.weeks.length) return { ...base, likely: null, note: throughput.note };
      const w = simulateWeeks(throughput.weeks, remaining, Number(e.item.ref.id) || 1);
      const date = (n: number) => (n >= MAX_WEEKS ? "more than 10 years" : iso(opts.now + n * WEEK));
      return { ...base, likely: { p50: date(w.p50), p85: date(w.p85), p95: date(w.p95) } };
    });
  return { throughput, initiatives };
}

const median = (xs: readonly number[]) => {
  const s = [...xs].sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m]! : (s[m - 1]! + s[m]!) / 2;
};

/** The forecasts as markdown: a section of the dashboard, and what `kw forecast` prints. */
export function renderForecasts(f: Forecasts): string {
  const out = ["### Forecasts", ""];
  if (!f.initiatives.length) {
    out.push("No initiative is open.");
    return out.join("\n");
  }
  const t = f.throughput.weeks;
  if (t.length) {
    out.push(
      `From the items the team finished each week over the last ${t.length} weeks (median ${median(t)} a week), by simulating the remaining work 10,000 times. Each forecast assumes the team's whole throughput goes to that initiative: other open work moves the dates out.`,
      "",
    );
  }
  const forecast = f.initiatives.filter((i) => i.likely);
  if (forecast.length) {
    out.push("| Initiative | Left | 50% by | 85% by | 95% by |", "|---|---|---|---|---|");
    for (const i of forecast) out.push(`| ${i.ref} ${i.title} | ${i.remaining} of ${i.items} | ${i.likely!.p50} | ${i.likely!.p85} | ${i.likely!.p95} |`);
  }
  const without = f.initiatives.filter((i) => !i.likely);
  if (without.length) {
    if (forecast.length) out.push("");
    for (const i of without) out.push(`- ${i.ref} ${i.title}: ${i.note}`);
  }
  if (forecast.length) out.push("", "Plan with the 85% date: in half of the simulations, the work takes longer than the 50% one.");
  return out.join("\n");
}
