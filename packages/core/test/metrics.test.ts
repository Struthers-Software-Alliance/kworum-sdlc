/**
 * The dashboard: flow and quality measures from items, their histories and test runs.
 * alice (product-owner, engineer), bob (engineer), carol (tester), on a clock that moves a day
 * at a time.
 */
import { beforeEach, describe, expect, it } from "vitest";
import {
  GateEngine,
  RoleDirectory,
  SdlcService,
  loadDocumentSchemas,
  loadGatesConfig,
  parseRepoConfig,
  renderDashboard,
  type WorkItemRef,
} from "@kworum-sdlc/core";
import { MemoryProvider } from "@kworum-sdlc/provider-memory";

const config = parseRepoConfig({
  tracker: { backend: "memory" },
  repo: { backend: "memory" },
  roles: { "product-owner": ["alice"], engineer: ["alice", "bob"], tester: ["carol"] },
});

let mem: MemoryProvider;
let day = 0;
const clock = () => new Date(Date.UTC(2026, 10, 10, 9) + day * 86_400_000).toISOString();
const nextDay = (n = 1) => void (day += n);

beforeEach(() => {
  day = 0;
  mem = new MemoryProvider({ currentUser: { login: "alice" }, now: clock });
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

const criteria = [{ id: "AC-1", text: "Given a form, when it is sent, then it is saved." }];

async function feature(title: string): Promise<WorkItemRef> {
  const { ref } = await as("alice").create({ type: "feature", title, summary: "s", acceptanceCriteria: criteria });
  await as("alice").update(ref, { references: [`docs/sdlc/work/${ref.id}/`] });
  mem.setFile(`docs/sdlc/work/${ref.id}/validation-report.md`, "## Manual Test Script\n\n1. Send it\n");
  return ref;
}

/** ready → (bob) development → review → testing, a day per step. */
async function toTesting(ref: WorkItemRef): Promise<void> {
  await as("alice").transition(ref, "mark-ready");
  nextDay();
  await as("bob").transition(ref, "accept");
  nextDay(2);
  await mem.setState(ref, "review");
  nextDay();
  await mem.setState(ref, "testing");
}

const run = (result: "pass" | "fail") => ({ environment: "local", steps: [{ step: 1, result, observed: "seen" }] });

describe("dashboard", () => {
  it("measures flow and quality", async () => {
    const shipped = await feature("Save a form");
    const late = await feature("Send a reminder");
    const waiting = await feature("Export answers");
    await toTesting(shipped);
    await toTesting(late);
    nextDay();

    // shipped: passes first time, then UAT
    await as("carol").recordTestRun(shipped, run("pass"));
    await as("carol").transition(shipped, "test-pass");
    nextDay();
    await as("alice").transition(shipped, "uat-pass");

    // late: fails testing (a defect), then a defect found in UAT later
    await as("carol").recordTestRun(late, run("fail"));
    await as("carol").create({ type: "defect", title: "Reminder sent twice", summary: "s", acceptanceCriteria: criteria, links: [{ kind: "parent", ref: late }] });
    nextDay();
    await as("alice").create({ type: "bug", title: "Old export broken", summary: "s", acceptanceCriteria: criteria });

    const db = await as("alice").dashboard({ days: 30, now: () => Date.parse(clock()) });

    expect(db.states.map((s) => [s.state, s.open])).toEqual([
      ["intake", 2],
      ["development", 1],
      ["testing", 1],
      ["uat", 1],
    ]);
    expect(db.attention.flagged).toEqual([{ ref: late.display, title: "Send a reminder", flag: "blocked", days: 1 }]);
    expect(db.attention.oldest[0]).toMatchObject({ ref: waiting.display, state: "intake" });
    // accepted on day 1, UAT passed on day 10
    expect(db.cycleTime).toEqual({ count: 1, median: 9, p85: 9 });
    expect(db.stages.find((s) => s.state === "development")).toEqual({ state: "development", count: 2, median: 2, p85: 2 });
    expect(db.testing).toEqual({ runs: 2, passed: 1, passRate: 0.5, firstTime: { items: 2, passed: 1 } });
    expect(db.problems).toEqual({ inTesting: 1, inUat: 0, elsewhere: 0, bugs: 1, regressions: 0, escapeRate: 0.5 });

    const md = renderDashboard(db);
    expect(md).toContain("Cycle time (accepted → done): 1 item(s), median 9 d");
    expect(md).toContain(`- ${late.display} blocked for 1 d: Send a reminder`);
    expect(md).toContain("Escape rate: 50%");
  });

  it("leaves out what ended before the period, and says when there is nothing", async () => {
    const ref = await feature("Old work");
    await toTesting(ref);
    nextDay(60);
    const db = await as("alice").dashboard({ days: 30, now: () => Date.parse(clock()) });
    expect(db.stages).toEqual([]);
    expect(db.cycleTime.count).toBe(0);
    expect(renderDashboard(db)).toContain("no item was done in the period");
  });
});
