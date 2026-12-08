/**
 * Regressions (a bug linked to the released item whose behaviour it breaks) and the compliance
 * export (`kw audit`): every change released in a period, traced to its requirement, approvals,
 * test runs and validation report. Team: alice (product owner, engineer), bob (engineer), carol
 * (tester).
 */
import { beforeEach, describe, expect, it } from "vitest";
import {
  GateEngine,
  RoleDirectory,
  SdlcError,
  SdlcService,
  loadDocumentSchemas,
  loadGatesConfig,
  parseRepoConfig,
  renderCompliance,
  renderDashboard,
  type WorkItemRef,
} from "@kworum-sdlc/core";
import { MemoryProvider } from "@kworum-sdlc/provider-memory";

const DAY = 86_400_000;
const config = parseRepoConfig({
  tracker: { backend: "memory" },
  repo: { backend: "memory" },
  roles: { "product-owner": ["alice"], engineer: ["alice", "bob"], tester: ["carol"] },
});
const REPORT = `# Validation Report

## Summary
Exports answers.

## Acceptance Criteria
- AC-1: met.

## Automated Tests
- One test.

## Functional Validation
Tried it.

## Manual Test Script
1. Export a form's answers. Expected: a CSV file.

## Code Review
No blockers.

## Documentation
Updated.

## Discrepancies and Decisions
None identified.
`;

let t = 0;
let mem: MemoryProvider;
let prs = 0;
beforeEach(() => {
  t = Date.parse("2026-11-02T09:00:00Z");
  prs = 0;
  mem = new MemoryProvider({ currentUser: { login: "alice" }, now: () => new Date(t).toISOString() });
});
const as = (login: string) => {
  mem.setCurrentUser({ login });
  return new SdlcService({ tracker: mem, repo: mem, gates: new GateEngine(loadGatesConfig()), roles: new RoleDirectory(config.roles, mem), documents: loadDocumentSchemas(), repoConfig: config, now: () => t });
};
const later = (days = 1) => void (t += days * DAY);
async function refused(p: Promise<unknown>): Promise<string[]> {
  try {
    await p;
  } catch (e) {
    if (e instanceof SdlcError) return e.reasons;
    throw e;
  }
  throw new Error("expected a refusal");
}

const feature = async (title: string) =>
  (await as("alice").create({ type: "feature", title, summary: `${title}.`, acceptanceCriteria: [{ id: "AC-1", text: `Given a form, when ${title.toLowerCase()}, then it works.` }] })).ref;

/** Through every gate to UAT passed, a day a step; the pull request approved by `approver`. */
async function delivered(title: string, opts: { approver?: string; engineer?: string } = {}): Promise<{ ref: WorkItemRef; pr: string }> {
  const ref = await feature(title);
  const engineer = opts.engineer ?? "bob";
  await as("alice").transition(ref, "mark-ready");
  later();
  await as(engineer).transition(ref, "accept");
  later();
  await as(engineer).update(ref, { references: [`docs/sdlc/work/${ref.id}/`] });
  mem.setFile(`docs/sdlc/work/${ref.id}/validation-report.md`, REPORT);
  const branch = `feature/issue-${ref.id}-${++prs}`;
  await mem.createBranch(branch);
  const pr = await mem.openPullRequest({ branch, title, body: "…", closes: [ref] });
  await as(engineer).transition(ref, "submit-for-review");
  later();
  mem.mergePullRequest(pr, [{ login: opts.approver ?? "alice" }], new Date(t).toISOString());
  await as("bob").syncPullRequest(pr);
  later();
  await as("carol").recordTestRun(ref, { environment: "staging", version: "abc123", steps: [{ step: 1, result: "pass", observed: "A CSV file." }] });
  await as("carol").transition(ref, "test-pass");
  later();
  await as("alice").transition(ref, "uat-pass");
  return { ref, pr: pr.display };
}

describe("regressions", () => {
  it("links a bug to the released item it breaks, both ways, and counts it on the dashboard", async () => {
    const { ref: shipped } = await delivered("Export answers");
    await as("alice").release("1.0.0");
    later();
    const { ref: bug } = await as("carol").create({
      type: "bug",
      title: "Export drops the last answer",
      summary: "Since 1.0.0.",
      acceptanceCriteria: [{ id: "AC-1", text: "Given three answers, when they are exported, then the file has three rows." }],
      links: [{ kind: "regression-of", ref: shipped }],
    });
    expect((await mem.get(bug)).links).toContainEqual({ kind: "regression-of", ref: shipped });
    expect((await mem.get(shipped)).links).toContainEqual({ kind: "regressed-by", ref: bug });

    const db = await as("alice").dashboard({ now: () => t });
    expect(db.problems).toMatchObject({ bugs: 1, regressions: 1 });
    expect(renderDashboard(db)).toContain("1 after release (bugs, 1 of them regressions of released work)");
  });

  it("records the link from either end, and refuses what is not a regression", async () => {
    const { ref: shipped } = await delivered("Export answers");
    const initiative = (await as("alice").create({ type: "initiative", title: "Exports", summary: "s" })).ref;
    const open = await feature("Import answers");
    const bug = (await as("carol").create({ type: "bug", title: "Broken", summary: "s", acceptanceCriteria: [{ id: "AC-1", text: "Given x, when y, then z." }] })).ref;

    expect(await refused(as("carol").link(bug, "regression-of", shipped))).toEqual([
      `${shipped.display} is in \`uat\`, not released: only released work can regress. A problem found in it now is a defect under it (type defect, parent ${shipped.display}).`,
    ]);
    await as("alice").release("1.0.0");
    // From the released item's end: recorded as the bug's regression-of.
    await as("carol").link(shipped, "regressed-by", bug);
    expect((await mem.get(bug)).links).toContainEqual({ kind: "regression-of", ref: shipped });

    expect(await refused(as("alice").link(open, "regression-of", shipped))).toEqual([
      `A regression is reported as a bug; ${open.display} is a feature. A problem found in work before its release is a defect under that item instead.`,
    ]);
    expect(await refused(as("carol").link(bug, "regression-of", initiative))).toEqual([`${initiative.display} is an initiative: link the released feature or bug whose behaviour broke.`]);
    expect(
      await refused(as("alice").create({ type: "feature", title: "New", summary: "s", links: [{ kind: "regression-of", ref: shipped }, { kind: "regressed-by", ref: bug }] })),
    ).toEqual([
      "A regression is reported as a bug; this is a feature. A problem found in work before its release is a defect under that item instead.",
      "A new item is not regressed by another: link the bug to it instead (the bug's regression-of).",
    ]);
  });
});

