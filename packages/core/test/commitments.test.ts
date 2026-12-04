/**
 * Phase 4, commitment reliability (decided 2026-12-03): the engineer who accepts work may commit
 * to a done-by date; moving it needs a reason; the dashboard measures against the first date and
 * lists open items past theirs. Team: alice (product-owner, architect, engineer), bob (engineer),
 * carol (tester).
 */
import { beforeEach, describe, expect, it } from "vitest";
import {
  GateEngine,
  RoleDirectory,
  SdlcError,
  SdlcService,
  commitDateProblem,
  loadDocumentSchemas,
  loadGatesConfig,
  parseCommitments,
  parseRepoConfig,
  renderDashboard,
  type WorkItemRef,
} from "@kworum-sdlc/core";
import { MemoryProvider } from "@kworum-sdlc/provider-memory";

const config = parseRepoConfig({
  tracker: { backend: "memory" },
  repo: { backend: "memory" },
  roles: { "product-owner": ["alice"], architect: ["alice"], engineer: ["alice", "bob"], tester: ["carol"] },
});

const DAY = 86_400_000;
let t = 0;
let mem: MemoryProvider;

beforeEach(() => {
  t = Date.parse("2026-12-01T09:00:00Z");
  mem = new MemoryProvider({ currentUser: { login: "alice" }, now: () => new Date((t += 1000)).toISOString() });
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
    now: () => t,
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

const SCRIPT = ["## Manual Test Script", "", "| Step | Criterion | Action | Expected result |", "|---|---|---|---|", "| 1 | AC-1 | Open it | It works |"].join("\n");

async function ready(title: string): Promise<WorkItemRef> {
  const { ref } = await as("alice").create({
    type: "feature",
    title,
    summary: `${title}.`,
    acceptanceCriteria: [{ id: "AC-1", text: `Given a form, when ${title.toLowerCase()}, then the respondent sees it.` }],
  });
  await as("bob").update(ref, { references: [`docs/sdlc/work/${ref.id}/`] });
  mem.setFile(`docs/sdlc/work/${ref.id}/validation-report.md`, SCRIPT);
  await as("alice").transition(ref, "mark-ready");
  return ref;
}

async function accepted(title: string, committedDate?: string): Promise<WorkItemRef> {
  const ref = await ready(title);
  await as("bob").transition(ref, "accept", committedDate ? { committedDate } : {});
  return ref;
}

let prs = 0;
/** Built, merged, tested and through UAT: done. */
async function finish(ref: WorkItemRef): Promise<void> {
  const branch = `feature/issue-${ref.id}-${++prs}`;
  await mem.createBranch(branch);
  const pr = await mem.openPullRequest({ branch, title: ref.display, body: "…", closes: [ref] });
  await as("bob").transition(ref, "submit-for-review");
  mem.mergePullRequest(pr, [{ login: "alice" }], new Date((t += 1000)).toISOString());
  await as("ci").syncPullRequest(pr);
  await as("carol").recordTestRun(ref, { environment: "local", steps: [{ step: 1, result: "pass", observed: "It works." }] });
  await as("carol").transition(ref, "test-pass");
  await as("alice").transition(ref, "uat-pass");
}

describe("committing to a date", () => {
  it("is part of accepting, and recorded on the item", async () => {
    const ref = await accepted("Reminders", "2026-12-04");
    const [c] = parseCommitments(mem.commentsOf(ref).map((x) => ({ author: { login: x.author }, body: x.body, at: x.at })));
    expect(c).toMatchObject({ date: "2026-12-04", by: "bob" });
    expect(mem.commentsOf(ref).at(-1)!.body).toMatch(/^\*\*SDLC\*\* committed: done by \*\*2026-12-04\*\*\./);
  });

  it("refuses a date that is not one, is past, or comes with another transition", async () => {
    expect(commitDateProblem("2026-02-30", "2026-12-01")).toBe('"2026-02-30" is not a date: give it as YYYY-MM-DD, e.g. 2026-12-01.');
    const ref = await ready("Reminders");
    expect(await refused(as("bob").transition(ref, "accept", { committedDate: "2026-11-30" }))).toEqual(["2026-11-30 is in the past: commit to today (2026-12-01) or later."]);
    expect((await mem.get(ref)).state).toBe("ready"); // nothing happened
    expect(await refused(as("alice").transition(await accepted("Exports"), "submit-for-review", { committedDate: "2026-12-09" }))).toContain(
      "A committed date is given when work is accepted (a move into development), not with submit-for-review. To change one, use commit.",
    );
  });

  it("can be made or moved later by the owner or an engineer; moving needs a reason", async () => {
    const ref = await accepted("Reminders");
    expect(await as("bob").commit(ref, "2026-12-04")).toMatchObject({ date: "2026-12-04", previous: null });
    expect(await refused(as("bob").commit(ref, "2026-12-08"))).toEqual(["Say why the date changes from 2026-12-04 (a comment), so the team can see what moved it."]);
    expect(await refused(as("carol").commit(ref, "2026-12-08", { comment: "x" }))).toEqual(["Committing to a date is for the item's owner or an engineer; carol is neither."]);
    expect(await as("bob").commit(ref, "2026-12-08", { comment: "The mail provider's API changed." })).toMatchObject({ previous: "2026-12-04" });
    expect(mem.commentsOf(ref).at(-1)!.body).toMatch(/^\*\*SDLC\*\* re-committed: done by \*\*2026-12-08\*\* \(was 2026-12-04\)\.\n\nThe mail provider's API changed\./);
    expect(await refused(as("bob").commit(await ready("Exports"), "2026-12-08"))).toEqual([
      "#2 is in ready: commit to a date once the work is accepted (development) and until it is done.",
    ]);
  });
});

describe("the dashboard", () => {
  it("measures reliability against the first date, and lists open items past theirs", async () => {
    const onTime = await accepted("On time", "2026-12-02");
    await finish(onTime);
    const late = await accepted("Late", "2026-12-02");
    const moved = await accepted("Moved", "2026-12-04");
    const open = await accepted("Still open", "2026-12-05");
    const none = await accepted("No date");

    t = Date.parse("2026-12-04T09:00:00Z");
    await finish(late);
    await as("bob").commit(moved, "2026-12-10", { comment: "Waiting on a design decision." });
    await finish(moved);
    await finish(none);

    t = Date.parse("2026-12-08T09:00:00Z");
    const db = await as("alice").dashboard({ days: 30 });
    expect(db.commitments).toEqual({ committed: 3, onTime: 2, moved: 1, uncommitted: 1, reliability: 2 / 3 });
    expect(db.attention.overdue.map((o) => [o.ref, o.due, o.owner])).toEqual([[open.display, "2026-12-05", "bob"]]);

    const md = renderDashboard(db);
    expect(md).toContain("- Commitment reliability: 67%, 2 of 3 item(s) done by the date first committed to; 1 had the date moved; 1 done without one.");
    expect(md).toContain(`- ${open.display} past its committed date (2026-12-05) by 2.4 d (@bob): Still open`);
  });

  it("says so when nothing done had a date", async () => {
    await finish(await accepted("No date"));
    const md = renderDashboard(await as("alice").dashboard({ days: 30 }));
    expect(md).toContain("- Commitment reliability: n/a, no item done in the period had a committed date (1 done without one). Engineers commit to one when they accept work.");
  });
});
