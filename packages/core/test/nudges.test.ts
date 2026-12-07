/**
 * Stale-item nudges (ADR-010): with policy.nudges set, the sweep reminds the owner (or, with
 * none, the people in the roles of the item's queues) of items that waited too long in a state,
 * stayed blocked, or passed their committed date, at most once every `every` days. Team: alice
 * (product-owner, engineer), bob (engineer), carol (tester).
 */
import { beforeEach, describe, expect, it } from "vitest";
import {
  GateEngine,
  NUDGE_MARKER,
  RoleDirectory,
  SdlcService,
  loadDocumentSchemas,
  loadGatesConfig,
  parseRepoConfig,
  type WorkItemRef,
} from "@kworum-sdlc/core";
import { MemoryProvider } from "@kworum-sdlc/provider-memory";

const roles = { "product-owner": ["alice"], engineer: ["alice", "bob"], tester: ["carol"] };
const withNudges = parseRepoConfig({ tracker: { backend: "memory" }, repo: { backend: "memory" }, roles, policy: { nudges: {} } });
const without = parseRepoConfig({ tracker: { backend: "memory" }, repo: { backend: "memory" }, roles });

const DAY = 86_400_000;
let t = 0;
let mem: MemoryProvider;

beforeEach(() => {
  t = Date.parse("2026-12-01T09:00:00Z");
  mem = new MemoryProvider({ currentUser: { login: "alice" }, now: () => new Date((t += 1000)).toISOString() });
});

