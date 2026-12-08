/**
 * The gate guard: decides whether a shell command an agent is about to run would go around the
 * SDLC. Claude Code runs it before every Bash command (`kw hook pre-tool-use`).
 *
 * It refuses:
 * - committing on, or pushing to, the default branch (work arrives through pull requests);
 * - committing or pushing on a work item's branch unless the item is in development or review
 *   (code is written only for accepted work);
 * - merging a pull request (`gh pr merge`): merging is the reviewers' decision;
 * - changing issues or labels with `gh` when the tracker is GitHub: work items change only
 *   through the kw tools, so the gates and the audit trail apply.
 *
 * It lets anything it cannot judge through (an unknown branch, an unreadable item): it is a
 * guard rail for agents, not the enforcement point. The gates themselves live in the service.
 */
import { WORK_ITEM_TYPES, type Backend, type State } from "./types.js";

export interface GuardContext {
  /** The current branch, or null when unknown (detached HEAD, not a repository). */
  branch: string | null;
  defaultBranch: string;
  /** The work item branch pattern, e.g. "feature/issue-{id}-{slug}". */
  branchPattern: string;
  trackerBackend: Backend;
  /** A work item's display reference and state, or null if it cannot be read. */
  itemState(id: string): Promise<{ display: string; state: State } | null>;
}

export interface GuardDecision {
  allow: boolean;
  reason?: string;
}

const ALLOW: GuardDecision = { allow: true };
const CODE_STATES: readonly State[] = ["development", "review"];
const GH_ISSUE_WRITES = /^gh\s+(issue\s+(create|edit|close|reopen|delete|transfer|lock|unlock|pin|unpin)|label\s+(create|edit|delete|clone))\b/;
const GH_PR_MERGE = /^gh\s+pr\s+merge\b/;
// git, optionally with -C <dir> / -c <k=v> options, then commit or push.
const GIT = /^git((?:\s+-[Cc]\s+\S+)*)\s+(commit|push)\b(.*)$/s;

/** The simple commands of a shell command line: split on && || ; | and newlines. */
export function commandSegments(command: string): string[] {
  return command
    .split(/&&|\|\||[;|\n]/)
    .map((s) => s.trim().replace(/^[({]\s*/, "").replace(/^(\w+=\S*\s+)+/, "").trim())
    .filter(Boolean);
}

/**
 * The work item id in a branch name, if the branch follows the pattern. `{type}` matches a work
 * item type only, so another branch with a number in it (a design's, `design/12-…`) is not
 * taken for an item's.
 */
export function itemIdFromBranch(branch: string, pattern: string): string | null {
  const parts = pattern.split(/(\{id\}|\{slug\}|\{type\})/);
  if (!parts.includes("{id}")) return null;
  const source = parts
    .map((p) => (p === "{id}" ? "([0-9]+)" : p === "{slug}" ? "[a-z0-9-]+" : p === "{type}" ? `(?:${WORK_ITEM_TYPES.join("|")})` : p.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")))
    .join("");
  return new RegExp(`^${source}$`).exec(branch)?.[1] ?? null;
}

/** The branches a `git push` argument list targets (null means "the current branch"). */
export function pushTargets(args: string): (string | null)[] {
  const words = args.trim().split(/\s+/).filter(Boolean);
  const positional: string[] = [];
  for (let i = 0; i < words.length; i++) {
    const w = words[i]!;
    if (w === "-o" || w === "--push-option" || w === "--repo" || w === "--receive-pack" || w === "--exec") i++;
    else if (!w.startsWith("-")) positional.push(w.replace(/^["']|["']$/g, ""));
  }
  const refspecs = positional.slice(1); // the first is the remote
  if (!refspecs.length) return [null];
  return refspecs.map((spec) => {
    const dst = (spec.includes(":") ? spec.slice(spec.indexOf(":") + 1) : spec).replace(/^\+/, "").replace(/^refs\/heads\//, "");
    return dst === "HEAD" || dst === "" ? null : dst;
  });
}

export async function guardCommand(command: string, ctx: GuardContext): Promise<GuardDecision> {
  for (const segment of commandSegments(command)) {
    const decision = await guardSegment(segment, ctx);
    if (!decision.allow) return decision;
  }
  return ALLOW;
}

async function guardSegment(segment: string, ctx: GuardContext): Promise<GuardDecision> {
  if (GH_PR_MERGE.test(segment)) {
    return { allow: false, reason: "Merging a pull request is the reviewers' decision: ask a person to merge it." };
  }
  if (ctx.trackerBackend === "github" && GH_ISSUE_WRITES.test(segment)) {
    return {
      allow: false,
      reason:
        "Work items change only through the kw tools (kw_create_work_item, kw_update_work_item, kw_transition, kw_assign), so the gates and the audit trail apply. Comments are fine: use kw_comment.",
    };
  }

  const git = GIT.exec(segment);
  // With -C the command runs in another repository, whose branch we do not know.
  if (!git || git[1]!.includes("-C")) return ALLOW;
  const [, , verb, rest] = git;
  const branch = ctx.branch;

  if (verb === "commit" && branch === ctx.defaultBranch) {
    return {
      allow: false,
      reason: `Never commit to ${ctx.defaultBranch}. Work on a branch (kw_branch_name gives a work item's) and open a pull request.`,
    };
  }
  const targets = verb === "push" ? pushTargets(rest ?? "").map((t) => t ?? branch) : [branch];
  if (verb === "push" && targets.includes(ctx.defaultBranch)) {
    return { allow: false, reason: `Never push to ${ctx.defaultBranch}: changes arrive there through reviewed pull requests.` };
  }

  for (const target of new Set(targets)) {
    const id = target ? itemIdFromBranch(target, ctx.branchPattern) : null;
    if (!id) continue;
    const item = await ctx.itemState(id);
    if (!item || CODE_STATES.includes(item.state)) continue;
    const next =
      item.state === "intake" || item.state === "ready" || item.state === "design"
        ? "Code is written only for accepted work: accept it first (/kw:review-queue, or kw_transition accept)."
        : item.state === "testing" || item.state === "uat"
          ? "Its pull request is merged. A fix goes in a defect under it (kw_create_work_item), on its own branch."
          : "It is finished. New work needs a new work item.";
    return { allow: false, reason: `${item.display} is in ${item.state}, not development. ${next}` };
  }
  return ALLOW;
}
