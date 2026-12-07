/**
 * Expedite and severity (ADR-013). Team: alice (product-owner, engineer), bob (engineer), carol
 * (tester); ci is the workflow.
 */
import { beforeEach, describe, expect, it } from "vitest";
import {
  GateEngine,
  RoleDirectory,
  SdlcError,
  SdlcService,
  computeDashboard,
  expectedFlags,
  loadDocumentSchemas,
  loadGatesConfig,
  parseRepoConfig,
  renderDashboard,
  type WorkItemDraft,
  type WorkItemRef,
} from "@kworum-sdlc/core";
import { MemoryProvider } from "@kworum-sdlc/provider-memory";

const config = parseRepoConfig({
  tracker: { backend: "memory" },
  repo: { backend: "memory" },
  roles: { "product-owner": ["alice"], engineer: ["alice", "bob"], tester: ["carol"] },
});

let mem: MemoryProvider;
let tick = 0;

beforeEach(() => {
  tick = 0;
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
    gates: new GateEngine(loadGatesConfig()),
    roles: new RoleDirectory(config.roles, mem),
    documents: loadDocumentSchemas(),
    repoConfig: config,
    now: () => Date.parse("2026-12-07T12:00:00Z"),
  });
}

const bug = (title: string, extra: Partial<WorkItemDraft> = {}): WorkItemDraft => ({
  type: "bug",
  title,
  summary: `${title}.`,
  acceptanceCriteria: [{ id: "AC-1", text: "Given a form, when a respondent submits it, then it is saved." }],
  ...extra,
});

let prs = 0;
async function mergeIt(ref: WorkItemRef, by = "bob") {
  const branch = `fix/issue-${ref.id}-${++prs}`;
  await mem.createBranch(branch);
  const pr = await mem.openPullRequest({ branch, title: ref.display, body: "…", closes: [ref] });
  await as(by).transition(ref, "submit-for-review");
  mem.mergePullRequest(pr, [{ login: "alice" }]);
  return (await as("ci").syncPullRequest(pr))[0]!;
}

const refusal = async (p: Promise<unknown>) => {
  try {
    await p;
  } catch (e) {
    return (e as SdlcError).reasons;
  }
  throw new Error("not refused");
};

