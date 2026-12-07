/**
 * Triage of incoming work (plan Phase 7, item 2): issues filed outside the SDLC tools become work
 * items in intake. Team: alice (product-owner, engineer), bob (engineer), carol (tester); dave,
 * who files issues, holds no role; the automation account is ci[bot].
 */
import { beforeEach, describe, expect, it } from "vitest";
import {
  GateEngine,
  INTAKE_FORM,
  RoleDirectory,
  SdlcService,
  TRIAGE_MARKER,
  loadDocumentSchemas,
  loadGatesConfig,
  parseCriteriaLines,
  parseFormAnswers,
  parseRepoConfig,
  similarItems,
  triageFields,
  type Person,
} from "@kworum-sdlc/core";
import { MemoryProvider } from "@kworum-sdlc/provider-memory";

const roles = { "product-owner": ["alice"], engineer: ["alice", "bob"], tester: ["carol"] };
const config = parseRepoConfig({ tracker: { backend: "memory" }, repo: { backend: "memory" }, roles });
const BOT: Person = { login: "ci[bot]", bot: true };
const DAVE: Person = { login: "dave" };

let t = 0;
let mem: MemoryProvider;

beforeEach(() => {
  t = Date.parse("2026-12-01T09:00:00Z");
  mem = new MemoryProvider({ currentUser: BOT, now: () => new Date((t += 1000)).toISOString() });
});

function service(actingAs?: string): SdlcService {
  return new SdlcService({
    tracker: mem,
    repo: mem,
    gates: new GateEngine(loadGatesConfig(), config.policy.selfApproval),
    roles: new RoleDirectory(config.roles, mem),
    documents: loadDocumentSchemas(),
    repoConfig: config,
    now: () => t,
    ...(actingAs ? { actingAs: { login: actingAs } } : {}),
  });
}

const form = (answers: Record<string, string>) =>
  Object.entries(answers)
    .map(([q, a]) => `### ${q}\n\n${a}`)
    .join("\n\n");

const featureForm = form({
  [INTAKE_FORM.feature.need]: "Respondents forget to finish long forms; owners want a reminder sent.",
  [INTAKE_FORM.feature.criteria]:
    "- Given a half-finished response, when a day passes, then the respondent gets one reminder email.\n- Given a finished response, when a day passes, then no reminder is sent.",
  [INTAKE_FORM.feature.other]: "_No response_",
});

const bugForm = form({
  [INTAKE_FORM.bug.happened]: "The export button does nothing.",
  [INTAKE_FORM.bug.steps]: "1. Open a form\n2. Click Export",
  [INTAKE_FORM.bug.expected]: "A CSV downloads.",
  [INTAKE_FORM.bug.environment]: "Firefox 140, v2.3.0",
  [INTAKE_FORM.bug.criteria]: "_No response_",
  [INTAKE_FORM.bug.other]: "_No response_",
});

const last = (ref: Parameters<MemoryProvider["commentsOf"]>[0]) => mem.commentsOf(ref).at(-1)!.body;

describe("intake form parsing", () => {
  it("reads a form's answers by question, treating 'No response' as empty", () => {
    const a = parseFormAnswers(featureForm)!;
    expect(a.get(INTAKE_FORM.feature.need.toLowerCase())).toMatch(/^Respondents forget/);
    expect(a.get(INTAKE_FORM.feature.other.toLowerCase())).toBe("");
    expect(parseFormAnswers("Just a description.\n\n### Some heading\n\ntext")).toBeNull();
  });

  it("reads criteria from bullets, numbers and AC ids, joining continuation lines", () => {
    expect(parseCriteriaLines("- Given a, when b,\n  then c.\n2. Given d, when e, then f.\n**AC-7:** Given g, when h, then i.")).toEqual([
      { id: "AC-1", text: "Given a, when b, then c." },
      { id: "AC-2", text: "Given d, when e, then f." },
      { id: "AC-7", text: "Given g, when h, then i." },
    ]);
  });

  it("turns a bug form into a summary with steps, expectation and environment", () => {
    const f = triageFields({ type: "bug", summary: bugForm, acceptanceCriteria: [], notes: "" });
    expect(f.fromForm).toBe(true);
    expect(f.summary).toBe(
      "The export button does nothing.\n\n**Steps to reproduce**\n\n1. Open a form\n2. Click Export\n\n**What should happen instead**\n\nA CSV downloads.\n\n**Environment and version:** Firefox 140, v2.3.0",
    );
    expect(f.acceptanceCriteria).toEqual([]);
  });

  it("leaves a body that is not a form as it is", () => {
    expect(triageFields({ type: "feature", summary: "Add dark mode.", acceptanceCriteria: [], notes: "" })).toMatchObject({ summary: "Add dark mode.", fromForm: false });
  });

  it("finds titles that share most of their words", () => {
    const others = [
      { ref: { id: "1", display: "#1" }, title: "Send reminder emails for unfinished forms" },
      { ref: { id: "2", display: "#2" }, title: "Dark mode" },
    ];
    expect(similarItems("Reminder emails for unfinished forms", others).map((o) => o.ref.display)).toEqual(["#1"]);
    expect(similarItems("Export", others)).toEqual([]);
  });
});

