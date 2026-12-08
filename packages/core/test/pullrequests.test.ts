/**
 * pr-validate (ADR-008): a pull request delivers accepted work, with its validation report,
 * approved by someone other than its author. alice (product-owner, engineer), bob (engineer).
 */
import { beforeEach, describe, expect, it } from "vitest";
import {
  GateEngine,
  RoleDirectory,
  SdlcService,
  branchMatches,
  designOf,
  initiativeOf,
  loadDocumentSchemas,
  loadGatesConfig,
  parseRepoConfig,
  renderPullRequestValidation,
  type PullRequestRef,
  type WorkItemRef,
} from "@kworum-sdlc/core";
import { MemoryProvider } from "@kworum-sdlc/provider-memory";

const config = parseRepoConfig({
  tracker: { backend: "memory" },
  roles: { "product-owner": ["alice"], engineer: ["alice", "bob"] },
  policy: { prValidate: { exempt: ["chore/*"] } },
});

let mem: MemoryProvider;
/** The pull request's own files (its checkout). */
let files: Record<string, string>;

beforeEach(() => {
  mem = new MemoryProvider({ currentUser: { login: "alice" } });
  files = {};
});

function as(login: string): SdlcService {
  mem.setCurrentUser({ login });
  return new SdlcService({
    tracker: mem,
    repo: mem,
    gates: new GateEngine(loadGatesConfig()),
    roles: new RoleDirectory(config.roles, mem),
    documents: loadDocumentSchemas(),
    repoConfig: config,
  });
}

const readFile = async (path: string) => files[path] ?? null;

const REPORT = [
  "# Validation Report",
  "## Summary",
  "Reminders are sent.",
  "## Acceptance Criteria",
  "| Criterion | Proven by |\n|---|---|\n| AC-1 | reminder.test.ts |",
  "## Automated Tests",
  "All pass.",
  "## Functional Validation",
  "Checked in the browser.",
  "## Manual Test Script",
  "| Step | Criterion | Action | Expected result |\n|---|---|---|---|\n| 1 | AC-1 | Wait 24h | A reminder arrives |\n| 2 | AC-1 | Open it | The form opens |",
  "## Code Review",
  "No findings.",
  "## Documentation",
  "No documentation affected.",
  "## Discrepancies and Decisions",
  "None.",
].join("\n\n");

const DESIGN = [
  "# Design",
  "## Summary",
  "AC-1: the reminder email.",
  "## User Flow",
  "1. Open the email.",
  "## Screens",
  "### Email",
  "The reminder.",
  "## States and Errors",
  "None identified.",
  "## Accessibility",
  "A plain text alternative.",
  "## Open Questions",
  "None identified.",
].join("\n\n");

async function feature(state: "intake" | "development" = "development"): Promise<WorkItemRef> {
  const alice = as("alice");
  const { ref } = await alice.create({
    type: "feature",
    title: "Reminder before progress expires",
    summary: "Respondents get a reminder.",
    acceptanceCriteria: [{ id: "AC-1", text: "Given unfinished progress, when 24h remain, then a reminder is sent." }],
  });
  await alice.update(ref, { references: [`docs/sdlc/work/${ref.id}/`] });
  if (state === "development") {
    await alice.transition(ref, "mark-ready");
    await as("bob").transition(ref, "accept");
  }
  return ref;
}

async function openPr(branch: string, body: string, closes: WorkItemRef[] = []): Promise<PullRequestRef> {
  await mem.createBranch(branch);
  return mem.openPullRequest({ branch, title: "Change", body, closes });
}

