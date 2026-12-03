/**
 * Roadmap file export (`kworum export roadmap`).
 *
 * A roadmap file is JSON that people curate: `phases[]`, and the `items[]` each phase delivers.
 * Kworum keeps only its progress up to date, from the work items that reference it:
 *
 * - an item's `state` (planned | in-progress | done) and, once done, `pr` (the URL of the
 *   latest merged pull request that closed one of its work items);
 * - a phase's `closed` (that pull request's URL, for the last of the phase's items), once every
 *   initiative linked to the phase is released and every item in the phase is done;
 * - the file's `updated` date (YYYY-MM-DD), if it has one, when anything changed.
 *
 * Work items link to the file through their references: `roadmap:<item id>` on any work item,
 * `roadmap-phase:<phase id>` on an initiative. Items and phases nobody links to are left exactly
 * as they are, and no item or phase is ever added or removed: that stays a person's decision.
 */
import type { PullRequestInfo, State, WorkItem } from "./types.js";

export type RoadmapState = "planned" | "in-progress" | "done";
export const ROADMAP_ITEM_PREFIX = "roadmap:";
export const ROADMAP_PHASE_PREFIX = "roadmap-phase:";

/** When a work item counts as done: once released (default), or once its UAT has passed. */
export type DoneWhen = "released" | "uat-passed";

export interface RoadmapSources {
  /** Every work item, in every state. */
  items: WorkItem[];
  /** The pull requests that reference or close a work item. */
  pullRequestsFor(item: WorkItem): Promise<PullRequestInfo[]>;
}

export interface RoadmapOptions {
  doneWhen?: DoneWhen;
  /** Today's date, YYYY-MM-DD, written to `updated` when something changed. */
  today: string;
}

export interface RoadmapResult {
  /** The new file content (the input, unchanged, when nothing changed). */
  text: string;
  changed: boolean;
  /** One line per field changed, e.g. "item reminders: planned → in-progress". */
  changes: string[];
  warnings: string[];
}

interface RoadmapItem {
  id: string;
  phase?: string;
  state?: string;
  pr?: string | null;
  [k: string]: unknown;
}
interface RoadmapPhase {
  id: string;
  closed?: string | null;
  [k: string]: unknown;
}

const NOT_STARTED: readonly State[] = ["intake", "ready", "design"];

export function roadmapLinks(item: Pick<WorkItem, "references">, prefix: string): string[] {
  return item.references.filter((r) => r.startsWith(prefix)).map((r) => r.slice(prefix.length).trim()).filter(Boolean);
}

export function isDone(item: Pick<WorkItem, "state" | "flags">, doneWhen: DoneWhen = "released"): boolean {
  if (item.state === "released") return true;
  return doneWhen === "uat-passed" && item.state === "uat" && item.flags.includes("uat-passed");
}

/** The roadmap state of a group of work items; null if all are cancelled (or there are none). */
export function roadmapState(linked: readonly Pick<WorkItem, "state" | "flags">[], doneWhen: DoneWhen = "released"): RoadmapState | null {
  const live = linked.filter((i) => i.state !== "cancelled");
  if (!live.length) return null;
  if (live.every((i) => isDone(i, doneWhen))) return "done";
  if (live.every((i) => NOT_STARTED.includes(i.state))) return "planned";
  return "in-progress";
}

