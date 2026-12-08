/**
 * Pull request validation (ADR-008): a pull request delivers accepted work, carries the work's
 * validation report, and is approved by someone other than its author. Pure helpers; the checks
 * themselves are SdlcService.validatePullRequest.
 */
import type { PullRequestInfo, PullRequestRef } from "./types.js";
import { sameLogin } from "./roles.js";

export interface PullRequestCheck {
  name: string;
  passed: boolean;
  detail: string;
}

export interface PullRequestValidation {
  pullRequest: PullRequestRef;
  /**
   * work: it closes work items. stage-document: it carries an initiative's stage document
   * (`Initiative: <ref>` in its body). design: an item's design (`Design: <ref>`). exempt: its
   * branch is not checked. unlinked: none of these.
   */
  kind: "work" | "stage-document" | "design" | "exempt" | "unlinked";
  passed: boolean;
  checks: PullRequestCheck[];
}

/** Branches never checked: the SDLC's own automation, and dependency bots. */
export const DEFAULT_PR_EXEMPT = ["kworum/*", "dependabot/*", "renovate/*"];

/** `*` matches anything, `/` included. */
export function branchMatches(glob: string, branch: string): boolean {
  const re = new RegExp(`^${glob.split("*").map((p) => p.replace(/[.+?^${}()|[\]\\]/g, "\\$&")).join(".*")}$`);
  return re.test(branch);
}

/** The initiative a stage-document pull request names (`Initiative: #12`), or null. */
export function initiativeOf(body: string | undefined): string | null {
  return /^\s*Initiative:\s*(\S+)/m.exec(body ?? "")?.[1] ?? null;
}

/** The item a design's pull request names (`Design: #12`), or null. */
export function designOf(body: string | undefined): string | null {
  return /^\s*Design:\s*(\S+)/m.exec(body ?? "")?.[1] ?? null;
}

/** Someone other than the author approved it. */
export function independentApproval(pr: Pick<PullRequestInfo, "author" | "approvals">): PullRequestCheck {
  const others = pr.approvals.filter((a) => !sameLogin(a.login, pr.author?.login));
  return others.length
    ? { name: "independent approval", passed: true, detail: `Approved by ${others.map((a) => `@${a.login}`).join(", ")}.` }
    : {
        name: "independent approval",
        passed: false,
        detail: `Waiting for an approving review from someone other than the author${pr.author ? ` (@${pr.author.login})` : ""}.`,
      };
}

/** The result as markdown, for a CI job summary or a terminal. */
export function renderPullRequestValidation(v: PullRequestValidation): string {
  const head = `### SDLC pull request check: ${v.pullRequest.display} ${v.passed ? "passed" : "failed"}`;
  return [head, "", ...v.checks.map((c) => `- ${c.passed ? "✅" : "❌"} **${c.name}:** ${c.detail}`)].join("\n");
}