describe("triage", () => {
  it("records a filled-in feature form in intake, with its criteria, and thanks its author", async () => {
    const ref = mem.fileExternally({ title: "Remind respondents to finish", body: featureForm, author: DAVE });
    expect(await service().triage(ref)).toMatchObject({ status: "triaged", type: "feature", problems: [], duplicates: [] });
    const item = await mem.get(ref);
    expect(item.recordedStates).toBeUndefined();
    expect([item.state, item.flags]).toEqual(["intake", []]);
    expect(item.summary).toBe("Respondents forget to finish long forms; owners want a reminder sent.");
    expect(item.acceptanceCriteria.map((c) => c.id)).toEqual(["AC-1", "AC-2"]);
    expect(last(ref)).toMatch(/^\*\*SDLC\*\* triage: thanks @dave\. This is filed as a \*\*feature\*\* in `intake`/);
    expect(last(ref)).toContain("`/kw type bug`");
    expect(last(ref)).toContain(TRIAGE_MARKER);
  });

  it("asks for what is missing and flags the item needs-clarification", async () => {
    const ref = mem.fileExternally({ title: "Export does nothing", body: bugForm, type: "bug", author: DAVE });
    const r = await service().triage(ref);
    expect(r.problems).toEqual([expect.stringMatching(/^Acceptance criteria: the correct behaviour/)]);
    expect((await mem.get(ref)).flags).toEqual(["needs-clarification"]);
    expect(last(ref)).toContain("Before it can be worked on, it needs:\n- Acceptance criteria");
  });

  it("takes the type from the form used, when the form's label has not arrived", async () => {
    const ref = mem.fileExternally({ title: "Export does nothing", body: bugForm, author: DAVE }); // read as a feature
    expect(await service().triage(ref)).toMatchObject({ status: "triaged", type: "bug" });
    expect((await mem.get(ref)).type).toBe("bug");
    expect(last(ref)).toContain("filed as a **bug**");
  });

  it("names open items it may duplicate", async () => {
    mem.setCurrentUser({ login: "alice" });
    const { ref: first } = await service().create({
      type: "feature",
      title: "Reminder emails for unfinished forms",
      summary: "Reminders.",
      acceptanceCriteria: [{ id: "AC-1", text: "Given a half-finished response, when a day passes, then a reminder is sent." }],
    });
    mem.setCurrentUser(BOT);
    const ref = mem.fileExternally({ title: "Send reminder emails for unfinished forms", body: featureForm, author: DAVE });
    expect((await service().triage(ref)).duplicates).toEqual([first.display]);
    expect(last(ref)).toContain(`It may be the same as ${first.display} (Reminder emails for unfinished forms)`);
  });

  it("skips items the tools created, items triaged before, and closed ones; a dry run changes nothing", async () => {
    mem.setCurrentUser({ login: "alice" });
    const { ref: tooled } = await service().create({ type: "feature", title: "Tooled", summary: "x", acceptanceCriteria: [{ id: "AC-1", text: "Given a, when b, then c." }] });
    mem.setCurrentUser(BOT);
    expect(await service().triage(tooled)).toMatchObject({ status: "skipped", reason: "an SDLC work item already" });

    const ref = mem.fileExternally({ title: "Dark mode", body: "Please add dark mode.", author: DAVE });
    expect(await service().triage(ref, { dryRun: true })).toMatchObject({ status: "would-triage" });
    expect(mem.commentsOf(ref)).toEqual([]);
    expect((await mem.get(ref)).recordedStates).toEqual([]);
  });

  it("sweeps the last days' issues, or every open one", async () => {
    const old = mem.fileExternally({ title: "Old request", body: "From before adoption.", createdAt: "2026-10-01T09:00:00Z" });
    const recent = mem.fileExternally({ title: "Recent request", body: "This week." });
    expect((await service().triageRecent({ dryRun: true })).map((r) => r.ref.id)).toEqual([recent.id]);
    expect((await service().triageRecent()).map((r) => r.status)).toEqual(["triaged"]);
    expect((await service().triageRecent({ all: true })).map((r) => [r.ref.id, r.status])).toEqual([[old.id, "triaged"]]);
    expect(await service().triageRecent({ all: true })).toEqual([]);
  });

  it("does not thank an automation account that filed the issue", async () => {
    const ref = mem.fileExternally({ title: "Dependency alert", body: "Update a package.", author: BOT });
    await service().triage(ref);
    expect(last(ref)).toMatch(/^\*\*SDLC\*\* triage: This is filed/);
  });
});

describe("retype", () => {
  it("swaps a feature for a bug before work starts, by comment, with an audit line", async () => {
    const ref = mem.fileExternally({ title: "Export does nothing", body: "The export button does nothing.", author: DAVE });
    await service().triage(ref);
    expect(await service("carol").command(ref, "/kw type bug")).toEqual({ status: "done", verb: "type" });
    expect((await mem.get(ref)).type).toBe("bug");
    expect(last(ref)).toBe("**SDLC** type → bug (was feature) by @carol");
  });

  it("needs a role that may create the new type, and only before work starts", async () => {
    const ref = mem.fileExternally({ title: "Dark mode", body: "Please add dark mode.", type: "bug", author: DAVE });
    await service().triage(ref);
    const r = await service("carol").command(ref, "/kw type feature");
    expect(r).toMatchObject({ status: "refused", reasons: [expect.stringMatching(/needs role product-owner; carol has tester/)] });
    expect(await service("alice").command(ref, "/kw type task")).toMatchObject({ status: "refused", reasons: [expect.stringMatching(/^Say which: `\/kw type bug`/)] });
    expect((await mem.get(ref)).type).toBe("bug");

    mem.setCurrentUser({ login: "alice" });
    await service().retype(ref, "feature");
    expect((await mem.get(ref)).type).toBe("feature");
  });
});