describe("pull request validation", () => {
  it("passes accepted work with a complete report, approved by someone else", async () => {
    const ref = await feature();
    files[`docs/sdlc/work/${ref.id}/validation-report.md`] = REPORT;
    as("bob");
    const pr = await openPr("feature/issue-1-reminder", `Closes #${ref.id}`, [ref]);
    mem.approvePullRequest(pr, [{ login: "alice" }]);

    const v = await as("bob").validatePullRequest(pr, { readFile });
    expect(v).toMatchObject({ kind: "work", passed: true });
    expect(v.checks.map((c) => [c.name, c.passed])).toEqual([
      [`${ref.display} accepted`, true],
      [`${ref.display} validation report`, true],
      ["independent approval", true],
    ]);
    expect(renderPullRequestValidation(v)).toContain("passed");
  });

  it("refuses work nobody accepted, and work already merged", async () => {
    const waiting = await feature("intake");
    const pr = await openPr("feature/issue-1-early", "", [waiting]);
    const v = await as("alice").validatePullRequest(pr, { readFile });
    expect(v.passed).toBe(false);
    expect(v.checks[0]!.detail).toContain("nobody has accepted it");
    expect(v.checks[0]!.detail).toContain(`kw transition ${waiting.display} accept`);

    const done = await feature();
    await mem.setState(done, "testing");
    const late = await openPr("feature/issue-2-late", "", [done]);
    expect((await as("alice").validatePullRequest(late, { readFile })).checks[0]!.detail).toContain("A fix goes in a defect under it");
  });

  it("refuses a missing or incomplete report, and a script with no steps", async () => {
    const ref = await feature();
    const path = `docs/sdlc/work/${ref.id}/validation-report.md`;
    const pr = await openPr("feature/issue-1-reminder", "", [ref]);
    const report = async () => (await as("bob").validatePullRequest(pr, { readFile })).checks[1]!;

    expect((await report()).detail).toContain("is not in this pull request");
    files[path] = REPORT.replace("## Code Review\n\nNo findings.\n\n", "");
    expect((await report()).detail).toMatch(/Code Review/);
    files[path] = REPORT.replace(/\| 1 \|.*\n\| 2 \|.*/, "To do.");
    expect((await report()).detail).toContain("no numbered steps");
  });

  it("wants an approval from someone other than the author", async () => {
    const ref = await feature();
    files[`docs/sdlc/work/${ref.id}/validation-report.md`] = REPORT;
    as("bob");
    const pr = await openPr("feature/issue-1-reminder", "", [ref]);
    mem.approvePullRequest(pr, [{ login: "bob" }]);
    const v = await as("bob").validatePullRequest(pr, { readFile });
    expect(v.passed).toBe(false);
    expect(v.checks.at(-1)!.detail).toBe("Waiting for an approving review from someone other than the author (@bob).");
  });

  it("checks a stage document's pull request against its initiative", async () => {
    const { ref } = await as("alice").create({ type: "initiative", title: "Reminders", summary: "Remind people." });
    const pr = await openPr("docs/reminders-summary", `Overview.\n\nInitiative: ${ref.display}`);
    mem.approvePullRequest(pr, [{ login: "bob" }]);
    expect(await as("alice").validatePullRequest(pr, { readFile })).toMatchObject({ kind: "stage-document", passed: true });

    const wrong = await openPr("docs/wrong", "Initiative: #999");
    const v = await as("alice").validatePullRequest(wrong, { readFile });
    expect(v.checks[0]).toMatchObject({ passed: false, detail: '"Initiative: #999" does not name an initiative.' });
  });

  it("checks a design's pull request: its item in design, its design complete, approved by someone else", async () => {
    const ref = await feature("intake");
    await as("alice").transition(ref, "mark-ready");
    const path = `docs/sdlc/work/${ref.id}/design.md`;
    const pr = await openPr(`design/${ref.id}-reminder`, `The reminder email.\n\nDesign: ${ref.display}`);
    mem.approvePullRequest(pr, [{ login: "bob" }]);

    const early = await as("alice").validatePullRequest(pr, { readFile });
    expect(early).toMatchObject({ kind: "design", passed: false });
    expect(early.checks.map((c) => c.detail)).toEqual([
      `${ref.display} is in \`ready\`, not \`design\`: a design is reviewed while its item is in design (the product owner's \`request-design\` puts it there).`,
      `\`${path}\` is not in this pull request: \`/kw:design\` writes it.`,
      "Approved by @bob.",
    ]);

    await as("alice").transition(ref, "request-design");
    files[path] = DESIGN.replace("## Accessibility\n\nA plain text alternative.\n\n", "");
    expect((await as("alice").validatePullRequest(pr, { readFile })).checks[1]!.detail).toMatch(/Accessibility/);
    files[path] = DESIGN;
    expect(await as("alice").validatePullRequest(pr, { readFile })).toMatchObject({ kind: "design", passed: true });

    const wrong = await openPr("design/999-x", "Design: #999");
    expect((await as("alice").validatePullRequest(wrong, { readFile })).checks[0]).toMatchObject({
      passed: false,
      detail: '"Design: #999" does not name a feature or bug.',
    });
  });

  it("hands a designed item back only once its design is merged", async () => {
    const ref = await feature("intake");
    await as("alice").transition(ref, "mark-ready");
    await as("alice").transition(ref, "request-design");
    const path = `docs/sdlc/work/${ref.id}/design.md`;
    expect((await as("alice").evaluate(ref, "design-complete")).reasons).toEqual([
      `The Design (${path}) is not on the default branch yet: merge its pull request first (that review is its approval).`,
    ]);
    mem.setFile(path, DESIGN);
    const { item } = await as("alice").transition(ref, "design-complete");
    expect(item).toMatchObject({ state: "ready", owner: null });
  });

  it("reads the item a design's pull request names", () => {
    expect(designOf("The flow.\n\nDesign: #3\n")).toBe("#3");
    expect(designOf("Designed by the team.")).toBeNull();
  });

  it("refuses a pull request with no work item, and skips exempt branches", async () => {
    const pr = await openPr("fix-ci", "Fix the build");
    const v = await as("alice").validatePullRequest(pr, { readFile });
    expect(v).toMatchObject({ kind: "unlinked", passed: false });
    expect(v.checks[0]!.detail).toContain("/kw:create-task");

    for (const branch of ["kworum/adopt", "dependabot/npm/zod-4", "chore/tidy"]) {
      const exempt = await openPr(branch, "");
      expect(await as("alice").validatePullRequest(exempt, { readFile }), branch).toMatchObject({ kind: "exempt", passed: true });
    }
  });

  it("matches branches and finds the initiative line", () => {
    expect(branchMatches("kworum/*", "kworum/roadmap")).toBe(true);
    expect(branchMatches("dependabot/*", "dependabot/npm/a.b")).toBe(true);
    expect(branchMatches("release-1.*", "release-10")).toBe(false);
    expect(initiativeOf("Overview\n\nInitiative: #12\n")).toBe("#12");
    expect(initiativeOf("No initiative here")).toBeNull();
  });
});

