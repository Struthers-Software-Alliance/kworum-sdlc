/** Named preconditions referenced from gates.yml `requires:` lists. */
import type { DocumentSchemas } from "./config.js";
import { documentPath, lintDocument } from "./documents.js";
import { manualTestSteps, parseTestRuns, runShortfalls } from "./testing.js";
import type { PullRequestInfo, SdlcEvent, State, WorkItem, WorkItemComment, WorkItemRef } from "./types.js";
import { FLAGS } from "./types.js";

export interface CheckContext {
  comment?: string;
  /** The item's state, owner and flag history, oldest first. */
  history?: SdlcEvent[];
  getItem(ref: WorkItemRef): Promise<WorkItem>;
  /** The item's comments, oldest first. */
  comments?(ref: WorkItemRef): Promise<WorkItemComment[]>;
  pullRequestsFor?(ref: WorkItemRef): Promise<PullRequestInfo[]>;
  /** Children of an item (items whose parent it is). */
  childrenOf?(ref: WorkItemRef): Promise<WorkItem[]>;
  /** A file on the default branch (merged, so reviewed), or null. */
  readFile?(path: string): Promise<string | null>;
  documents?: DocumentSchemas;
}

/** Returns null when the check passes, otherwise a reason a person can act on. */
export type Check = (item: WorkItem | DraftLike, ctx: CheckContext) => Promise<string | null>;

/** Creation-time checks see a draft-like shape (no ref/state yet). */
export interface DraftLike {
  type: WorkItem["type"];
  acceptanceCriteria: WorkItem["acceptanceCriteria"];
  definitionOfDone: WorkItem["definitionOfDone"];
  flags: WorkItem["flags"];
  links: WorkItem["links"];
  references?: WorkItem["references"];
  ref?: WorkItemRef;
}

/** States at or beyond development; a dependency here no longer blocks acceptance. */
const DEPENDENCY_SATISFIED: ReadonlySet<State> = new Set([
  "development",
  "review",
  "testing",
  "uat",
  "released",
  "cancelled",
]);

const CHECKS: Record<string, Check> = {
  "criteria-or-dod": async (item) => {
    if (item.type === "task") {
      return item.definitionOfDone.length ? null : "A task needs a Definition of Done checklist.";
    }
    if (item.type === "initiative") return null;
    return item.acceptanceCriteria.length ? null : "Acceptance criteria are required (Given/When/Then).";
  },

  "no-needs-clarification": async (item) =>
    item.flags.includes("needs-clarification")
      ? "The item is flagged needs-clarification: the product owner must resolve it first."
      : null,

  "not-blocked": async (item) => (item.flags.includes("blocked") ? "The item is flagged blocked." : null),

  "dependencies-ready": async (item, ctx) => {
    const deps = item.links.filter((l) => l.kind === "blocked-by");
    const waiting: string[] = [];
    for (const d of deps) {
      const dep = await ctx.getItem(d.ref);
      if (!DEPENDENCY_SATISFIED.has(dep.state)) waiting.push(`${dep.ref.display} (${dep.state})`);
    }
    return waiting.length ? `Blocked by items not yet in development: ${waiting.join(", ")}.` : null;
  },

  "comment-required": async (_item, ctx) =>
    ctx.comment?.trim() ? null : "A comment is required for this transition (say why).",

  "has-linked-pr": async (item, ctx) => {
    if (!item.ref) return "The item has no reference yet.";
    if (!ctx.pullRequestsFor) return "No repository provider is configured to find pull requests.";
    const prs = await ctx.pullRequestsFor(item.ref);
    return prs.some((p) => p.state !== "closed") ? null : "No open or merged pull request references this item.";
  },

  "has-parent": async (item) =>
    item.links.some((l) => l.kind === "parent") ? null : "A parent item link is required.",

  // Work under an initiative starts only once the initiative's architecture is approved.
  "parent-started": async (item, ctx) => {
    const link = item.links.find((l) => l.kind === "parent");
    if (!link) return null;
    const parent = await ctx.getItem(link.ref);
    if (parent.type !== "initiative" || PARENT_STARTED.has(parent.state)) return null;
    const why =
      parent.state === "intake"
        ? "its Initiative Summary is not complete yet (summary-complete)"
        : parent.state === "design"
          ? "its architecture is not approved yet (approve-architecture)"
          : `it is ${parent.state}`;
    return `The parent initiative ${parent.ref.display} has not started delivery: ${why}.`;
  },

  "children-done": async (item, ctx) => {
    if (!item.ref) return "The item has no reference yet.";
    if (!ctx.childrenOf) return "Cannot list the item's children.";
    const children = await ctx.childrenOf(item.ref);
    if (!children.length) return "There are no work items under this initiative.";
    const open = children.filter((c) => c.state !== "released" && c.state !== "cancelled");
    return open.length
      ? `${open.length} work item(s) are not released or cancelled: ${open.slice(0, 10).map((c) => `${c.ref.display} (${c.state})`).join(", ")}${open.length > 10 ? ", …" : ""}.`
      : null;
  },

  "test-run-passed": testRunPassed,

  /** The validation report is merged and has every section (an automated-testing lane, ADR-013). */
  "validation-report-complete": async (item, ctx) => {
    const path = documentPath(item.references ?? [], "validation-report");
    if (!path) return "No validation report is linked: the item's references need its work record folder (docs/sdlc/work/<id>/).";
    if (!ctx.readFile) return `Cannot read ${path}: no repository provider is configured.`;
    const report = await ctx.readFile(path);
    if (report === null) return `The validation report (${path}) is not on the default branch.`;
    if (!ctx.documents) return "The document schemas are not loaded.";
    const lint = lintDocument(report, "validation-report", ctx.documents);
    return lint.ok ? null : `The validation report (${path}) is incomplete: ${lint.errors.join("; ")}.`;
  },
};

