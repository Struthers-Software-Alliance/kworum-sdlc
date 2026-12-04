/**
 * Initiative planning (plan Phase 1): stage documents gate the initiative, and a reviewed backlog
 * plan becomes work items under it. alice is product owner and architect, bob an engineer.
 */
import { beforeEach, describe, expect, it } from "vitest";
import {
  GateEngine,
  RoleDirectory,
  SdlcError,
  SdlcService,
  creationOrder,
  documentPath,
  loadDocumentSchemas,
  loadGatesConfig,
  parseBacklog,
  parseRepoConfig,
  recordWorkItem,
  reviewCriteria,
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
  mem = new MemoryProvider({ currentUser: { login: "alice" }, now: () => `2026-12-03T11:00:${String(tick++).padStart(2, "0")}Z` });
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

async function refused(p: Promise<unknown>): Promise<string> {
  try {
    await p;
  } catch (e) {
    if (e instanceof SdlcError) return e.reasons.join(" ");
    throw e;
  }
  throw new Error("expected a refusal");
}

const doc = (sections: string[]) => sections.map((s) => `## ${s}\n\nSomething about ${s}.\n`).join("\n");
const SUMMARY = doc(["Overview", "Glossary", "User Roles and Workflows", "Capabilities", "Integrations", "Business Constraints", "Scope and Boundaries", "Blockers", "Next Steps"]);
const ARCHITECTURE = doc(["Context", "Decisions", "Components", "Data", "Security", "Observability", "Alternatives Considered", "Risks", "Open Questions"]);
const FOLDER = "docs/sdlc/reminders/";

async function newInitiative(): Promise<WorkItemRef> {
  const { ref } = await as("alice").create({ type: "initiative", title: "Reminders", summary: "Remind respondents.", references: [FOLDER] });
  return ref;
}

describe("initiative gates", () => {
  it("summary-complete needs the Initiative Summary merged and complete, then hands to the architect", async () => {
    const init = await newInitiative();
    expect(await refused(as("alice").transition(init, "summary-complete"))).toMatch(
      /Initiative Summary \(docs\/sdlc\/reminders\/initiative-summary\.md\) is not on the default branch yet: merge its pull request/,
    );

    mem.setFile(`${FOLDER}initiative-summary.md`, doc(["Overview", "Glossary"]));
    expect(await refused(as("alice").transition(init, "summary-complete"))).toMatch(/is incomplete: Missing section "## User Roles and Workflows"/);

    mem.setFile(`${FOLDER}initiative-summary.md`, SUMMARY);
    const r = await as("alice").transition(init, "summary-complete");
    expect(r.item.state).toBe("design");
    expect(r.owner?.login).toBe("alice"); // the single architect
  });

  it("an initiative without a document reference says how to link one", async () => {
    const { ref } = await as("alice").create({ type: "initiative", title: "Bare", summary: "No folder." });
    expect(await refused(as("alice").transition(ref, "summary-complete"))).toMatch(/No Initiative Summary is linked: add the document's path/);
  });

  it("features under an initiative cannot be accepted until its architecture is approved", async () => {
    const init = await newInitiative();
    mem.setFile(`${FOLDER}initiative-summary.md`, SUMMARY);
    await as("alice").transition(init, "summary-complete");

    const { ref: f } = await as("alice").create({
      type: "feature",
      title: "Send a reminder",
      summary: "…",
      acceptanceCriteria: [{ id: "AC-1", text: "Given progress, when 24h remain, then a reminder is sent." }],
      links: [{ kind: "parent", ref: init }],
    });
    await as("alice").transition(f, "mark-ready");
    expect(await refused(as("bob").transition(f, "accept"))).toMatch(/parent initiative #1 has not started delivery: its architecture is not approved yet/);

    expect(await refused(as("alice").transition(init, "approve-architecture"))).toMatch(/Architecture Proposal .* is not on the default branch/);
    mem.setFile(`${FOLDER}architecture-proposal.md`, ARCHITECTURE);
    const approved = await as("alice").transition(init, "approve-architecture");
    expect(approved.item.state).toBe("development");
    expect(approved.owner?.login).toBe("alice"); // whoever completed the summary leads delivery

    expect((await as("bob").transition(f, "accept")).item.state).toBe("development");
  });

  it("revise-summary sends the initiative back to its product owner with the question", async () => {
    const init = await newInitiative();
    mem.setFile(`${FOLDER}initiative-summary.md`, SUMMARY);
    await as("alice").transition(init, "summary-complete");
    expect(await refused(as("bob").transition(init, "revise-summary"))).toMatch(/comment is required/);
    const r = await as("bob").transition(init, "revise-summary", { comment: "Who receives reminders: respondents or owners?" });
    expect(r.item.state).toBe("intake");
    expect(r.item.flags).toContain("needs-clarification");
    expect(r.owner?.login).toBe("alice");
  });

  it("complete needs every child released or cancelled", async () => {
    const init = await newInitiative();
    mem.setFile(`${FOLDER}initiative-summary.md`, SUMMARY);
    mem.setFile(`${FOLDER}architecture-proposal.md`, ARCHITECTURE);
    await as("alice").transition(init, "summary-complete");
    await as("alice").transition(init, "approve-architecture");
    expect(await refused(as("alice").transition(init, "complete"))).toMatch(/no work items under this initiative/);

    const { ref: f } = await as("alice").create({ type: "feature", title: "Child", summary: "…", links: [{ kind: "parent", ref: init }] });
    expect(await refused(as("alice").transition(init, "complete"))).toMatch(/1 work item\(s\) are not released or cancelled: #2 \(intake\)/);
    await as("alice").transition(f, "cancel", { comment: "Not needed." });
    expect((await as("alice").transition(init, "complete")).item.state).toBe("released");
  });

  it("feature transitions no longer apply to initiatives", async () => {
    const init = await newInitiative();
    const names = (await as("alice").view(init)).transitions.map((t) => t.transition).sort();
    expect(names).toEqual(["cancel", "summary-complete"]);
  });
});

describe("documentPath", () => {
  it("finds a named file, else the document in a folder reference", () => {
    expect(documentPath(["REQ-1", "docs/x/initiative-summary.md#overview"], "initiative-summary")).toBe("docs/x/initiative-summary.md");
    expect(documentPath(["docs/sdlc/a/"], "architecture-proposal")).toBe("docs/sdlc/a/architecture-proposal.md");
    expect(documentPath(["REQ-1"], "initiative-summary")).toBeNull();
  });
});

const PLAN = `# Backlog: Reminders

Initiative: #1

## F1: Send a reminder
Type: feature
Priority: high
Blocked by: F2
References: docs/sdlc/reminders/initiative-summary.md#capabilities, REQ-4

Respondents with unfinished progress get one reminder.

### Acceptance criteria
- Given unfinished progress, when 24 hours remain, then one reminder email is sent.
- Given a reminder was sent, when another hour passes,
  then no second reminder is sent.

## F2: Reminder settings
Type: feature

Owners choose whether reminders are sent.

### Acceptance criteria
1. Given an owner, when they turn reminders off, then no reminders are sent for that form.

### Notes
Default: on.

## T1: Schedule the reminder job
Type: task
Blocked by: #9

Run the reminder check every hour.

### Definition of Done
- [ ] The job runs hourly
- [x] Logged

## Questions for the product owner

1. Who signs the email?
Type: not a field here
`;

describe("backlog plan files", () => {
  it("parses items, fields, criteria, DoD and notes", () => {
    const plan = parseBacklog(PLAN);
    expect(plan.errors).toEqual([]);
    expect(plan.title).toBe("Reminders");
    expect(plan.initiative).toBe("#1");
    const [f1, f2, t1] = plan.items;
    expect(f1).toMatchObject({ id: "F1", type: "feature", priority: "high", blockedBy: ["F2"], references: ["docs/sdlc/reminders/initiative-summary.md#capabilities", "REQ-4"] });
    expect(f1!.summary).toBe("Respondents with unfinished progress get one reminder.");
    expect(f1!.acceptanceCriteria.map((c) => c.id)).toEqual(["AC-1", "AC-2"]);
    expect(f1!.acceptanceCriteria[1]!.text).toBe("Given a reminder was sent, when another hour passes, then no second reminder is sent.");
    expect(f2!.notes).toBe("Default: on.");
    expect(t1!.definitionOfDone).toEqual([{ text: "The job runs hourly", done: false }, { text: "Logged", done: true }]);
    expect(creationOrder(plan.items).map((i) => i.id)).toEqual(["F2", "F1", "T1"]);
  });

  it("reads a foundation plan: tasks between its framing sections", () => {
    const plan = parseBacklog(`# Foundation: Booking service

Initiative: #7

## Summary

The bootstrap tasks for the approved architecture.

## T1: Scaffold the application
Type: task
Priority: critical

The repository's skeleton.

### Definition of Done
- [ ] Builds and lints in CI

## T2: Database access and migrations
Type: task
Priority: critical
Blocked by: T1

Typed access and the first migration.

### Definition of Done
- [ ] Migrations run in the pipeline

## Dependencies

T1 first; T2 after it.

## Out of scope

Features: they come from the backlog plan.
`);
    expect(plan.errors).toEqual([]);
    expect(plan.initiative).toBe("#7");
    expect(plan.items.map((i) => [i.id, i.type, i.priority, i.blockedBy])).toEqual([
      ["T1", "task", "critical", []],
      ["T2", "task", "critical", ["T1"]],
    ]);
    expect(plan.items[1]!.summary).toBe("Typed access and the first migration.");
  });

  it("reports every problem with the item it belongs to", () => {
    const plan = parseBacklog(`Initiative: #1

## A1: Missing pieces
Priority: urgent
Blocked by: Z9

## A2: Loop one
Type: feature
Blocked by: A3

Summary.

### Acceptance criteria
- Given a, when b, then c.

## A3: Loop two
Type: task
Blocked by: A2

Summary.

## Not an item
`);
    expect(plan.errors).toEqual(
      expect.arrayContaining([
        expect.stringMatching(/^Line \d+: "## Not an item" is not an item heading/),
        'A1: Priority "urgent" is not one of critical, high, normal, low.',
        'A1: "Type:" is missing (feature, bug or task).',
        "A1: a summary paragraph is required under the fields.",
        'A1: a feature needs "### Acceptance criteria" (Given/When/Then).',
        'A1: "Blocked by: Z9" is neither an item in this plan nor a work item reference.',
        'A3: a task needs a "### Definition of Done" checklist.',
        "Blocked-by cycle: A2 → A3 → A2.",
      ]),
    );
  });

  it("records created work items in the plan, keeping the rest of the text", () => {
    const once = recordWorkItem(PLAN, "F2", "#12");
    expect(once).toContain("## F2: Reminder settings\nType: feature\nWork item: #12\n");
    const twice = recordWorkItem(once, "F2", "#13");
    expect(twice).toContain("Work item: #13");
    expect(twice).not.toContain("#12");
    expect(parseBacklog(twice).items.find((i) => i.id === "F2")!.workItem).toBe("#13");
  });
});

describe("createBacklog", () => {
  async function readyInitiative(): Promise<WorkItemRef> {
    const init = await newInitiative();
    mem.setFile(`${FOLDER}initiative-summary.md`, SUMMARY);
    await as("alice").transition(init, "summary-complete");
    return init;
  }
  const blocker = async () => (await as("alice").create({ type: "bug", title: "Existing blocker", summary: "…" })).ref;

  it("refuses while the Initiative Summary is unfinished, creating nothing", async () => {
    await newInitiative();
    const r = await as("alice").createBacklog(parseBacklog(PLAN));
    expect(r.errors).toContain("#1 is still in intake: finish its Initiative Summary (summary-complete) before creating its backlog.");
    expect(await mem.query({})).toHaveLength(1);
  });

  it("dry run validates without writing; then creates in order with links and marks features ready", async () => {
    await readyInitiative();
    await blocker(); // #2
    const plan = parseBacklog(PLAN.replace("Blocked by: #9", "Blocked by: #2"));

    const dry = await as("alice").createBacklog(plan, { dryRun: true });
    expect(dry.errors).toEqual([]);
    expect(dry.items.map((i) => i.action)).toEqual(["create", "create", "create"]);
    expect(await mem.query({})).toHaveLength(2);

    const recorded: string[] = [];
    const r = await as("alice").createBacklog(plan, { markReady: true, onCreated: (i, ref) => void recorded.push(`${i.id}=${ref.display}`) });
    expect(r.errors).toEqual([]);
    expect(recorded).toEqual(["F2=#3", "F1=#4", "T1=#5"]);
    expect(r.items.map((i) => [i.id, i.action, i.ref, i.state])).toEqual([
      ["F1", "created", "#4", "ready"],
      ["F2", "created", "#3", "ready"],
      ["T1", "created", "#5", "development"],
    ]);
    const f1 = await mem.get({ backend: "memory", id: "4", display: "#4" });
    expect(f1.links).toEqual(
      expect.arrayContaining([
        { kind: "parent", ref: expect.objectContaining({ id: "1" }) },
        { kind: "blocked-by", ref: expect.objectContaining({ id: "3" }) },
      ]),
    );
    expect(f1.references).toContain("REQ-4");
  });

  it("skips items already created, so a failed run can be repeated", async () => {
    await readyInitiative();
    await blocker();
    let text = PLAN.replace("Blocked by: #9", "Blocked by: #2");
    text = recordWorkItem(text, "F2", "#2");
    const r = await as("alice").createBacklog(parseBacklog(text), { dryRun: true });
    expect(r.items.map((i) => i.action)).toEqual(["create", "skip-existing", "create"]);
  });

  it("checks roles and existing blockers before creating anything", async () => {
    await readyInitiative();
    const r = await as("bob").createBacklog(parseBacklog(PLAN));
    expect(r.errors).toEqual([
      "Creating features needs role product-owner; bob has engineer.",
      "Blocked-by #9 is not an existing work item.",
    ]);
    expect(await mem.query({})).toHaveLength(1);
  });

  it("passes on criteria warnings without blocking", async () => {
    await readyInitiative();
    const vague = parseBacklog(`Initiative: #1

## F1: Fast export
Type: feature

Export quickly.

### Acceptance criteria
- The export is fast.
`);
    const r = await as("alice").createBacklog(vague, { dryRun: true });
    expect(r.errors).toEqual([]);
    expect(r.warnings).toEqual(["F1 AC-1: Not in Given/When/Then form.", 'F1 AC-1: "fast" is vague: say what is observed or measured.']);
  });
});

describe("reviewCriteria", () => {
  it("flags shape, vague words, ambiguity, placeholders and duplicates", () => {
    expect(
      reviewCriteria([
        { id: "AC-1", text: "Given a form, when it is saved, then it appears in the list within 2 seconds." },
        { id: "AC-2", text: "Given a form, when it loads, then it is user-friendly." },
        { id: "AC-3", text: "Given a draft and/or a form, when saved, then TBD." },
        { id: "AC-4", text: "Given a form, when it is saved, then it appears in the list within 2 seconds." },
      ]),
    ).toEqual([
      { criterion: "AC-2", problem: '"user-friendly" is vague: say what is observed or measured.' },
      { criterion: "AC-3", problem: '"and/or" is ambiguous: split it, or say which.' },
      { criterion: "AC-3", problem: "Contains an open placeholder (TBD/TODO)." },
      { criterion: "AC-4", problem: "Duplicates AC-1." },
    ]);
  });
});
