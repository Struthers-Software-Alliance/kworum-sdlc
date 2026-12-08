/**
 * The gate model end to end, played by a small team on the in-memory backend:
 * alice (product-owner, architect, engineer), bob (engineer), carol (tester): one person holding
 * several roles, as in small teams.
 */
import { beforeEach, describe, expect, it } from "vitest";
import {
  GateEngine,
  RoleDirectory,
  SdlcError,
  SdlcService,
  loadDocumentSchemas,
  lastActorInto,
  loadGatesConfig,
  parseRepoConfig,
  type WorkItemRef,
} from "@kworum-sdlc/core";
import { MemoryProvider } from "@kworum-sdlc/provider-memory";

const config = parseRepoConfig({
  tracker: { backend: "memory" },
  repo: { backend: "memory" },
  roles: {
    "product-owner": ["alice"],
    architect: ["alice"],
    engineer: ["alice", "bob"],
    tester: ["carol"],
  },
});

let mem: MemoryProvider;
let tick = 0;

beforeEach(() => {
  tick = 0;
  mem = new MemoryProvider({ currentUser: { login: "alice" }, now: () => `2026-12-03T10:00:${String(tick++).padStart(2, "0")}Z` });
});

/** A service acting as `login` (the service caches its user, so one per actor). */
function as(login: string, overrides: Record<string, "block" | "warn" | "off"> = {}): SdlcService {
  mem.setCurrentUser({ login });
  return new SdlcService({
    tracker: mem,
    repo: mem,
    gates: new GateEngine(loadGatesConfig(), overrides),
    roles: new RoleDirectory(config.roles, mem),
    documents: loadDocumentSchemas(),
    repoConfig: config,
  });
}

const feature = {
  type: "feature" as const,
  title: "Reminder before progress expires",
  summary: "Respondents get a reminder.",
  acceptanceCriteria: [{ id: "AC-1", text: "Given unfinished progress, when 24h remain, then a reminder is sent." }],
  references: ["REG-13"],
};

async function refused(p: Promise<unknown>): Promise<string[]> {
  try {
    await p;
  } catch (e) {
    if (e instanceof SdlcError) return e.reasons;
    throw e;
  }
  throw new Error("expected a refusal");
}

async function readyFeature(): Promise<WorkItemRef> {
  const { ref } = await as("alice").create(feature);
  await as("alice").transition(ref, "mark-ready");
  return ref;
}

describe("the full lifecycle of a feature", () => {
  it("goes intake → released with the right owner at every step", async () => {
    const { ref } = await as("alice").create(feature);
    expect((await mem.get(ref)).state).toBe("intake");

    await as("alice").transition(ref, "mark-ready");
    expect(await mem.get(ref)).toMatchObject({ state: "ready", owner: null });

    const accepted = await as("bob").transition(ref, "accept");
    expect(accepted.item).toMatchObject({ state: "development", owner: { login: "bob" } });
    expect(accepted.evaluation.warnings).toEqual([]);

    // submit-for-review needs a pull request that references the item
    expect(await refused(as("bob").transition(ref, "submit-for-review"))).toEqual([
      "No open or merged pull request references this item.",
    ]);
    await mem.createBranch("feature/issue-1-reminder");
    const pr = await mem.openPullRequest({ branch: "feature/issue-1-reminder", title: "#1: reminders", body: "…", closes: [ref] });
    await as("bob").transition(ref, "submit-for-review");

    // merging is automation's job, not a person's
    expect((await refused(as("bob").transition(ref, "merge")))[0]).toMatch(/happens automatically/);
    mem.mergePullRequest(pr, [{ login: "alice" }]);
    const merged = await as("ci-bot").transition(ref, "merge", { system: true });
    expect(merged.item).toMatchObject({ state: "testing", owner: { login: "carol" } }); // the only tester

    // passing needs a recorded run of the merged manual test script (ADR-006)
    expect((await refused(as("carol").transition(ref, "test-pass")))[0]).toMatch(/No validation report is linked/);
    await as("bob").update(ref, { references: ["REG-13", `docs/sdlc/work/${ref.id}/`] });
    mem.setFile(`docs/sdlc/work/${ref.id}/validation-report.md`, "## Manual Test Script\n\n| Step | Criterion | Action | Expected result |\n|---|---|---|---|\n| 1 | AC-1 | Wait | A reminder |\n");
    expect((await refused(as("carol").transition(ref, "test-pass")))[0]).toMatch(/No test run has been recorded/);
    await as("carol").recordTestRun(ref, { environment: "local", steps: [{ step: 1, result: "pass", observed: "The reminder arrived." }] });
    const tested = await as("carol").transition(ref, "test-pass");
    expect(tested.item).toMatchObject({ state: "uat", owner: { login: "alice" } }); // whoever marked it ready

    const uat = await as("alice").transition(ref, "uat-pass");
    expect(uat.item).toMatchObject({ state: "uat", flags: ["uat-passed"], owner: null });

    const released = await as("ci-bot").transition(ref, "release", { system: true });
    expect(released.item.state).toBe("released");

    const states = (await mem.history(ref)).flatMap((e) => (e.kind === "state-changed" ? [e.to] : []));
    expect(states).toEqual(["intake", "ready", "development", "review", "testing", "uat", "released"]);
  });

  it("does not record an owner change when nobody owned it and nobody will", async () => {
    const { ref } = await as("alice").create(feature);
    await as("alice").transition(ref, "mark-ready"); // owner rule: none, already unowned
    expect((await mem.history(ref)).filter((e) => e.kind === "owner-changed")).toEqual([]);
  });

  it("writes an audit comment for every transition", async () => {
    const ref = await readyFeature();
    await as("bob").transition(ref, "accept", { comment: "Taking this one." });
    const last = mem.commentsOf(ref).at(-1)!;
    expect(last.body).toBe("**SDLC** `accept`: `ready` → `development` by @bob · owner: @bob\n\n> Taking this one.");
  });
});