/**
 * `test-run-passed`: since the item last entered testing, a test run recorded a pass for every
 * step of the Manual Test Script in its merged validation report (ADR-006).
 */
async function testRunPassed(item: WorkItem | DraftLike, ctx: CheckContext): Promise<string | null> {
  if (!item.ref) return "The item has no reference yet.";
  const path = documentPath(item.references ?? [], "validation-report");
  if (!path) {
    return "No validation report is linked, so there is no manual test script to test against: the item's references need its work record folder (docs/sdlc/work/<id>/).";
  }
  if (!ctx.readFile) return `Cannot read ${path}: no repository provider is configured.`;
  const report = await ctx.readFile(path);
  if (report === null) return `The validation report (${path}) is not on the default branch: its pull request must be merged first.`;
  const steps = manualTestSteps(report);
  if (!steps.length) return `The validation report (${path}) has no numbered steps under "## Manual Test Script".`;
  if (!ctx.comments) return "Cannot read the item's comments to find its test runs.";

  let since = "";
  for (const e of ctx.history ?? []) if (e.kind === "state-changed" && e.to === "testing") since = e.at;
  const runs = parseTestRuns(await ctx.comments(item.ref)).filter((r) => r.at >= since);
  const last = runs.at(-1);
  if (!last) return `No test run has been recorded since the item entered testing: record the results of steps ${steps.join(", ")}.`;
  const short = runShortfalls(last, steps);
  return short.length ? `The last test run (by ${last.by ? `@${last.by}` : "unknown"}, ${last.at}) did not pass: ${short.join("; ")}.` : null;
}

/** Initiative states in which work under it may be accepted. */
const PARENT_STARTED: ReadonlySet<State> = new Set(["development", "review", "testing", "uat", "released"]);

/** `document:<type>`: the stage document is merged on the default branch and complete. */
function documentCheck(type: string): Check {
  return async (item, ctx) => {
    const title = ctx.documents?.[type]?.title ?? type;
    const path = documentPath(item.references ?? [], type);
    if (!path) {
      return `No ${title} is linked: add the document's path, or the folder that holds ${type}.md, to the item's references.`;
    }
    if (!ctx.readFile) return `Cannot read ${path}: no repository provider is configured.`;
    const text = await ctx.readFile(path);
    if (text === null) {
      return `The ${title} (${path}) is not on the default branch yet: merge its pull request first (that review is its approval).`;
    }
    if (!ctx.documents) return null;
    const lint = lintDocument(text, type, ctx.documents);
    return lint.ok ? null : `The ${title} (${path}) is incomplete: ${lint.errors.join(" ")}`;
  };
}

export function getCheck(name: string): Check {
  const known = CHECKS[name];
  if (known) return known;
  const doc = /^document:([a-z0-9-]+)$/.exec(name)?.[1];
  if (doc) return documentCheck(doc);
  const flag = /^flag:(.+)$/.exec(name)?.[1];
  if (flag && (FLAGS as readonly string[]).includes(flag)) {
    return async (item) => (item.flags.includes(flag as never) ? null : `The item must carry the ${flag} flag.`);
  }
  throw new Error(`Unknown precondition "${name}" in gates.yml`);
}

export function knownChecks(): string[] {
  return [...Object.keys(CHECKS), "flag:<flag>", "document:<type>"];
}
