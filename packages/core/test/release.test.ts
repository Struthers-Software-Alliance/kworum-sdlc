/**
 * Releases without deployments, and release notes (ADR-012). Same team as deployments.test.ts:
 * alice (product-owner, architect, engineer), bob (engineer), carol (tester); ci is the workflow.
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
  releaseMarker,
  renderReleaseNotes,
  tagMatches,
  withNotes,
  NOTES_END,
  NOTES_START,
  type RepoConfig,
  type WorkItemRef,
} from "@kworum-sdlc/core";
import { MemoryProvider } from "@kworum-sdlc/provider-memory";

const roles = { "product-owner": ["alice"], architect: ["alice"], engineer: ["alice", "bob"], tester: ["carol"] };
const configWith = (extra: Record<string, unknown> = {}): RepoConfig =>
  parseRepoConfig({ tracker: { backend: "memory" }, repo: { backend: "memory" }, roles, environments: { test: "staging" }, ...extra });

let mem: MemoryProvider;
let tick = 0;
let config: RepoConfig;

beforeEach(() => {
  tick = 0;
  config = configWith();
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

const SCRIPT = ["## Manual Test Script", "", "| Step | Criterion | Action | Expected result |", "|---|---|---|---|", "| 1 | AC-1 | Open it | It works |"].join("\n");

let prs = 0;
/** An item built by bob and merged: in testing (a task: in UAT, passed). Returns it and its merge commit. */
async function merged(title: string, type: "feature" | "bug" | "task" = "feature"): Promise<{ ref: WorkItemRef; commit: string }> {
  const criteria = [{ id: "AC-1", text: `Given a form, when ${title.toLowerCase()}, then the respondent sees it.` }];
  const { ref } =
    type === "task"
      ? await as("bob").create({ type, title, summary: `${title}.`, definitionOfDone: [{ text: "Done", done: true }] })
      : await as("alice").create({ type, title, summary: `${title}.`, acceptanceCriteria: criteria });
  if (type !== "task") {
    await as("bob").update(ref, { references: [`docs/sdlc/work/${ref.id}/`] });
    mem.setFile(`docs/sdlc/work/${ref.id}/validation-report.md`, SCRIPT);
    await as("alice").transition(ref, "mark-ready");
    await as("bob").transition(ref, "accept");
  }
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

describe("release notes", () => {
  it("group features, bug fixes and other changes, leaving defects out", () => {
    const item = (id: string, type: "feature" | "bug" | "task" | "defect", title: string) => ({ ref: { backend: "memory" as const, id, display: `#${id}` }, type, title });
    expect(renderReleaseNotes("v1.4.0", [item("3", "bug", "Export works again"), item("2", "feature", "Reminders"), item("4", "defect", "Reminder twice"), item("5", "task", "Upgrade the mailer")])).toBe(
      ["## v1.4.0", "", "### Features", "", "- Reminders (#2)", "", "### Bug fixes", "", "- Export works again (#3)", "", "### Other changes", "", "- Upgrade the mailer (#5)"].join("\n"),
    );
    expect(renderReleaseNotes("v1.4.1", [])).toMatch(/No features, bug fixes or other changes/);
  });

  it("go between markers in a release's text, keeping the rest and replacing earlier notes", () => {
    const first = withNotes("Thanks to everyone who reported issues.", "## v1\n\n- A");
    expect(first).toBe(`Thanks to everyone who reported issues.\n\n${NOTES_START}\n## v1\n\n- A\n${NOTES_END}\n`);
    expect(withNotes(first, "## v1\n\n- A\n- B")).toBe(`Thanks to everyone who reported issues.\n\n${NOTES_START}\n## v1\n\n- A\n- B\n${NOTES_END}\n`);
  });

  it("match release tags with * as a wildcard", () => {
    expect(tagMatches("v*", "v1.4.0")).toBe(true);
    expect(tagMatches("v*", "nightly-1")).toBe(false);
    expect(tagMatches("release-*.*", "release-2026.12")).toBe(true);
  });
});

describe("release by tag", () => {
  beforeEach(() => {
    config = configWith({ release: { trigger: "tag" } });
  });

  it("releases what the tagged commit includes once UAT passed, warns once about the rest, and writes the notes", async () => {
    const done = await merged("Reminders");
    await passUat(done.ref);
    const task = await merged("Upgrade the mailer", "task");
    const testing = await merged("Exports");
    const later = await merged("Themes");
    await passUat(later.ref);

    const run = await as("ci").releaseTag({ tag: "v1.4.0", sha: testing.commit });
    expect(run.results.map((r) => [r.ref.display, r.action])).toEqual([
      [done.ref.display, "released"],
      [task.ref.display, "released"],
      [testing.ref.display, "warned"],
    ]);
    expect((await mem.get(done.ref)).state).toBe("released");
    expect(mem.commentsOf(done.ref).at(-1)!.body).toContain("Released in `v1.4.0` (merge-3).");
    expect(mem.commentsOf(done.ref).at(-1)!.body).toContain(releaseMarker("v1.4.0"));
    expect(mem.commentsOf(testing.ref).at(-1)!.body).toMatch(/^\*\*SDLC\*\* tagged before it was done: `v1\.4\.0` \(merge-3\) includes this item's change/);
    expect((await mem.get(later.ref)).state).toBe("uat"); // the tag does not include it

    expect(run.notes).toBe(`## v1.4.0\n\n### Features\n\n- Reminders (${done.ref.display})\n\n### Other changes\n\n- Upgrade the mailer (${task.ref.display})`);
    expect(run.notesUrl).toBe("memory:releases/v1.4.0");
    expect(mem.releaseText("v1.4.0")).toContain(run.notes);

    // a repeat changes nothing, and the next tag releases what is done by then
    expect((await as("ci").releaseTag({ tag: "v1.4.0", sha: testing.commit })).results).toEqual([]);
    expect(mem.commentsOf(testing.ref).filter((c) => c.body.includes("tagged before it was done"))).toHaveLength(1);
    await passUat(testing.ref);
    const next = await as("ci").releaseTag({ tag: "v1.5.0", sha: later.commit });
    expect(next.results.map((r) => [r.ref.display, r.action])).toEqual([
      [testing.ref.display, "released"],
      [later.ref.display, "released"],
    ]);
    expect((await as("alice").releaseNotes("v1.4.0")).items.map((i) => i.ref.display)).toEqual([done.ref.display, task.ref.display]);
  });

  it("keeps what a team wrote in the release, and skips tags that are not releases", async () => {
    const done = await merged("Reminders");
    await passUat(done.ref);
    mem.releaseText("v2.0.0", "Our big release.");
    await as("ci").releaseTag({ tag: "v2.0.0", sha: done.commit });
    expect(mem.releaseText("v2.0.0")).toMatch(/^Our big release\.\n\n<!-- kworum:release-notes -->\n## v2\.0\.0/);
    expect(await as("ci").releaseTag({ tag: "nightly", sha: done.commit })).toMatchObject({ skipped: 'nightly is not a release tag (release.tags: "v*").', results: [] });
  });

  it("does nothing on a tag when the repository releases another way, and a production deployment does nothing under tag", async () => {
    const done = await merged("Reminders");
    await passUat(done.ref);
    config = configWith({ environments: { test: "staging", production: "production" } });
    expect((await as("ci").releaseTag({ tag: "v1.0.0", sha: done.commit })).skipped).toMatch(/releases by deployment to production, not by tag/);

    config = configWith({ environments: { test: "staging", production: "production" }, release: { trigger: "tag" } });
    const sync = await as("ci").syncDeployment({ environment: "production", sha: done.commit });
    expect(sync).toMatchObject({ kind: "production", results: [], note: expect.stringMatching(/releases by pushing a release tag/) });
    expect((await mem.get(done.ref)).state).toBe("uat");
  });
});

describe("kw release", () => {
  it("releases every item whose UAT passed, by a product owner, with the notes", async () => {
    const done = await merged("Reminders");
    await passUat(done.ref);
    const bug = await merged("Export works again", "bug");
    await passUat(bug.ref);
    const testing = await merged("Exports");

    const dry = await as("alice").release("1.4.0", { dryRun: true });
    expect(dry.results.map((r) => [r.ref.display, r.action])).toEqual([
      [done.ref.display, "would-release"],
      [bug.ref.display, "would-release"],
    ]);
    expect((await mem.get(done.ref)).state).toBe("uat");

    const run = await as("alice").release("1.4.0", { comment: "The spring release." });
    expect(run.results.map((r) => r.action)).toEqual(["released", "released"]);
    expect((await mem.get(bug.ref)).state).toBe("released");
    expect((await mem.get(testing.ref)).state).toBe("testing");
    expect(mem.commentsOf(done.ref).at(-1)!.body).toMatch(/Released in `1\.4\.0` by @alice\.\n> \n> The spring release\./);
    expect(run.notes).toBe(`## 1.4.0\n\n### Features\n\n- Reminders (${done.ref.display})\n\n### Bug fixes\n\n- Export works again (${bug.ref.display})`);
    expect(mem.releaseText("1.4.0")).toBeUndefined(); // printed, not published
  });

  it("is refused without a release role, with a bad version, or when the repository releases another way", async () => {
    const no = async (login: string, version: string) => {
      try {
        await as(login).release(version);
      } catch (e) {
        return (e as SdlcError).reasons;
      }
      throw new Error("not refused");
    };
    expect(await no("bob", "1.0.0")).toEqual(["Releasing needs role product-owner (release.roles); bob has engineer."]);
    expect(await no("alice", "1.0 final")).toEqual(['A version has no spaces: "1.0 final".']);
    config = configWith({ release: { roles: ["engineer"] } });
    expect((await as("bob").release("1.0.0")).results).toEqual([]);
    config = configWith({ environments: { production: "production" } });
    expect((await no("alice", "1.0.0"))[0]).toMatch(/releases by deployment to production .*Deploy to production instead, or set `release.trigger: manual`/);
  });
});