function as(login: string, config = withNudges): SdlcService {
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

async function ready(title: string): Promise<WorkItemRef> {
  const { ref } = await as("alice").create({
    type: "feature",
    title,
    summary: `${title}.`,
    acceptanceCriteria: [{ id: "AC-1", text: `Given a form, when ${title.toLowerCase()}, then the respondent sees it.` }],
  });
  await as("alice").transition(ref, "mark-ready");
  return ref;
}

const nudges = (ref: WorkItemRef) => mem.commentsOf(ref).filter((c) => c.body.includes(NUDGE_MARKER));
const later = (days: number) => (t += days * DAY);

describe("stale-item nudges", () => {
  it("are off unless policy.nudges is set", async () => {
    const ref = await ready("Reminders");
    later(30);
    expect(await as("ci", without).nudge()).toEqual({ enabled: false, results: [] });
    expect(nudges(ref)).toEqual([]);
  });

  it("remind the people who can move an unowned item on, and the owner of an owned one", async () => {
    const waiting = await ready("Reminders");
    const started = await ready("Exports");
    await as("bob").transition(started, "accept");
    const fresh = await ready("Themes");
    later(12);
    await as("bob").transition(fresh, "accept"); // accepted 0 days ago: not stale

    later(3); // waiting: 15 days in ready (limit 14); started: 15 days in development (limit 10)
    const { enabled, results } = await as("ci").nudge();
    expect(enabled).toBe(true);
    expect(results.map((r) => [r.ref.display, r.status, r.who])).toEqual([
      [waiting.display, "nudged", ["alice", "bob"]],
      [started.display, "nudged", ["bob"]],
    ]);
    const [toEngineers] = nudges(waiting);
    expect(toEngineers!.body).toBe(
      [
        `**SDLC** reminder: @alice @bob: ${waiting.display} needs attention.`,
        "",
        "- It has been in `ready` for 15 days (the team's limit is 14).",
        "",
        "Move it on (`accept`), or comment on why it waits.",
        "",
        NUDGE_MARKER,
      ].join("\n"),
    );
    expect(nudges(started)[0]!.body).toMatch(/^\*\*SDLC\*\* reminder: @bob: .* needs attention\.\n\n- It has been in `development` for 15 days/);
    expect(nudges(fresh)).toEqual([]);
  });

  it("remind whoever can move it on when no transition from its state has a queue", async () => {
    const ref = await ready("Reminders");
    await as("bob").transition(ref, "accept");
    await mem.assign(ref, null); // development, owner removed: no queue leaves development
    later(11);
    const { results } = await as("ci").nudge();
    expect(results[0]!.who).toEqual(["alice", "bob"]); // the engineers, from submit-for-review (not reject or cancel)
    expect(nudges(ref)[0]!.body).toContain("Move it on (`submit-for-review`), or comment on why it waits.");
  });

  it("nudge an item again only after `every` days, or once it changed", async () => {
    const ref = await ready("Reminders");
    later(15);
    await as("ci").nudge();
    later(1);
    expect((await as("ci").nudge()).results.map((r) => r.status)).toEqual(["already-nudged"]);
    later(6); // 7 days since the nudge
    expect((await as("ci").nudge()).results.map((r) => r.status)).toEqual(["nudged"]);
    expect(nudges(ref)).toHaveLength(2);

    // blocked after the last nudge: a change, so the new reason is reported at once once due
    await mem.setFlags(ref, ["blocked"], []);
    later(7);
    const again = await as("ci").nudge();
    expect(again.results[0]!.reasons.map((r) => r.kind)).toEqual(["waiting", "flagged"]);
    expect(nudges(ref).at(-1)!.body).toContain(
      "- It has been blocked for 7 days. No open item is recorded as blocking it: once what holds it back is resolved, unblock it (`/kw unblock`).",
    ); // flagged by hand, not by a defect
  });

  it("remind the owner of an item past its committed date, and say how to move the date", async () => {
    const ref = await ready("Reminders");
    await as("bob").transition(ref, "accept", { committedDate: "2026-12-03" });
    later(4); // 2026-12-05 09:00: a day and a bit past the end of the 3rd; 4 days in development
    const { results } = await as("ci").nudge();
    expect(results[0]).toMatchObject({ who: ["bob"], reasons: [{ kind: "overdue", what: "2026-12-03", days: 1 }] });
    expect(nudges(ref)[0]!.body).toContain("- It is 1 day past the date committed to, 2026-12-03.");
    expect(nudges(ref)[0]!.body).toContain("Move it on (`submit-for-review`), commit to a new date, or comment on why it waits.");
  });

  it("name what blocks an item, not a step its flag refuses", async () => {
    const ref = await ready("Reminders");
    await as("bob").transition(ref, "accept");
    const { ref: defect } = await as("carol").create({
      type: "defect",
      title: "Reminder sent twice",
      summary: "Seen in testing.",
      acceptanceCriteria: [{ id: "AC-1", text: "Given a reminder, when it is due, then it is sent once." }],
      links: [{ kind: "parent", ref }],
    });
    later(7); // blocked 7 days; 7 days in development (limit 10)
    const { results } = await as("ci").nudge();
    expect(results.map((r) => [r.ref.display, r.reasons.map((x) => x.kind)])).toEqual([[ref.display, ["flagged"]]]); // the defect: 7 days in development
    expect(nudges(ref)[0]!.body).toBe(
      [
        `**SDLC** reminder: @bob: ${ref.display} needs attention.`,
        "",
        `- It has been blocked for 7 days. It is unblocked once ${defect.display} reaches \`testing\`.`,
        "",
        "Comment on why it waits.", // not submit-for-review: it refuses a blocked item
        "",
        NUDGE_MARKER,
      ].join("\n"),
    );
  });

  it("ask for the answer an item waiting for clarification needs", async () => {
    const ref = await ready("Reminders");
    await as("bob").transition(ref, "reject", { comment: "AC-1: which timezone?" }); // back to intake, for alice
    later(7);
    await as("ci").nudge();
    expect(nudges(ref)[0]!.body).toBe(
      [
        `**SDLC** reminder: @alice: ${ref.display} needs attention.`,
        "",
        "- It has been waiting for clarification for 7 days. Answer the question raised on it first.",
        "",
        "Move it on (`mark-ready`), or comment on why it waits.",
        "",
        NUDGE_MARKER,
      ].join("\n"),
    );
  });

  it("say what a dry run would do, and change nothing", async () => {
    const ref = await ready("Reminders");
    const { ref: initiative } = await as("alice").create({ type: "initiative", title: "Reports", summary: "S" });
    later(60);
    const { results } = await as("ci").nudge({ dryRun: true });
    expect(results.map((r) => [r.ref.display, r.status])).toEqual([[ref.display, "would-nudge"]]); // never an initiative
    expect(nudges(ref)).toEqual([]);
    expect(nudges(initiative)).toEqual([]);
  });

  it("keep their settings in the configuration", () => {
    const custom = parseRepoConfig({ tracker: { backend: "memory" }, policy: { nudges: { after: { review: 2 }, every: 3, overdue: false } } });
    expect(custom.policy.nudges).toEqual({ after: { review: 2 }, flagged: 7, overdue: false, every: 3 });
    expect(withNudges.policy.nudges!.after).toEqual({ ready: 14, development: 10, review: 3, testing: 5, uat: 7 });
    expect(() => parseRepoConfig({ tracker: { backend: "memory" }, policy: { nudges: { after: { review: 0 } } } })).toThrow(/policy\.nudges\.after\.review/);
  });
});
