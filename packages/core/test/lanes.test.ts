/**
 * Lanes as settings (ADR-013): testing automated and UAT off for chosen types, and batched UAT.
 * Team: alice (product-owner, engineer), bob (engineer), carol (tester); ci is the workflow.
 */
import { beforeEach, describe, expect, it } from "vitest";
import {
  GateEngine,
  LANE_RULES,
  RoleDirectory,
  SdlcService,
  loadDocumentSchemas,
  loadGatesConfig,
  parseRepoConfig,
  withLanes,
  type RepoConfig,
  type WorkItemRef,
} from "@kworum-sdlc/core";
import { MemoryProvider } from "@kworum-sdlc/provider-memory";

const roles = { "product-owner": ["alice"], engineer: ["alice", "bob"], tester: ["carol"] };
const configWith = (policy: Record<string, unknown> = {}): RepoConfig =>
  parseRepoConfig({ tracker: { backend: "memory" }, repo: { backend: "memory" }, roles, policy });

let mem: MemoryProvider;
let tick = 0;
let config: RepoConfig;

beforeEach(() => {
  tick = 0;
  config = configWith();
  mem = new MemoryProvider({
    currentUser: { login: "alice" },
    now: () => `2026-12-07T10:${String(Math.floor(tick / 60)).padStart(2, "0")}:${String(tick++ % 60).padStart(2, "0")}Z`,
  });
});

function as(login: string): SdlcService {
  mem.setCurrentUser({ login });
  return new SdlcService({
    tracker: mem,
    repo: mem,
    gates: new GateEngine(withLanes(loadGatesConfig(), config.policy), config.policy.selfApproval),
    roles: new RoleDirectory(config.roles, mem),
    documents: loadDocumentSchemas(),
    repoConfig: config,
  });
}

const REPORT = [
  ...["Summary", "Acceptance Criteria", "Automated Tests", "Functional Validation"].flatMap((s) => [`## ${s}`, "", "Done.", ""]),
  "## Manual Test Script",
  "",
  "| Step | Criterion | Action | Expected result |",
  "|---|---|---|---|",
  "| 1 | AC-1 | Open it | It works |",
  "",
  ...["Code Review", "Documentation", "Discrepancies and Decisions"].flatMap((s) => [`## ${s}`, "", "None.", ""]),
].join("\n");

let prs = 0;
/** An item readied by alice, built by bob and merged; its validation report merged too (or not). */
async function merged(title: string, opts: { type?: "feature" | "bug"; report?: string | null } = {}) {
  const { ref } = await as("alice").create({
    type: opts.type ?? "feature",
    title,
    summary: `${title}.`,
    acceptanceCriteria: [{ id: "AC-1", text: `Given a form, when ${title.toLowerCase()}, then the respondent sees it.` }],
  });
  await as("bob").update(ref, { references: [`docs/sdlc/work/${ref.id}/`] });
  if (opts.report !== null) mem.setFile(`docs/sdlc/work/${ref.id}/validation-report.md`, opts.report ?? REPORT);
  await as("alice").transition(ref, "mark-ready");
  await as("bob").transition(ref, "accept");
  const branch = `feature/issue-${ref.id}-${++prs}`;
  await mem.createBranch(branch);
  const pr = await mem.openPullRequest({ branch, title: ref.display, body: "…", closes: [ref] });
  await as("bob").transition(ref, "submit-for-review");
  mem.mergePullRequest(pr, [{ login: "alice" }]);
  const [sync] = await as("ci").syncPullRequest(pr);
  return { ref, sync: sync! };
}

async function testPass(ref: WorkItemRef) {
  await as("carol").recordTestRun(ref, { environment: "staging", steps: [{ step: 1, result: "pass", observed: "It works." }] });
  return as("carol").transition(ref, "test-pass");
}

const audits = (ref: WorkItemRef) => mem.commentsOf(ref).map((c) => c.body.split("\n")[0]!);

describe("withLanes", () => {
  it("adds nothing without lane settings, and a rule per lane with them", () => {
    const gates = loadGatesConfig();
    expect(withLanes(gates, configWith().policy)).toBe(gates);
    const laned = withLanes(gates, configWith({ testing: { automated: ["bug"] }, uat: { skip: ["bug", "defect"] } }).policy);
    expect(laned.transitions.filter((t) => t.trigger === "entered").map((t) => [t.name, t.from, t.to, t.types])).toEqual([
      [LANE_RULES.testsAutomated, ["testing"], "uat", ["bug"]],
      [LANE_RULES.uatWaived, ["uat"], "uat", ["bug", "defect"]],
    ]);
  });

  it("refuses a type the lanes do not cover", () => {
    expect(() => configWith({ testing: { automated: ["task"] } })).toThrow();
  });
});

