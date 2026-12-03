/** Named preconditions referenced from gates.yml `requires:` lists. */
import type { PullRequestInfo, State, WorkItem, WorkItemRef } from "./types.js";
import { FLAGS } from "./types.js";

export interface CheckContext {
  comment?: string;
  getItem(ref: WorkItemRef): Promise<WorkItem>;
  pullRequestsFor?(ref: WorkItemRef): Promise<PullRequestInfo[]>;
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
};

export function getCheck(name: string): Check {
  const known = CHECKS[name];
  if (known) return known;
  const flag = /^flag:(.+)$/.exec(name)?.[1];
  if (flag && (FLAGS as readonly string[]).includes(flag)) {
    return async (item) => (item.flags.includes(flag as never) ? null : `The item must carry the ${flag} flag.`);
  }
  throw new Error(`Unknown precondition "${name}" in gates.yml`);
}

export function knownChecks(): string[] {
  return [...Object.keys(CHECKS), "flag:<flag>"];
}