export async function exportRoadmap(text: string, sources: RoadmapSources, opts: RoadmapOptions): Promise<RoadmapResult> {
  const doneWhen = opts.doneWhen ?? "released";
  const file = JSON.parse(text) as { updated?: unknown; phases?: RoadmapPhase[]; items?: RoadmapItem[] };
  if (!Array.isArray(file.phases) || !Array.isArray(file.items)) {
    throw new Error("A roadmap file is a JSON object with phases[] and items[].");
  }
  const changes: string[] = [];
  const warnings: string[] = [];

  const byItem = new Map<string, WorkItem[]>();
  const byPhase = new Map<string, WorkItem[]>();
  const itemIds = new Set(file.items.map((i) => i.id));
  const phaseIds = new Set(file.phases.map((p) => p.id));
  for (const wi of sources.items) {
    for (const id of roadmapLinks(wi, ROADMAP_ITEM_PREFIX)) {
      if (!itemIds.has(id)) warnings.push(`${wi.ref.display} references roadmap item "${id}", which the roadmap does not have.`);
      else byItem.set(id, [...(byItem.get(id) ?? []), wi]);
    }
    if (wi.type !== "initiative") continue;
    for (const id of roadmapLinks(wi, ROADMAP_PHASE_PREFIX)) {
      if (!phaseIds.has(id)) warnings.push(`${wi.ref.display} references roadmap phase "${id}", which the roadmap does not have.`);
      else byPhase.set(id, [...(byPhase.get(id) ?? []), wi]);
    }
  }

  // The pull request that finished each done item, for its `pr` and its phase's `closed`.
  const finishedBy = new Map<string, PullRequestInfo>();
  for (const item of file.items) {
    const linked = byItem.get(item.id);
    if (!linked) continue;
    const state = roadmapState(linked, doneWhen);
    if (!state) continue;
    if (item.state !== state) {
      changes.push(`item ${item.id}: ${item.state ?? "(none)"} → ${state}`);
      item.state = state;
    }
    if (state !== "done") continue;
    const pr = await latestClosingPullRequest(linked.filter((w) => isDone(w, doneWhen)), sources);
    if (!pr?.ref.url) {
      warnings.push(`item ${item.id} is done, but no merged pull request closes its work items (${linked.map((w) => w.ref.display).join(", ")}).`);
      continue;
    }
    finishedBy.set(item.id, pr);
    if (item.pr !== pr.ref.url) {
      changes.push(`item ${item.id}: pr ${item.pr ?? "null"} → ${pr.ref.url}`);
      item.pr = pr.ref.url;
    }
  }

  for (const phase of file.phases) {
    const initiatives = byPhase.get(phase.id)?.filter((i) => i.state !== "cancelled");
    if (!initiatives?.length || !initiatives.every((i) => i.state === "released")) continue;
    const items = file.items.filter((i) => i.phase === phase.id);
    const unfinished = items.filter((i) => i.state !== "done").map((i) => i.id);
    if (unfinished.length) {
      warnings.push(`phase ${phase.id}: ${initiatives.map((i) => i.ref.display).join(", ")} released, but these roadmap items are not done: ${unfinished.join(", ")}.`);
      continue;
    }
    const last = latest(items.map((i) => finishedBy.get(i.id)).filter((p): p is PullRequestInfo => !!p));
    if (!last?.ref.url) {
      warnings.push(`phase ${phase.id}: every item is done, but none was finished by a pull request Kworum knows of.`);
      continue;
    }
    if (phase.closed !== last.ref.url) {
      changes.push(`phase ${phase.id}: closed ${phase.closed ?? "null"} → ${last.ref.url}`);
      phase.closed = last.ref.url;
    }
  }

  if (!changes.length) return { text, changed: false, changes, warnings };
  if ("updated" in file) file.updated = opts.today;
  return { text: formatJson(file) + "\n", changed: true, changes, warnings };
}

async function latestClosingPullRequest(items: WorkItem[], sources: RoadmapSources): Promise<PullRequestInfo | undefined> {
  const merged: PullRequestInfo[] = [];
  for (const item of items) {
    const prs = await sources.pullRequestsFor(item);
    merged.push(...prs.filter((p) => p.state === "merged" && p.workItems.some((w) => w.id === item.ref.id)));
  }
  return latest(merged);
}

function latest(prs: PullRequestInfo[]): PullRequestInfo | undefined {
  return [...prs].sort((a, b) => (a.mergedAt ?? "").localeCompare(b.mergedAt ?? "") || Number(a.ref.id) - Number(b.ref.id)).at(-1);
}

/**
 * JSON with two-space indentation and arrays of plain values on one line (`["a", "b"]`), the
 * layout people tend to write by hand, so an export changes only the lines whose values change.
 */
export function formatJson(value: unknown, indent = ""): string {
  if (Array.isArray(value)) {
    if (value.every((v) => v === null || typeof v !== "object")) return `[${value.map((v) => JSON.stringify(v)).join(", ")}]`;
    const inner = indent + "  ";
    return `[\n${value.map((v) => inner + formatJson(v, inner)).join(",\n")}\n${indent}]`;
  }
  if (value && typeof value === "object") {
    const entries = Object.entries(value).filter(([, v]) => v !== undefined);
    if (!entries.length) return "{}";
    const inner = indent + "  ";
    return `{\n${entries.map(([k, v]) => `${inner}${JSON.stringify(k)}: ${formatJson(v, inner)}`).join(",\n")}\n${indent}}`;
  }
  return JSON.stringify(value);
}