describe("testing automated", () => {
  beforeEach(() => {
    config = configWith({ testing: { automated: ["feature"] } });
  });

  it("moves merged work with a complete validation report straight to UAT, to whoever readied it", async () => {
    const { ref, sync } = await merged("Reminders");
    expect(sync).toMatchObject({ action: "transitioned", transition: "merge", state: "uat", owner: "alice" });
    const item = await mem.get(ref);
    expect([item.state, item.owner?.login, item.flags]).toEqual(["uat", "alice", []]);
    expect(audits(ref).slice(-2)).toEqual([
      "**SDLC** `merge`: `review` → `testing` by automation · owner: @carol",
      "**SDLC** `tests-automated`: `testing` → `uat` by automation · owner: @alice",
    ]);
    expect(mem.commentsOf(ref).at(-1)!.body).toContain("Testing is automated for features (policy.testing.automated)");
    // the audit trail accounts for both moves
    expect((await as("ci").gateCheck(ref)).status).toBe("ok");
  });

  it("leaves work whose validation report is incomplete in testing, saying why", async () => {
    const script = REPORT.slice(REPORT.indexOf("## Manual Test Script"), REPORT.indexOf("## Code Review"));
    const { ref, sync } = await merged("Exports", { report: script });
    expect(sync).toMatchObject({ state: "testing", owner: "carol" });
    expect(mem.commentsOf(ref).at(-1)!.body).toMatch(/^\*\*SDLC\*\* `tests-automated` not applied: The validation report .* is incomplete: .*stays in `testing`, for the usual step \(`test-pass`\)\./);
    expect((await testPass(ref)).item.state).toBe("uat");
  });

  it("leaves other types to the tester", async () => {
    const { sync } = await merged("Export button does nothing", { type: "bug" });
    expect(sync.state).toBe("testing");
  });
});

describe("UAT off", () => {
  it("marks a tested item uat-passed as it enters UAT, so it waits only for the release", async () => {
    config = configWith({ uat: { skip: ["feature"] } });
    const { ref } = await merged("Reminders");
    const r = await testPass(ref);
    expect(r.followed).toEqual([LANE_RULES.uatWaived]);
    const item = await mem.get(ref);
    expect([item.state, item.flags, item.owner]).toEqual(["uat", ["uat-passed"], null]);
    expect(await as("alice").queue("uat-pass")).toEqual([]);
    expect((await as("alice").release("1.0.0")).results.map((x) => x.action)).toEqual(["released"]);
  });

  it("with testing automated too, goes from merged to ready for release", async () => {
    config = configWith({ testing: { automated: ["feature"] }, uat: { skip: ["feature"] } });
    const { ref, sync } = await merged("Reminders");
    expect(sync).toMatchObject({ state: "uat", owner: null });
    expect((await mem.get(ref)).flags).toEqual(["uat-passed"]);
    expect(audits(ref).slice(-3).map((a) => /`([a-z-]+)`/.exec(a)![1])).toEqual(["merge", "tests-automated", "uat-waived"]);
    expect((await as("ci").gateCheck(ref)).status).toBe("ok");
  });
});

describe("batched UAT", () => {
  it("signs off every item in the queue with one comment, listing those refused", async () => {
    const a = await merged("Reminders");
    await testPass(a.ref);
    const b = await merged("Exports");
    await testPass(b.ref);
    await as("carol").create({
      type: "defect",
      title: "Export misses a column",
      summary: "Seen in UAT.",
      acceptanceCriteria: [{ id: "AC-1", text: "Given a form, when exported, then every column is there." }],
      links: [{ kind: "parent", ref: b.ref }],
    });

    const dry = await as("alice").transitionQueue("uat-pass", { dryRun: true });
    expect(dry.map((r) => [r.ref.display, r.reasons.length])).toEqual([
      [a.ref.display, 0],
      [b.ref.display, 1],
    ]);
    expect((await mem.get(a.ref)).flags).toEqual([]);

    const run = await as("alice").transitionQueue("uat-pass", { comment: "Release 1.4 reviewed together." });
    expect(run.map((r) => [r.ref.display, r.done])).toEqual([
      [a.ref.display, true],
      [b.ref.display, false],
    ]);
    expect(run[1]!.reasons).toEqual(["The item is flagged blocked."]);
    expect((await mem.get(a.ref)).flags).toEqual(["uat-passed"]);
    expect(mem.commentsOf(a.ref).at(-1)!.body).toContain("> Release 1.4 reviewed together.");
  });

  it("is only for steps people take from a queue", async () => {
    await expect(as("alice").transitionQueue("merge")).rejects.toThrow(/merge has no queue/);
  });
});
