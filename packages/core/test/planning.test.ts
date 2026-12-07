/**
 * Planning status (plan Phase 7, item 5): where an initiative's planning stands, step by step,
 * for `/kw:plan`. alice is product owner and architect, bob an engineer, carol a tester.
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
  renderPlanStatus,
  reviewBranch,
  type PlanStatus,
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
  mem = new MemoryProvider({ currentUser: { login: "alice" }, now: () => `2026-12-07T11:00:${String(tick++).padStart(2, "0")}Z` });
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

const doc = (sections: string[]) => sections.map((s) => `## ${s}\n\nSomething about ${s}.\n`).join("\n");
const SUMMARY = doc(["Overview", "Glossary", "User Roles and Workflows", "Capabilities", "Integrations", "Business Constraints", "Scope and Boundaries", "Blockers", "Next Steps"]);
const ARCHITECTURE = doc(["Context", "Decisions", "Components", "Data", "Security", "Observability", "Alternatives Considered", "Risks", "Open Questions"]);
const FOLDER = "docs/sdlc/reminders/";

async function newInitiative(): Promise<WorkItemRef> {
  const { ref } = await as("alice").create({ type: "initiative", title: "Reminders", summary: "Remind respondents.", references: [FOLDER] });
  return ref;
}

async function plan(login: string, ref?: WorkItemRef): Promise<PlanStatus> {
  const [p] = await as(login).planStatus(ref);
  return p!;
}

const statuses = (p: PlanStatus) => Object.fromEntries(p.steps.map((s) => [s.key, s.status]));

describe("planStatus", () => {
  it("starts with the Initiative Summary, for the product owner", async () => {
    const init = await newInitiative();
    const p = await plan("alice", init);
    expect(statuses(p)).toEqual({ summary: "write", architecture: "later", backlog: "later", foundation: "later", infrastructure: "later", close: "later" });
    expect(p.next).toMatchObject({ key: "summary", skill: "plan-initiative", canDo: true, document: `${FOLDER}initiative-summary.md` });
    expect((await plan("bob", init)).next).toMatchObject({ key: "summary", canDo: false });
  });

  it("follows the summary from its review branch to merged to finished", async () => {
    const init = await newInitiative();
    const branch = reviewBranch(FOLDER, "summary");
    expect(branch).toBe("docs/reminders-summary");

    mem.setFile(`${FOLDER}initiative-summary.md`, SUMMARY, branch);
    let p = await plan("alice", init);
    expect(p.steps[0]).toMatchObject({ status: "review" });
    expect(p.steps[0]!.detail).toContain("docs/reminders-summary");
    expect(p.next?.key).toBe("summary"); // nothing else to take yet: wait for the review

    mem.setFile(`${FOLDER}initiative-summary.md`, SUMMARY);
    p = await plan("alice", init);
    expect(p.steps[0]).toMatchObject({ status: "finish" });
    expect(p.steps[0]!.detail).toContain("summary-complete");

    await as("alice").transition(init, "summary-complete");
    p = await plan("alice", init);
    expect(statuses(p)).toMatchObject({ summary: "done", architecture: "write", backlog: "write", foundation: "later" });
    expect(p.next).toMatchObject({ key: "architecture", skill: "propose-architecture" });
    expect((await plan("bob", init)).next).toMatchObject({ key: "architecture", canDo: true }); // an engineer can propose it
  });

  it("sends a summary back for revision when design asks questions", async () => {
    const init = await newInitiative();
    mem.setFile(`${FOLDER}initiative-summary.md`, SUMMARY);
    await as("alice").transition(init, "summary-complete");
    await as("bob").transition(init, "revise-summary", { comment: "Who receives reminders?" });
    const p = await plan("alice", init);
    expect(p.steps[0]).toMatchObject({ status: "write" });
    expect(p.steps[0]!.detail).toMatch(/Sent back/);
  });

  it("has the architect approve a merged proposal, then opens the optional steps", async () => {
    const init = await newInitiative();
    mem.setFile(`${FOLDER}initiative-summary.md`, SUMMARY);
    await as("alice").transition(init, "summary-complete");

    mem.setFile(`${FOLDER}architecture-proposal.md`, ARCHITECTURE);
    let p = await plan("bob", init);
    expect(p.steps[1]).toMatchObject({ status: "finish", roles: ["architect"], canDo: false });

    await as("alice").transition(init, "approve-architecture");
    p = await plan("alice", init);
    expect(statuses(p)).toMatchObject({ architecture: "done", backlog: "write", foundation: "write", infrastructure: "write" });
    expect(p.next?.key).toBe("backlog"); // optional steps never come first

    mem.setFile(`${FOLDER}infrastructure-request.md`, "## Request\n", reviewBranch(FOLDER, "infrastructure"));
    expect(statuses(await plan("alice", init)).infrastructure).toBe("review");
    mem.setFile(`${FOLDER}infrastructure-request.md`, "## Request\n");
    expect(statuses(await plan("alice", init)).infrastructure).toBe("done");
  });

  it("creates the backlog from its plan, then closes the initiative when the work under it is done", async () => {
    const init = await newInitiative();
    mem.setFile(`${FOLDER}initiative-summary.md`, SUMMARY);
    mem.setFile(`${FOLDER}architecture-proposal.md`, ARCHITECTURE);
    await as("alice").transition(init, "summary-complete");
    await as("alice").transition(init, "approve-architecture");

    mem.setFile(`${FOLDER}backlog-plan.md`, "## Features\n", reviewBranch(FOLDER, "backlog"));
    let p = await plan("alice", init);
    expect(p.steps[2]).toMatchObject({ status: "create", skill: "create-backlog" });
    expect(p.steps[2]!.detail).toContain("docs/reminders-backlog");

    const { ref: f } = await as("alice").create({ type: "feature", title: "Send a reminder", summary: "…", links: [{ kind: "parent", ref: init }] });
    p = await plan("alice", init);
    expect(statuses(p)).toMatchObject({ backlog: "done", close: "later" });
    expect(p.steps[5]!.detail).toBe("0 of 1 item(s) under it finished.");
    expect(p.children).toEqual([{ type: "feature", open: 1, done: 0 }]);
    expect(p.next).toBeNull(); // the work is in delivery: nothing to plan

    await as("alice").transition(f, "cancel", { comment: "Not needed." });
    p = await plan("alice", init);
    expect(p.next).toMatchObject({ key: "close", status: "close", skill: "complete" });
    expect(renderPlanStatus(p)).toContain(`kw transition ${init.display} complete`);

    await as("alice").transition(init, "complete");
    expect(statuses(await plan("alice", init)).close).toBe("done");
  });

  it("lists every open initiative without a ref, and refuses other item types", async () => {
    await newInitiative();
    const { ref: other } = await as("alice").create({ type: "initiative", title: "Exports", summary: "Export responses." });
    await as("alice").create({ type: "feature", title: "Loose", summary: "No parent." });
    const all = await as("alice").planStatus();
    expect(all.map((p) => p.initiative.title)).toEqual(["Reminders", "Exports"]);

    const bare = all.find((p) => p.initiative.ref === other.display)!;
    expect(bare.folder).toBeNull();
    expect(bare.steps[0]!.document).toBeUndefined();

    try {
      await as("alice").planStatus("#3");
      throw new Error("expected a refusal");
    } catch (e) {
      expect(e).toBeInstanceOf(SdlcError);
      expect((e as SdlcError).message).toMatch(/#3 is a feature/);
    }
  });

  it("renders one line per step and the next", async () => {
    const init = await newInitiative();
    const text = renderPlanStatus(await plan("alice", init));
    expect(text.split("\n")[0]).toBe("#1 Reminders (`intake`)");
    expect(text).toContain("→ Initiative Summary: Turn the notes");
    expect(text).toContain("(product-owner: /kw:plan-initiative)");
    expect(text).toContain("· Foundation tasks (optional)");
    expect(text.trim().endsWith("Next: Initiative Summary.")).toBe(true);
  });
});
