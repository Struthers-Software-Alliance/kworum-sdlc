/**
 * Phase 3, testing and UAT (ADR-006): test runs and the test-pass gate, defects that block the
 * item they were found in, queue order, and `next`. Same small team as lifecycle.test.ts:
 * alice (product-owner, architect, engineer), bob (engineer), carol (tester).
 */
import { beforeEach, describe, expect, it } from "vitest";
import {
  GateEngine,
  RoleDirectory,
  SdlcError,
  SdlcService,
  loadDocumentSchemas,
  loadGatesConfig,
  manualTestSteps,
  parseRepoConfig,
  parseTestRuns,
  renderTestRun,
  type WorkItemDraft,
  type WorkItemRef,
} from "@kworum-sdlc/core";
import { MemoryProvider } from "@kworum-sdlc/provider-memory";

const config = parseRepoConfig({
  tracker: { backend: "memory" },
  repo: { backend: "memory" },
  roles: { "product-owner": ["alice"], architect: ["alice"], engineer: ["alice", "bob"], tester: ["carol"] },
});

let mem: MemoryProvider;
let tick = 0;

beforeEach(() => {
  tick = 0;
  mem = new MemoryProvider({
    currentUser: { login: "alice" },
    now: () => `2026-12-03T10:${String(Math.floor(tick / 60)).padStart(2, "0")}:${String(tick++ % 60).padStart(2, "0")}Z`,
  });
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

async function refused(p: Promise<unknown>): Promise<string[]> {
  try {
    await p;
  } catch (e) {
    if (e instanceof SdlcError) return e.reasons;
    throw e;
  }
  throw new Error("expected a refusal");
}

const SCRIPT = [
  "# Validation Report",
  "",
  "## Manual Test Script",
  "",
  "Setup: a published form.",
  "",
  "| Step | Criterion | Action | Expected result |",
  "|---|---|---|---|",
  "| 1 | AC-1 | Open the form | It loads |",
  "| 2 | AC-1 | Wait a day | A reminder arrives |",
  "| 3 | AC-2 | Reply | The answer is kept |",
  "",
  "## Code Review",
  "",
  "| 4 | not a step | - | - |",
].join("\n");

function draft(title: string, extra: Partial<WorkItemDraft> = {}): WorkItemDraft {
  return {
    type: "feature",
    title,
    summary: `${title}.`,
    acceptanceCriteria: [{ id: "AC-1", text: `Given a form, when ${title.toLowerCase()}, then the respondent sees it.` }],
    ...extra,
  };
}

let prs = 0;
/** Through review, merged by automation: the item is in testing, owned by carol. */
async function toTesting(ref: WorkItemRef, engineer = "bob"): Promise<void> {
  const item = await mem.get(ref);
  if (item.state === "ready") await as(engineer).transition(ref, "accept");
  const branch = `feature/issue-${ref.id}-${++prs}`;
  await mem.createBranch(branch);
  const pr = await mem.openPullRequest({ branch, title: `${ref.display}`, body: "…", closes: [ref] });
  await as(engineer).transition(ref, "submit-for-review");
  mem.mergePullRequest(pr, [{ login: "alice" }]);
  await as("ci").syncPullRequest(pr);
}

/** A feature in testing whose validation report (with SCRIPT) is merged. */
async function inTesting(title = "Reminders"): Promise<WorkItemRef> {
  const { ref } = await as("alice").create(draft(title));
  await as("bob").update(ref, { references: [`docs/sdlc/work/${ref.id}/`] });
  mem.setFile(`docs/sdlc/work/${ref.id}/validation-report.md`, SCRIPT);
  await as("alice").transition(ref, "mark-ready");
  await toTesting(ref);
  return ref;
}

const pass = (step: number) => ({ step, result: "pass" as const, observed: `Step ${step} as expected.` });

// ---------------------------------------------------------------- the record

describe("test runs: the comment", () => {
  it("renders a table for people and reads back as the run", () => {
    const run = {
      by: "carol",
      at: "2026-12-03T10:00:00Z",
      environment: "local (docker compose)",
      version: "abc1234",
      steps: [
        { step: 2, result: "fail" as const, observed: "No reminder | after 25h\nnothing in the log", evidence: ["https://example.test/shot.png", "logs/run.txt"] },
        pass(1),
      ],
      notes: "Mail catcher was up -- checked twice.",
    };
    const body = renderTestRun(run);
    expect(body).toContain("Result: 1 passed, 1 failed, 0 blocked, of 2 step(s)");
    expect(body).toContain("| 1 | ✅ pass |");
    expect(body).toContain("No reminder \\| after 25h<br>nothing in the log");
    expect(body).toContain("[shot.png](https://example.test/shot.png), `logs/run.txt`");
    // the JSON must not end its HTML comment early
    expect(body.slice(body.indexOf("<!--") + 4, body.lastIndexOf("-->"))).not.toContain("--");

    const [back] = parseTestRuns([{ author: { login: "carol" }, body, at: "2026-12-03T10:00:05Z" }]);
    expect(back).toMatchObject({ by: "carol", at: "2026-12-03T10:00:05Z", environment: run.environment, version: "abc1234", notes: run.notes });
    expect(back!.steps).toEqual(run.steps);
  });

  it("takes who and when from the comment, and ignores other comments", () => {
    const body = renderTestRun({ by: "someone-else", at: "2020-01-01T00:00:00Z", environment: "x", steps: [pass(1)] });
    const runs = parseTestRuns([
      { author: { login: "carol" }, body, at: "2026-12-03T10:00:00Z" },
      { author: { login: "bob" }, body: "Looks good to me", at: "2026-12-03T10:01:00Z" },
      { author: { login: "bob" }, body: "<!-- kworum:test-run {broken -->", at: "2026-12-03T10:02:00Z" },
    ]);
    expect(runs).toHaveLength(1);
    expect(runs[0]).toMatchObject({ by: "carol", at: "2026-12-03T10:00:00Z" });
  });

  it("finds the script's steps in its table, or its numbered list", () => {
    expect(manualTestSteps(SCRIPT)).toEqual([1, 2, 3]);
    expect(manualTestSteps("## Manual Test Script\n\n1. Open it\n2) Close it\n")).toEqual([1, 2]);
    expect(manualTestSteps("## Summary\n\nNothing.")).toEqual([]);
  });
});

describe("recording a test run", () => {
  it("is refused outside testing and UAT, and without what was observed", async () => {
    const { ref } = await as("alice").create(draft("Early"));
    expect(await refused(as("carol").recordTestRun(ref, { environment: "", steps: [pass(1), { step: 1, result: "fail", observed: " " }] }))).toEqual([
      expect.stringMatching(/in intake: test runs are recorded while an item is in testing or uat/),
      "Say where it was tested (environment).",
      "Step 1 has more than one result.",
      "Step 1: say what was observed (the actual result).",
    ]);
  });

  it("says which steps of the script are still missing or failing", async () => {
    const ref = await inTesting();
    const result = await as("carol").recordTestRun(ref, { environment: "local", steps: [pass(1), { step: 2, result: "fail", observed: "No reminder." }] });
    expect(result.scriptSteps).toEqual([1, 2, 3]);
    expect(result.shortfalls).toEqual(["no result for step(s) 3", "step(s) 2 failed"]);
    expect((await as("bob").testRuns(ref)).runs).toHaveLength(1);
  });
});

// ---------------------------------------------------------------- the gate

describe("test-pass", () => {
  it("needs the last run since the item entered testing to pass every step", async () => {
    const ref = await inTesting();
    expect((await refused(as("carol").transition(ref, "test-pass")))[0]).toMatch(/No test run has been recorded since the item entered testing: record the results of steps 1, 2, 3/);

    await as("carol").recordTestRun(ref, { environment: "local", steps: [pass(1), { step: 2, result: "blocked", observed: "Mail is down." }] });
    expect((await refused(as("carol").transition(ref, "test-pass")))[0]).toMatch(/did not pass: no result for step\(s\) 3; step\(s\) 2 blocked/);

    await as("carol").recordTestRun(ref, { environment: "local", steps: [pass(1), pass(2), pass(3)] });
    expect((await as("carol").transition(ref, "test-pass")).item.state).toBe("uat");
  });

  it("does not count a run from before the item last entered testing", async () => {
    const ref = await inTesting();
    await as("carol").recordTestRun(ref, { environment: "local", steps: [pass(1), pass(2), pass(3)] });
    await as("carol").transition(ref, "reject", { comment: "The reminder text is not specified." });
    await as("alice").transition(ref, "mark-ready");
    await toTesting(ref);
    expect((await refused(as("carol").transition(ref, "test-pass")))[0]).toMatch(/No test run has been recorded since the item entered testing/);
  });

  it("needs the validation report on the default branch", async () => {
    const ref = await inTesting();
    mem.setFile(`docs/sdlc/work/${ref.id}/validation-report.md`, null);
    expect((await refused(as("carol").transition(ref, "test-pass")))[0]).toMatch(/is not on the default branch/);
  });
});

// ---------------------------------------------------------------- defects

describe("defects block the item they were found in", () => {
  async function defect(parent: WorkItemRef, title: string, by = "carol"): Promise<WorkItemRef> {
    const { ref, flaggedParent } = await as(by).create({
      type: "defect",
      title,
      summary: "Found while testing.",
      acceptanceCriteria: [{ id: "AC-1", text: "Given the steps in the parent's script step 2, when a day passes, then one reminder arrives." }],
      links: [{ kind: "parent", ref: parent }],
    });
    expect(flaggedParent).toEqual({ ref: parent.display, flag: "blocked" });
    return ref;
  }

  it("goes to the parent's engineer in development, and blocks the parent until it reaches testing", async () => {
    const parent = await inTesting();
    const d = await defect(parent, "No reminder after a day");
    expect(await mem.get(d)).toMatchObject({ state: "development", owner: { login: "bob" } });
    expect((await mem.get(parent)).flags).toContain("blocked");
    expect(mem.commentsOf(parent).at(-1)!.body).toContain(`\`blocked\` by defect ${d.display}`);

    await as("carol").recordTestRun(parent, { environment: "local", steps: [pass(1), pass(2), pass(3)] });
    expect(await refused(as("carol").transition(parent, "test-pass"))).toEqual(["The item is flagged blocked."]);

    await toTesting(d);
    expect((await mem.get(parent)).flags).not.toContain("blocked");
    expect(mem.commentsOf(parent).at(-1)!.body).toContain(`\`blocked\` cleared: defect ${d.display} reached \`testing\``);
  });

  it("is tested by the tester who filed it with no separation-of-duties warning: its engineer fixed it", async () => {
    const d = await defect(await inTesting(), "No reminder after a day");
    await as("bob").update(d, { references: [`docs/sdlc/work/${d.id}/`] });
    mem.setFile(`docs/sdlc/work/${d.id}/validation-report.md`, SCRIPT);
    await toTesting(d);
    await as("carol").recordTestRun(d, { environment: "local", steps: [pass(1), pass(2), pass(3)] });
    expect((await as("carol").transition(d, "test-pass")).evaluation.warnings).toEqual([]);
  });

  it("stays blocked while another defect is open; a cancelled one no longer counts", async () => {
    const parent = await inTesting();
    const first = await defect(parent, "No reminder");
    const second = await defect(parent, "Two reminders", "alice");
    await toTesting(first);
    expect((await mem.get(parent)).flags).toContain("blocked");
    const cancelled = await as("alice").transition(second, "cancel", { comment: "Duplicate of the first." });
    expect(cancelled.unblocked).toBe(parent.display);
    expect((await mem.get(parent)).flags).not.toContain("blocked");
  });

  it("leaves a finished parent alone", async () => {
    const { ref: parent } = await as("alice").create(draft("Done already"));
    await as("alice").transition(parent, "cancel", { comment: "Not needed." });
    const { flaggedParent } = await as("carol").create({
      type: "defect",
      title: "Late find",
      summary: "…",
      acceptanceCriteria: [{ id: "AC-1", text: "Given x, when y, then z." }],
      links: [{ kind: "parent", ref: parent }],
    });
    expect(flaggedParent).toBeUndefined();
    expect((await mem.get(parent)).flags).toEqual([]);
  });
});

// ---------------------------------------------------------------- queues and next

describe("queues", () => {
  it("puts items sent back for clarification first in the product owner's queue", async () => {
    const { ref: fresh } = await as("alice").create(draft("Fresh"));
    const { ref: back } = await as("alice").create(draft("Sent back"));
    await as("alice").transition(back, "mark-ready");
    await as("bob").transition(back, "reject", { comment: "Which reminder text?" });
    const queue = await as("alice").queue("mark-ready");
    expect(queue.map((e) => e.item.ref.id)).toEqual([back.id, fresh.id]);
  });

  it("leaves out items that have nothing left to do: UAT already passed", async () => {
    const ref = await inTesting();
    await as("carol").recordTestRun(ref, { environment: "local", steps: [pass(1), pass(2), pass(3)] });
    await as("carol").transition(ref, "test-pass");
    expect((await as("alice").queue("uat-pass")).map((e) => e.item.ref.id)).toEqual([ref.id]);
    await as("alice").transition(ref, "uat-pass");
    expect(await as("alice").queue("uat-pass")).toEqual([]);
  });
});

describe("next", () => {
  it("shows each person the queues their roles act on, then their own work", async () => {
    const testing = await inTesting("Reminders");
    const { ref: building } = await as("alice").create(draft("Accommodations"));
    await as("alice").transition(building, "mark-ready");
    await as("bob").transition(building, "accept");
    const { ref: waiting } = await as("alice").create(draft("Evaluation rounds"));
    await as("alice").transition(waiting, "mark-ready");
    const { ref: intake } = await as("alice").create(draft("Subjects"));

    const carol = await as("carol").next();
    expect(carol.roles).toEqual(["tester"]);
    expect(carol.queues.map((q) => [q.label, q.entries.map((e) => e.item.ref.id)])).toEqual([["Ready to test", [testing.id]]]);
    expect(carol.mine).toEqual([]);

    const bob = await as("bob").next();
    expect(bob.queues.map((q) => [q.transition, q.entries.map((e) => e.item.ref.id)])).toEqual([["accept", [waiting.id]]]);
    expect(bob.mine.map((m) => m.item.ref.id)).toEqual([building.id]);
    const submit = bob.mine[0]!.next.find((e) => e.transition === "submit-for-review")!;
    expect(submit.allowed).toBe(false);
    expect(submit.reasons).toContain("No open or merged pull request references this item.");

    const alice = await as("alice").next();
    expect(alice.queues.map((q) => q.transition)).toEqual(["mark-ready", "accept"]);
    expect(alice.queues[0]!.entries.map((e) => e.item.ref.id)).toEqual([intake.id]);
  });
});