describe("after the merge", () => {
  it("has nothing to check once a pull request is merged or closed", async () => {
    const pr = await openPr("fix-ci", "Fix the build");
    mem.mergePullRequest(pr);
    expect(await as("alice").validatePullRequest(pr, { readFile })).toMatchObject({
      kind: "exempt",
      passed: true,
      checks: [{ name: "merged", detail: `${pr.display} is merged: there is nothing left to check.` }],
    });
  });
});

describe("reviewing a pull request", () => {
  /** bob accepted the feature, opened its pull request and submitted it for review. */
  async function inReview() {
    const ref = await feature();
    const branch = `feature/issue-${ref.id}-reminder`;
    const pr = await openPr(branch, "Sends the reminder.", [ref]);
    await as("bob").transition(ref, "submit-for-review");
    return { ref, pr, branch, report: `docs/sdlc/work/${ref.id}/validation-report.md` };
  }

  it("queues work in review for everyone but its author, until they approve", async () => {
    const { pr, branch, report } = await inReview();
    expect(await as("bob").reviewQueue()).toEqual([]);
    const queue = await as("alice").reviewQueue();
    expect(queue.map((e) => [e.pullRequest.ref.id, e.item.state])).toEqual([[pr.id, "review"]]);

    mem.setFile(report, REPORT, branch);
    await as("alice").reviewPullRequest(pr.id, { verdict: "approve", body: "Checked AC-1 against reminder.test.ts." });
    expect(await as("alice").reviewQueue()).toEqual([]);
  });

  it("validates the pull request against the files on its own branch", async () => {
    const { pr, branch, report } = await inReview();
    const before = await as("alice").pullRequestView(`#${pr.id}`);
    expect(before.pullRequest).toMatchObject({ branch, base: "main", author: { login: "bob" } });
    expect(before.validation.checks.find((c) => c.name.endsWith("validation report"))).toMatchObject({ passed: false });

    mem.setFile(report, REPORT, branch);
    // the default branch does not have it: only the pull request does
    expect(await mem.readFile(report)).toBeNull();
    const after = await as("alice").pullRequestView(pr.id);
    expect(after.validation.checks.filter((c) => !c.passed).map((c) => c.name)).toEqual(["independent approval"]);
  });

  it("refuses a review of one's own pull request, and approval before it validates", async () => {
    const { pr, branch, report } = await inReview();
    await expect(as("bob").reviewPullRequest(pr.id, { verdict: "approve", body: "Looks good." })).rejects.toThrow(/bob's own pull request: someone other than its author/);
    await expect(as("alice").reviewPullRequest(pr.id, { verdict: "approve", body: "Looks good." })).rejects.toThrow(
      /does not pass pr-validate yet \(#\d+ validation report: .*is not in this pull request.*\)\. Request changes instead/,
    );
    await expect(as("alice").reviewPullRequest(pr.id, { verdict: "comment", body: "  " })).rejects.toThrow(/needs a summary/);

    await as("alice").reviewPullRequest(pr.id, { verdict: "request-changes", body: "The validation report is missing." });
    expect((await mem.pullRequest(pr)).approvals).toEqual([]);

    mem.setFile(report, REPORT, branch);
    const r = await as("alice").reviewPullRequest(pr.id, { verdict: "approve", body: "AC-1 is built and tested." });
    expect(r).toMatchObject({ verdict: "approve", workItems: [expect.objectContaining({ id: "1" })] });
    expect(mem.reviewsOf(pr).map((x) => [x.author, x.verdict])).toEqual([
      ["alice", "request-changes"],
      ["alice", "approve"],
    ]);
    expect((await as("alice").pullRequestView(pr.id)).validation.passed).toBe(true);
  });

  it("refuses a review of a merged pull request, and by someone with no SDLC role", async () => {
    const { pr } = await inReview();
    await expect(as("mallory").reviewPullRequest(pr.id, { verdict: "comment", body: "Hi." })).rejects.toThrow(/needs an SDLC role; mallory has none/);
    mem.mergePullRequest(pr, [{ login: "alice" }]);
    await expect(as("alice").reviewPullRequest(pr.id, { verdict: "comment", body: "Late note." })).rejects.toThrow(/is merged: only an open pull request/);
    await expect(as("alice").pullRequestView("twelve")).rejects.toThrow(/Not a pull request number/);
  });
});
