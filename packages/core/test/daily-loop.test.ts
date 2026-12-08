/**
 * Phase 2, the daily loop: the engineers' queue, what a merged pull request triggers, the roadmap
 * export and the gate guard. Same small team as lifecycle.test.ts: alice (product-owner,
 * architect, engineer), bob (engineer), carol (tester).
 */
import { beforeEach, describe, expect, it } from "vitest";
import {
  GateEngine,
  RoleDirectory,
  SdlcService,
  commandSegments,
  exportRoadmap,
  formatJson,
  guardCommand,
  itemIdFromBranch,
  loadDocumentSchemas,
  loadGatesConfig,
  parseRepoConfig,
  pushTargets,
  roadmapState,
  type GuardContext,
  type PullRequestInfo,
  type State,
  type WorkItem,
  type WorkItemDraft,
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
  mem = new MemoryProvider({ currentUser: { login: "alice" }, now: () => `2026-12-03T10:00:${String(tick++).padStart(2, "0")}Z` });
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

function draft(title: string, extra: Partial<WorkItemDraft> = {}): WorkItemDraft {
  return {
    type: "feature",
    title,
    summary: `${title}.`,
    acceptanceCriteria: [{ id: "AC-1", text: `Given a form, when ${title.toLowerCase()}, then the respondent sees it within 2 seconds.` }],
    ...extra,
  };
}

async function ready(title: string, extra: Partial<WorkItemDraft> = {}): Promise<WorkItemRef> {
  const { ref } = await as("alice").create(draft(title, extra));
  await as("alice").transition(ref, "mark-ready");
  return ref;
}

/** An accepted item with an open pull request, moved to review. */
async function inReview(title: string): Promise<{ ref: WorkItemRef; pr: Awaited<ReturnType<MemoryProvider["openPullRequest"]>> }> {
  const ref = await ready(title);
  await as("bob").transition(ref, "accept");
  const branch = `feature/issue-${ref.id}-x`;
  await mem.createBranch(branch);
  const pr = await mem.openPullRequest({ branch, title: `${ref.display}: ${title}`, body: "…", closes: [ref] });
  await as("bob").transition(ref, "submit-for-review");
  return { ref, pr };
}

describe("the engineers' queue (accept)", () => {
  it("lists ready work most urgent first: priority, then type, then age", async () => {
    const low = await ready("Low feature", { priority: "low" });
    const feature = await ready("Normal feature");
    const bug = await ready("Normal bug", { type: "bug" });
    const urgent = await ready("Critical feature", { priority: "critical" });
    const queue = await as("bob").queue("accept", { states: ["ready"] });
    expect(queue.map((e) => e.item.ref.id)).toEqual([urgent.id, bug.id, feature.id, low.id]);
    expect(queue.every((e) => e.evaluation.allowed)).toBe(true);
  });

  it("says why an item cannot be accepted yet, and flags weak criteria", async () => {
    const first = await ready("First");
    const second = await ready("Second", {
      links: [{ kind: "blocked-by", ref: first }],
      acceptanceCriteria: [{ id: "AC-1", text: "It works properly." }],
    });
    const entry = (await as("bob").queue("accept", { states: ["ready"] })).find((e) => e.item.ref.id === second.id)!;
    expect(entry.evaluation.allowed).toBe(false);
    expect(entry.evaluation.reasons.join(" ")).toMatch(/#?1/);
    expect(entry.criteriaFindings.length).toBeGreaterThan(0);
  });

  it("is evaluated for the person asking: a tester cannot accept", async () => {
    await ready("Something");
    const [entry] = await as("carol").queue("accept", { states: ["ready"] });
    expect(entry!.evaluation.allowed).toBe(false);
  });

  it("refuses states the transition does not start from", async () => {
    await expect(as("bob").queue("accept", { states: ["testing"] })).rejects.toThrow(/applies only from/);
  });
});

describe("sync: what a merged pull request triggers", () => {
  it("moves a merged feature from review to testing, owned by the tester", async () => {
    const { ref, pr } = await inReview("Reminders");
    mem.mergePullRequest(pr, [{ login: "alice" }]);
    const [result] = await as("bob").syncPullRequest(pr);
    expect(result).toMatchObject({ action: "transitioned", transition: "merge", state: "testing", owner: "carol" });
    expect((await mem.get(ref)).state).toBe("testing");
    expect(mem.commentsOf(ref).at(-1)!.body).toContain("by automation");
  });

  it("is safe to repeat, and leaves an open pull request alone", async () => {
    const { pr } = await inReview("Reminders");
    expect((await as("bob").syncPullRequest(pr))[0]).toMatchObject({ action: "skipped", reason: expect.stringContaining("open") });
    mem.mergePullRequest(pr);
    await as("bob").syncPullRequest(pr);
    expect((await as("bob").syncPullRequest(pr))[0]).toMatchObject({ action: "skipped", reason: expect.stringContaining("testing") });
  });

  it("sweeps items whose merge was missed", async () => {
    const a = await inReview("A");
    const b = await inReview("B");
    mem.mergePullRequest(a.pr);
    const results = await as("bob").syncMerged();
    expect(results.map((r) => [r.ref.id, r.action])).toEqual([[a.ref.id, "transitioned"]]);
    expect((await mem.get(b.ref)).state).toBe("review");
  });

  it("a merge cannot be performed by hand", async () => {
    const { ref } = await inReview("Reminders");
    await expect(as("alice").transition(ref, "merge")).rejects.toThrow(/automatically/);
  });
});

// ---------------------------------------------------------------- roadmap

const ROADMAP = `{
  "$comment": "Curated by hand; progress is generated.",
  "updated": "2026-10-28",
  "phases": [
    {
      "id": "9",
      "title": "Earlier",
      "closed": "https://example.test/pull/1"
    },
    {
      "id": "10",
      "title": "Evaluations and reminders",
      "closed": null
    }
  ],
  "items": [
    {
      "id": "old",
      "title": "Done before the SDLC",
      "phase": "9",
      "state": "done",
      "pr": "https://example.test/pull/1",
      "requirements": ["A-01"]
    },
    {
      "id": "reminders",
      "title": "Reminders",
      "phase": "10",
      "state": "planned",
      "pr": null,
      "requirements": ["REG-13"]
    },
    {
      "id": "accommodations",
      "title": "Extra time",
      "phase": "10",
      "state": "planned",
      "pr": null,
      "requirements": []
    }
  ]
}
`;

function wi(id: number, state: State, references: string[], extra: Partial<WorkItem> = {}): WorkItem {
  return {
    ref: { backend: "memory", id: String(id), display: `#${id}` },
    type: "feature",
    title: `Item ${id}`,
    summary: "",
    acceptanceCriteria: [],
    definitionOfDone: [],
    state,
    flags: [],
    owner: null,
    priority: "normal",
    links: [],
    references,
    notes: "",
    ...extra,
  };
}

function pr(n: number, closes: number[], mergedAt?: string): PullRequestInfo {
  return {
    ref: { backend: "memory", id: String(n), display: `#${n}`, url: `https://example.test/pull/${n}` },
    title: `PR ${n}`,
    state: mergedAt ? "merged" : "open",
    author: null,
    branch: `b${n}`,
    approvals: [],
    workItems: closes.map((id) => ({ backend: "memory", id: String(id), display: `#${id}` })),
    ...(mergedAt ? { mergedAt } : {}),
  };
}

function sources(items: WorkItem[], prs: PullRequestInfo[]) {
  return { items, pullRequestsFor: async (i: WorkItem) => prs.filter((p) => p.workItems.some((w) => w.id === i.ref.id)) };
}

describe("roadmap export", () => {
  it("keeps the file's hand-written layout: arrays of plain values on one line", () => {
    expect(formatJson(JSON.parse(ROADMAP)) + "\n").toBe(ROADMAP);
  });

  it("derives a roadmap item's state from its work items", () => {
    expect(roadmapState([wi(1, "ready", [])])).toBe("planned");
    expect(roadmapState([wi(1, "ready", []), wi(2, "review", [])])).toBe("in-progress");
    expect(roadmapState([wi(1, "released", []), wi(2, "intake", [])])).toBe("in-progress");
    expect(roadmapState([wi(1, "released", []), wi(2, "cancelled", [])])).toBe("done");
    expect(roadmapState([wi(1, "cancelled", [])])).toBeNull();
    const passed = wi(1, "uat", [], { flags: ["uat-passed"] });
    expect(roadmapState([passed])).toBe("in-progress");
    expect(roadmapState([passed], "uat-passed")).toBe("done");
  });

  it("changes nothing when no work item links to the roadmap", async () => {
    const r = await exportRoadmap(ROADMAP, sources([wi(1, "review", ["REG-13"])], []), { today: "2026-12-03" });
    expect(r).toMatchObject({ changed: false, text: ROADMAP, changes: [] });
  });

  it("updates progress, pull requests and the date, and only those lines", async () => {
    const items = [wi(5, "released", ["roadmap:reminders"]), wi(6, "uat", ["roadmap:reminders"], { flags: ["uat-passed"] }), wi(7, "development", ["roadmap:accommodations"])];
    const prs = [pr(20, [5], "2026-12-01T10:00:00Z"), pr(21, [6], "2026-12-02T10:00:00Z"), pr(22, [7])];
    const r = await exportRoadmap(ROADMAP, sources(items, prs), { today: "2026-12-03", doneWhen: "uat-passed" });
    expect(r.changes).toEqual([
      "item reminders: planned → done",
      "item reminders: pr null → https://example.test/pull/21",
      "item accommodations: planned → in-progress",
    ]);
    const before = ROADMAP.split("\n");
    const after = r.text.split("\n");
    expect(after.length).toBe(before.length);
    expect(after.filter((line, i) => line !== before[i])).toEqual([
      '  "updated": "2026-12-03",',
      '      "state": "done",',
      '      "pr": "https://example.test/pull/21",',
      '      "state": "in-progress",',
    ]);
  });

  it("closes a phase once its initiative is released and every item in it is done", async () => {
    const initiative = (state: State) => wi(50, state, ["docs/sdlc/phase-10/", "roadmap-phase:10"], { type: "initiative" });
    const items = [wi(5, "released", ["roadmap:reminders"]), wi(7, "released", ["roadmap:accommodations"])];
    const prs = [pr(30, [7], "2026-12-02T10:00:00Z"), pr(31, [5], "2026-12-03T09:00:00Z")];

    const open = await exportRoadmap(ROADMAP, sources([...items, initiative("development")], prs), { today: "2026-12-03" });
    expect(open.changes.some((c) => c.startsWith("phase"))).toBe(false);

    const done = await exportRoadmap(ROADMAP, sources([...items, initiative("released")], prs), { today: "2026-12-03" });
    expect(done.changes).toContain("phase 10: closed null → https://example.test/pull/31");
    expect(JSON.parse(done.text).phases[0].closed).toBe("https://example.test/pull/1");
  });

  it("does not close a phase with unfinished items, and warns about unknown links", async () => {
    const items = [
      wi(5, "released", ["roadmap:reminders"]),
      wi(50, "released", ["roadmap-phase:10"], { type: "initiative" }),
      wi(8, "ready", ["roadmap:nonexistent"]),
    ];
    const r = await exportRoadmap(ROADMAP, sources(items, [pr(31, [5], "2026-12-03T09:00:00Z")]), { today: "2026-12-03" });
    expect(JSON.parse(r.text).phases[1].closed).toBeNull();
    expect(r.warnings.join("\n")).toMatch(/accommodations/);
    expect(r.warnings.join("\n")).toMatch(/"nonexistent"/);
  });

  it("is reproducible: a second export changes nothing", async () => {
    const s = sources([wi(7, "review", ["roadmap:accommodations"])], []);
    const first = await exportRoadmap(ROADMAP, s, { today: "2026-12-03" });
    const second = await exportRoadmap(first.text, s, { today: "2026-12-04" });
    expect(second.changed).toBe(false);
  });
});

// ---------------------------------------------------------------- gate guard

function ctx(branch: string | null, states: Record<string, State> = {}, backend: GuardContext["trackerBackend"] = "github"): GuardContext {
  return {
    branch,
    defaultBranch: "main",
    branchPattern: "feature/issue-{id}-{slug}",
    trackerBackend: backend,
    itemState: async (id) => (states[id] ? { display: `#${id}`, state: states[id]! } : null),
  };
}

describe("gate guard", () => {
  it("splits a command line into simple commands", () => {
    expect(commandSegments('cd repo && FOO=1 git commit -m "a; b" || (git push)')).toEqual(["cd repo", 'git commit -m "a', 'b"', "git push)"]);
  });

  it("reads the work item id from a branch name", () => {
    expect(itemIdFromBranch("feature/issue-42-csv-export", "feature/issue-{id}-{slug}")).toBe("42");
    expect(itemIdFromBranch("docs/phase-10-summary", "feature/issue-{id}-{slug}")).toBeNull();
    expect(itemIdFromBranch("bug/7", "{type}/{id}")).toBe("7");
    // {type} is a work item type, so a design's branch is not read as its item's.
    expect(itemIdFromBranch("design/7-checkout", "{type}/{id}-{slug}")).toBeNull();
  });

  it("finds the branches a push targets", () => {
    expect(pushTargets("")).toEqual([null]);
    expect(pushTargets("-u origin HEAD")).toEqual([null]);
    expect(pushTargets("origin feature/issue-1-x")).toEqual(["feature/issue-1-x"]);
    expect(pushTargets("--force origin HEAD:main")).toEqual(["main"]);
    expect(pushTargets("origin +refs/heads/x:refs/heads/main")).toEqual(["main"]);
  });

  it("refuses commits on, and pushes to, the default branch", async () => {
    expect((await guardCommand("git add -A && git commit -m wip", ctx("main"))).allow).toBe(false);
    expect((await guardCommand("git push", ctx("main"))).allow).toBe(false);
    expect((await guardCommand("git push origin HEAD:main", ctx("docs/x"))).allow).toBe(false);
    expect((await guardCommand("git push -u origin docs/x", ctx("docs/x"))).allow).toBe(true);
    expect((await guardCommand("git status && git log --oneline -3", ctx("main"))).allow).toBe(true);
  });

  it("lets code be committed only for accepted work", async () => {
    const branch = "feature/issue-7-csv";
    expect((await guardCommand("git commit -m x", ctx(branch, { 7: "development" }))).allow).toBe(true);
    expect((await guardCommand("git push", ctx(branch, { 7: "review" }))).allow).toBe(true);
    const ready = await guardCommand("git commit -m x", ctx(branch, { 7: "ready" }));
    expect(ready).toMatchObject({ allow: false, reason: expect.stringContaining("accept it first") });
    const merged = await guardCommand("git commit -m x", ctx(branch, { 7: "testing" }));
    expect(merged.reason).toContain("defect");
    // An unreadable item is let through: the guard is a rail, not the enforcement point.
    expect((await guardCommand("git commit -m x", ctx(branch))).allow).toBe(true);
  });

  it("refuses merging pull requests, and editing issues with gh on GitHub", async () => {
    expect((await guardCommand("gh pr merge 12 --squash", ctx("x"))).allow).toBe(false);
    expect((await guardCommand("gh issue edit 5 --add-label state:ready", ctx("x"))).allow).toBe(false);
    expect((await guardCommand("gh issue close 5", ctx("x"))).allow).toBe(false);
    expect((await guardCommand("gh issue view 5 && gh issue comment 5 -b hi", ctx("x"))).allow).toBe(true);
    expect((await guardCommand("gh issue edit 5 --add-label x", ctx("x", {}, "azure-devops"))).allow).toBe(true);
  });

  it("does not judge commands that run in another repository", async () => {
    expect((await guardCommand("git -C ../other commit -m x", ctx("main"))).allow).toBe(true);
  });
});