describe("expedite", () => {
  it("creates a bug straight into development, owned by its creator, with the reason and the flag", async () => {
    const r = await as("bob").create(bug("Submissions are lost"), { expedite: true, comment: "Production: every submission since 09:00 is lost." });
    expect(r.expedited).toBe(true);
    const item = await mem.get(r.ref);
    expect([item.state, item.owner?.login, item.flags]).toEqual(["development", "bob", ["expedited"]]);
    const audit = mem.commentsOf(r.ref).at(-1)!.body;
    expect(audit).toMatch(/^\*\*SDLC\*\* `expedite`: `intake` → `development` by @bob · owner: @bob\nFlags added: `expedited`/);
    expect(audit).toContain("> Production: every submission since 09:00 is lost.");
    // the audit trail accounts for the state and the flag
    expect((await as("ci").gateCheck(r.ref)).status).toBe("ok");
    expect([...expectedFlags(item, mem.commentsOf(r.ref).map((c) => ({ ...c, author: c.author ?? null })), loadGatesConfig())]).toEqual(["expedited"]);
  });

  it("on merge skips testing and UAT, and is released the way the repository releases", async () => {
    const { ref } = await as("bob").create(bug("Submissions are lost"), { expedite: true, comment: "Production is losing data." });
    const sync = await mergeIt(ref);
    expect(sync).toMatchObject({ transition: "merge-expedited", state: "uat", owner: null });
    expect((await mem.get(ref)).flags).toEqual(["expedited", "uat-passed"]);
    expect((await as("alice").release("1.4.1")).results.map((x) => [x.ref.display, x.action])).toEqual([[ref.display, "released"]]);

    // an ordinary bug still goes to the tester
    const { ref: other } = await as("alice").create(bug("A typo on the thank-you page"));
    await as("alice").transition(other, "mark-ready");
    await as("bob").transition(other, "accept");
    expect(await mergeIt(other)).toMatchObject({ transition: "merge", state: "testing", owner: "carol" });
  });

  it("can expedite a bug already filed, by comment too", async () => {
    const { ref } = await as("carol").create(bug("Submissions are lost"));
    mem.setCurrentUser({ login: "ci[bot]", bot: true });
    const r = await new SdlcService({
      tracker: mem,
      repo: mem,
      gates: new GateEngine(loadGatesConfig()),
      roles: new RoleDirectory(config.roles, mem),
      documents: loadDocumentSchemas(),
      repoConfig: config,
      actingAs: { login: "alice" },
    }).command(ref, "/kw expedite customers cannot submit");
    expect(r).toEqual({ status: "done", verb: "expedite" });
    expect(await mem.get(ref)).toMatchObject({ state: "development", flags: ["expedited"] });
  });

  it("is refused for a tester, for anything but a bug, and without a reason", async () => {
    expect(await refusal(as("carol").create(bug("Lost"), { expedite: true, comment: "Urgent." }))).toEqual([
      "Expediting needs role engineer or product-owner; carol has tester. Create it without expediting, and ask one of them.",
    ]);
    expect(await refusal(as("bob").create({ ...bug("Lost"), type: "feature" }, { expedite: true, comment: "Urgent." }))).toEqual([
      "Creating a feature needs role product-owner; bob has engineer.",
      "Only bug can be expedited; a feature goes through the usual steps.",
    ]);
    expect(await refusal(as("bob").create(bug("Lost"), { expedite: true }))).toEqual(["Say why it cannot wait (the comment): it is recorded as the reason for the shortcut."]);
    expect(await mem.query({})).toEqual([]); // nothing was created
  });

  it("is undone by sending the bug back", async () => {
    const { ref } = await as("bob").create(bug("Submissions are lost"), { expedite: true, comment: "Production." });
    await as("bob").transition(ref, "reject", { comment: "Not reproducible in production; needs the product owner." });
    expect(await mem.get(ref)).toMatchObject({ state: "intake", flags: ["needs-clarification"] });
  });

  it("is listed on the dashboard for review afterwards", async () => {
    const { ref } = await as("bob").create(bug("Submissions are lost"), { expedite: true, comment: "Production." });
    await mergeIt(ref);
    const svc = as("alice");
    const db = await svc.dashboard({ days: 30 });
    expect(db.expedited).toEqual([{ ref: ref.display, title: "Submissions are lost", state: "uat" }]);
    expect(renderDashboard(db)).toContain(`- Expedited, past testing and UAT: ${ref.display} (uat). Review them`);
    expect(computeDashboard([], { now: Date.now(), days: 30, terminal: () => false }).expedited).toEqual([]);
  });
});

describe("severity", () => {
  it("is for bugs and defects, and orders a queue after priority", async () => {
    const minor = await as("alice").create(bug("Misaligned button", { severity: "minor" }));
    const none = await as("alice").create(bug("Slow export"));
    const critical = await as("alice").create(bug("Data loss", { severity: "critical" }));
    const urgent = await as("alice").create(bug("Wrong total", { priority: "high", severity: "minor" }));
    const queue = await as("alice").queue("mark-ready");
    expect(queue.map((e) => e.item.ref.display)).toEqual([urgent, critical, minor, none].map((r) => r.ref.display));

    expect(await refusal(as("alice").create({ ...bug("Dark mode"), type: "feature", severity: "major" }))).toEqual([
      "Severity is for bugs and defects; a feature has a priority only.",
    ]);
    const { ref: feature } = await as("alice").create({ ...bug("Dark mode"), type: "feature" });
    expect(await refusal(as("alice").update(feature, { severity: "major" }))).toEqual([
      `Severity is for bugs and defects; ${feature.display} is a feature, which has a priority only.`,
    ]);
    await as("alice").update(none.ref, { severity: "major" });
    expect((await mem.get(none.ref)).severity).toBe("major");
  });
});