describe("the compliance export", () => {
  it("traces each change released in the period to its requirement, approvals, test runs and report", async () => {
    const { ref, pr } = await delivered("Export answers");
    later();
    await as("alice").release("1.0.0");

    const report = await as("alice").audit({ from: "2026-11-01", to: "2026-11-30" });
    expect(report).toMatchObject({ from: "2026-11-01", to: "2026-11-30" });
    expect(report.entries).toHaveLength(1);
    const e = report.entries[0]!;
    expect(e).toMatchObject({
      ref: ref.display,
      type: "feature",
      version: "1.0.0",
      requirement: { criteria: ["AC-1: Given a form, when export answers, then it works."], references: [`docs/sdlc/work/${ref.id}/`] },
      created: { by: "alice" },
      ready: { by: "alice", rule: "mark-ready" },
      accepted: { by: "bob", rule: "accept" },
      pullRequests: [{ ref: pr, author: "bob", approvedBy: ["alice"], state: "merged" }],
      validationReport: { path: `docs/sdlc/work/${ref.id}/validation-report.md`, status: "complete" },
      testRuns: [{ by: "carol", environment: "staging", version: "abc123", pass: 1, fail: 0, blocked: 0 }],
      tested: { by: "carol", rule: "test-pass" },
      uat: { by: "alice", rule: "uat-pass" },
      exceptions: [],
    });

    const md = renderCompliance(report);
    expect(md).toContain("# Compliance audit: 2026-11-01 to 2026-11-30");
    expect(md).toContain("1 change released in 1.0.0; 0 with exceptions.");
    expect(md).toContain("None: every change passed through each control.");
    expect(md).toContain(`- **Change:** [${pr}](memory:pull/${pr.slice(1)}) by @bob, approved by @alice, merged 2026-11-05.`);
    expect(md).toContain("- **Testing:** 1 run (2026-11-06 by @carol on staging @ abc123: 1 passed, 0 failed, 0 blocked); passed by @carol on 2026-11-06 (`test-pass`).");

    // Outside the period: nothing.
    expect((await as("alice").audit({ from: "2026-12-01", to: "2026-12-31" })).entries).toEqual([]);
    expect(renderCompliance(await as("alice").audit({ from: "2026-12-01", to: "2026-12-31" }))).toContain("No change was released in the period.");
  });

  it("lists the exceptions: a self-approved merge, a step taken by hand, a missing report, and the gates' warnings", async () => {
    // alice readied it and accepted it (a warning the gates recorded); her own approval merged it.
    const { ref: self } = await delivered("Export answers", { engineer: "alice", approver: "alice" });
    // Moved through testing by hand, with no test run, and its report is gone.
    const byHand = await feature("Import answers");
    await as("alice").update(byHand, { references: [`docs/sdlc/work/${byHand.id}/`] });
    await mem.setState(byHand, "testing");
    await mem.setState(byHand, "uat");
    await mem.setFlags(byHand, ["uat-passed"], []);
    later();
    await as("alice").release("1.1.0");

    const report = await as("alice").audit({ from: "2026-11-01" });
    expect(report.to).toBe(new Date(t).toISOString().slice(0, 10));
    const of = (ref: WorkItemRef) => report.entries.find((e) => e.ref === ref.display)!.exceptions;
    expect(of(self)).toEqual([
      expect.stringMatching(/^!\d+ was merged without an approval from someone other than its author\.$/),
      '`accept` by @alice: Separation of duties: alice also moved this item into "ready".',
      '`uat-pass` by @alice: Separation of duties: alice also moved this item into "development".',
    ]);
    expect(of(byHand)).toEqual([
      "No merged pull request delivered it.",
      `Its validation report (docs/sdlc/work/${byHand.id}/validation-report.md) is not on the default branch.`,
      "It passed testing with no test run recorded.",
    ]);
    expect(renderCompliance(report)).toContain("2 changes released in 1.1.0; 2 with exceptions.");
  });

  it("refuses a period it cannot read", async () => {
    expect(await refused(as("alice").audit({ from: "2026-13-01", to: "yesterday" }))).toEqual([
      'The period\'s first day, "2026-13-01", is not a date: write it as YYYY-MM-DD.',
      'The period\'s last day, "yesterday", is not a date: write it as YYYY-MM-DD.',
    ]);
    expect(await refused(as("alice").audit({ from: "2026-12-01", to: "2026-11-01" }))).toEqual(["The period starts (2026-12-01) after it ends (2026-11-01): swap them."]);
  });
});