describe("roles", () => {
  it("only product owners mark items ready", async () => {
    const { ref } = await as("alice").create(feature);
    expect(await refused(as("bob").transition(ref, "mark-ready"))).toEqual([
      "mark-ready needs role product-owner; bob has engineer.",
    ]);
  });

  it("testers cannot accept, and people with no role are told so", async () => {
    const ref = await readyFeature();
    expect(await refused(as("carol").transition(ref, "accept"))).toEqual(["accept needs role engineer; carol has tester."]);
    expect(await refused(as("stranger").transition(ref, "accept"))).toEqual([
      "accept needs role engineer; stranger has no SDLC roles.",
    ]);
  });

  it("controls who may create each type", async () => {
    expect(await refused(as("carol").create(feature))).toEqual([
      "Creating a feature needs role product-owner; carol has tester.",
    ]);
    const bug = await as("carol").create({ ...feature, type: "bug", title: "Reminder sent twice" });
    expect((await mem.get(bug.ref)).state).toBe("intake");
  });
});

describe("preconditions", () => {
  it("requires acceptance criteria before mark-ready", async () => {
    const { ref } = await as("alice").create({ ...feature, acceptanceCriteria: [] });
    expect(await refused(as("alice").transition(ref, "mark-ready"))).toEqual([
      "Acceptance criteria are required (Given/When/Then).",
    ]);
  });

  it("reject needs a comment, returns the item to its PO with needs-clarification; mark-ready clears it", async () => {
    const ref = await readyFeature();
    expect(await refused(as("bob").transition(ref, "reject"))).toEqual([
      "A comment is required for this transition (say why).",
    ]);
    await as("bob").transition(ref, "reject", { comment: "AC-1: which timezone is '24h' in?" });
    expect(await mem.get(ref)).toMatchObject({ state: "intake", flags: ["needs-clarification"], owner: { login: "alice" } });

    await as("alice").transition(ref, "mark-ready");
    expect((await mem.get(ref)).flags).toEqual([]);
  });

  it("will not accept while a blocking item is still in requirements", async () => {
    const blocker = await readyFeature();
    const { ref } = await as("alice").create({ ...feature, title: "Depends", links: [{ kind: "blocked-by", ref: blocker }] });
    await as("alice").transition(ref, "mark-ready");
    expect(await refused(as("bob").transition(ref, "accept"))).toEqual([
      "Blocked by items not yet in development: #1 (ready).",
    ]);
    await as("bob").transition(blocker, "accept");
    await expect(as("bob").transition(ref, "accept")).resolves.toBeTruthy();
  });

  it("explains a wrong starting state", async () => {
    const { ref } = await as("alice").create(feature);
    expect(await refused(as("bob").transition(ref, "accept"))).toEqual([
      '#1 is in "intake"; accept needs one of: ready, design.',
    ]);
  });

  it("release needs a passed UAT", async () => {
    const ref = await readyFeature();
    await mem.setState(ref, "uat");
    expect(await refused(as("ci").transition(ref, "release", { system: true }))).toEqual([
      "The item must carry the uat-passed flag.",
    ]);
  });
});

