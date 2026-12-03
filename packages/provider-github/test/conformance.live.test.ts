/**
 * Live conformance against a real GitHub sandbox repository. Opt-in, because it creates issues:
 *
 *   KWORUM_GITHUB_SANDBOX=owner/repo npx vitest run packages/provider-github/test/conformance.live.test.ts
 *
 * Use a throwaway repository you own. Created issues are titled "[kworum-conformance] …".
 */
import { describe, it } from "vitest";
import { trackerConformance } from "@kworum-sdlc/conformance";
import { GitHubProvider } from "@kworum-sdlc/provider-github";

const sandbox = process.env.KWORUM_GITHUB_SANDBOX;

if (sandbox) {
  const [owner, repo] = sandbox.split("/");
  if (!owner || !repo) throw new Error("KWORUM_GITHUB_SANDBOX must be owner/repo");
  trackerConformance(
    `github live (${sandbox})`,
    async () => {
      const tracker = new GitHubProvider({ owner, repo });
      return { tracker, assignee: await tracker.currentUser() };
    },
    { timeout: 120_000, titlePrefix: "[kworum-conformance]", consistencyWindowMs: 60_000 },
  );
} else {
  describe.skip("github live conformance (set KWORUM_GITHUB_SANDBOX=owner/repo to run)", () => {
    it("skipped", () => {});
  });
}
