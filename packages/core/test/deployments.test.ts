/**
 * Phase 4, deployment triggers (ADR-009): a deployment to the test environment says where to test
 * the items it includes; one to production releases those whose UAT has passed, and warns about
 * those that are not done. Same team as testing.test.ts: alice (product-owner, architect,
 * engineer), bob (engineer), carol (tester).
 */
import { beforeEach, describe, expect, it } from "vitest";
import {
  GateEngine,
  RoleDirectory,
  SdlcService,
  deployedMarker,
  loadDocumentSchemas,
  loadGatesConfig,
  parseRepoConfig,
  type WorkItemRef,
} from "@kworum-sdlc/core";
import { MemoryProvider } from "@kworum-sdlc/provider-memory";

const config = parseRepoConfig({
  tracker: { backend: "memory" },
  repo: { backend: "memory" },
  roles: { "product-owner": ["alice"], architect: ["alice"], engineer: ["alice", "bob"], tester: ["carol"] },
  environments: { test: "staging", production: "production" },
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

const SCRIPT = ["## Manual Test Script", "", "| Step | Criterion | Action | Expected result |", "|---|---|---|---|", "| 1 | AC-1 | Open it | It works |"].join("\n");

let prs = 0;
/** A feature built by bob and merged: in testing, owned by carol. Returns it and its merge commit. */
async function merged(title: string): Promise<{ ref: WorkItemRef; commit: string }> {
  const { ref } = await as("alice").create({
    type: "feature",
    title,
    summary: `${title}.`,
    acceptanceCriteria: [{ id: "AC-1", text: `Given a form, when ${title.toLowerCase()}, then the respondent sees it.` }],
  });
  await as("bob").update(ref, { references: [`docs/sdlc/work/${ref.id}/`] });
  mem.setFile(`docs/sdlc/work/${ref.id}/validation-report.md`, SCRIPT);
  await as("alice").transition(ref, "mark-ready");
  await as("bob").transition(ref, "accept");
  const branch = `feature/issue-${ref.id}-${++prs}`;
  await mem.createBranch(branch);
  const pr = await mem.openPullRequest({ branch, title: ref.display, body: "…", closes: [ref] });
  await as("bob").transition(ref, "submit-for-review");
  mem.mergePullRequest(pr, [{ login: "alice" }]);
  await as("ci").syncPullRequest(pr);
  return { ref, commit: mem.headCommit()! };
}

async function passUat(ref: WorkItemRef): Promise<void> {
  await as("carol").recordTestRun(ref, { environment: "staging", steps: [{ step: 1, result: "pass", observed: "It works." }] });
  await as("carol").transition(ref, "test-pass");
  await as("alice").transition(ref, "uat-pass");
}

const notes = (ref: WorkItemRef, env: string) => mem.commentsOf(ref).filter((c) => c.body.includes(deployedMarker(env)));

describe("a deployment to the test environment", () => {
  it("tells each item in testing or UAT that it includes where to test it, once", async () => {
    const first = await merged("Reminders");
    const second = await merged("Exports");
    const later = await merged("Themes");

    // staging runs the second merge: it includes the first two, not the third
    const sync = await as("ci").syncDeployment({ environment: "staging", sha: second.commit, url: "https://staging.example.test" });
    expect(sync.kind).toBe("test");
    expect(sync.results.map((r) => [r.ref.display, r.action])).toEqual([
      [first.ref.display, "notified"],
      [second.ref.display, "notified"],
    ]);
    expect(notes(first.ref, "staging")[0]!.body).toMatch(/^\*\*SDLC\*\* deployed: `staging` at merge-2 \(https:\/\/staging\.example\.test\) includes this item's change \(!1\)\. Test it there\./);
    expect(notes(later.ref, "staging")).toEqual([]);

    // a repeat, or a later deployment, notes only what is new
    const again = await as("ci").syncDeployment({ environment: "staging", sha: later.commit });
    expect(again.results.map((r) => r.ref.display)).toEqual([later.ref.display]);
    expect(notes(first.ref, "staging")).toHaveLength(1);
    // the note changes no state
    expect((await mem.get(first.ref)).state).toBe("testing");
  });
});

describe("a deployment to production", () => {
  it("releases the items it includes once UAT passed, and warns once about the others", async () => {
    const done = await merged("Reminders");
    await passUat(done.ref);
    const testing = await merged("Exports");

    const sync = await as("ci").syncDeployment({ environment: "production", sha: testing.commit });
    expect(sync.results.map((r) => [r.ref.display, r.action, r.state ?? null])).toEqual([
      [done.ref.display, "transitioned", "released"],
      [testing.ref.display, "warned", null],
    ]);
    expect((await mem.get(done.ref)).state).toBe("released");
    expect(notes(testing.ref, "production")[0]!.body).toMatch(/deployed before it was done: `production` at merge-2 includes this item's change \(!2\)\. It is in `testing`, not ready for release\./);

    // once it passes UAT, the sweep releases it from the latest successful deployment
    await passUat(testing.ref);
    mem.addDeployment({ environment: "production", status: "failure", sha: "broken" });
    mem.addDeployment({ environment: "production", status: "success", sha: testing.commit });
    mem.addDeployment({ environment: "production", status: "failure", sha: "newer-but-failed" });
    const sweep = await as("ci").syncDeployments();
    expect(sweep.map((s) => [s.environment, s.results.map((r) => r.action)])).toEqual([["production", ["transitioned"]]]);
    expect((await mem.get(testing.ref)).state).toBe("released");
    expect(notes(testing.ref, "production")).toHaveLength(1);
  });

  it("does nothing for an environment the config does not name, or a change it does not include", async () => {
    const item = await merged("Reminders");
    await passUat(item.ref);
    expect(await as("ci").syncDeployment({ environment: "preview-42", sha: item.commit })).toMatchObject({ kind: null, results: [] });
    expect((await as("ci").syncDeployment({ environment: "production", sha: "an-older-commit" })).results).toEqual([]);
    expect((await mem.get(item.ref)).state).toBe("uat");
  });
});