describe("separation of duties", () => {
  it("counts an item created in a state as moved there by the owner its creation rule named", () => {
    const ref = { backend: "memory" as const, id: "9", display: "#9" };
    const at = "2026-12-03T10:00:00Z";
    const created = [
      { kind: "created" as const, ref, actor: { login: "carol" }, at },
      { kind: "state-changed" as const, ref, from: null, to: "development" as const, actor: { login: "carol" }, at },
    ];
    expect(lastActorInto([...created, { kind: "owner-changed", ref, owner: { login: "bob" }, actor: { login: "carol" }, at }], "development")).toEqual({ login: "bob" });
    expect(lastActorInto(created, "development")).toEqual({ login: "carol" });
    // A later move into the state is that mover's.
    expect(lastActorInto([...created, { kind: "state-changed", ref, from: "development", to: "review", actor: { login: "bob" }, at }, { kind: "state-changed", ref, from: "review", to: "development", actor: { login: "alice" }, at }], "development")).toEqual({ login: "alice" });
  });

  it("warns (by default) when the PO who readied an item accepts it as engineer", async () => {
    const ref = await readyFeature(); // alice readied it
    const r = await as("alice").transition(ref, "accept");
    expect(r.evaluation.warnings).toEqual(['Separation of duties: alice also moved this item into "ready".']);
    expect(mem.commentsOf(ref).at(-1)!.body).toContain("⚠️ Separation of duties");
  });

  it("can be tightened to block by repo policy", async () => {
    const ref = await readyFeature();
    expect(await refused(as("alice", { accept: "block" }).transition(ref, "accept"))).toEqual([
      'Separation of duties: alice also moved this item into "ready". Someone else must perform accept.',
    ]);
  });
});

describe("tasks and defects", () => {
  it("a task starts in development, owned by its creator, and needs a Definition of Done", async () => {
    expect(await refused(as("bob").create({ type: "task", title: "Upgrade pg", summary: "Bump." }))).toEqual([
      "A task needs a Definition of Done checklist.",
    ]);
    const { ref } = await as("bob").create({
      type: "task",
      title: "Upgrade pg",
      summary: "Bump.",
      definitionOfDone: [{ text: "Tests pass", done: false }],
    });
    expect(await mem.get(ref)).toMatchObject({ state: "development", owner: { login: "bob" } });
  });

  it("a defect needs a parent and goes to whoever built the parent", async () => {
    const parent = await readyFeature();
    await as("bob").transition(parent, "accept");
    const defect = { type: "defect" as const, title: "Reminder wording", summary: "Typo.", acceptanceCriteria: [{ id: "AC-1", text: "Given…" }] };
    expect(await refused(as("carol").create(defect))).toEqual(["A parent item link is required."]);
    const { ref } = await as("carol").create({ ...defect, links: [{ kind: "parent", ref: parent }] });
    expect(await mem.get(ref)).toMatchObject({ state: "development", owner: { login: "bob" } });
  });
});

describe("view", () => {
  it("lists the transitions open to the current user, with reasons for the closed ones", async () => {
    const ref = await readyFeature();
    const v = await as("bob").view(ref);
    expect(v.gate).toBe("Requirements");
    const byName = Object.fromEntries(v.transitions.map((t) => [t.transition, t]));
    expect(byName.accept?.allowed).toBe(true);
    expect(byName["request-design"]?.allowed).toBe(false);
    expect(byName.reject?.reasons).toEqual(["A comment is required for this transition (say why)."]);
  });
});
