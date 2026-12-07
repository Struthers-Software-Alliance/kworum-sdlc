/**
 * kw demo: a folder on the memory backend, seeded with six weeks of a team's history made through
 * the service and its gates, and `kw demo merge` standing in for the hosting service.
 */
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { parseRepoConfig, type RepoProvider } from "@kworum-sdlc/core";
import { MemoryProvider } from "@kworum-sdlc/provider-memory";
import { createRuntime } from "@kworum-sdlc/runtime";
import { DEMO_USER, createDemo, mergeDemoPullRequest } from "@kworum-sdlc/setup";

const NOW = Date.parse("2026-12-07T12:00:00Z");
const fresh = () => join(mkdtempSync(join(tmpdir(), "kw-demo-")), "shop");

describe("kw demo", () => {
  it("seeds a lifecycle with an item in every state, and work waiting in each of your queues", async () => {
    const dir = fresh();
    const demo = await createDemo({ dir, now: NOW, git: false });
    const state = (title: string) => demo.items.find((i) => i.title === title);
    expect(state("Online checkout")).toMatchObject({ type: "initiative", state: "development" });
    expect(state("Loyalty points")).toMatchObject({ type: "initiative", state: "intake" });
    expect(demo.items.filter((i) => i.state === "released").map((i) => i.title)).toHaveLength(11);
    expect(state("Gift cards")).toMatchObject({ state: "intake", owner: null });
    expect(state("Saved cards")).toMatchObject({ state: "ready", owner: null });
    expect(state("Discount codes")).toMatchObject({ state: "development", owner: DEMO_USER });
    expect(state("Address lookup")).toMatchObject({ state: "development", owner: "bob" });
    expect(state("Guest checkout")).toMatchObject({ state: "review", owner: "bob" });
    expect(state("Shipping options")).toMatchObject({ state: "testing", owner: null });
    expect(state("Order history")).toMatchObject({ state: "uat", owner: DEMO_USER });
    expect(state("A declined card still places the order")).toMatchObject({ type: "defect", state: "released" });

    // The stage documents and validation reports are in the folder, which stands in for the default branch.
    expect(existsSync(join(dir, "docs/sdlc/online-checkout/architecture-proposal.md"))).toBe(true);
    expect(readFileSync(join(dir, ".gitignore"), "utf8")).toBe(".kworum/memory.json\n");
    expect(readFileSync(join(dir, "README.md"), "utf8")).toContain(demo.guide);
    expect(demo.guide).toContain("#1 Online checkout is in delivery: 11 items released, 8 still open.");

    // Opened like any repository: you are "you", in every role, with work in each queue.
    const { service, config } = createRuntime({ cwd: dir });
    expect(config.tracker.memory?.user).toBe(DEMO_USER);
    expect((await service.whoami()).roles).toEqual(["product-owner", "architect", "engineer", "tester"]);
    const next = await service.next();
    expect(next.queues.map((q) => q.transition)).toEqual(["summary-complete", "mark-ready", "accept", "test-pass", "uat-pass"]);
    expect(next.mine.map((m) => m.item.title)).toEqual(["Discount codes"]);

    // History enough for the dashboard's quality figures and the forecast.
    const dashboard = await service.dashboard({ now: () => NOW });
    expect(dashboard.problems).toMatchObject({ inTesting: 2, bugs: 1, escapeRate: 1 / 3 });
    expect(dashboard.testing).toMatchObject({ runs: 12, passed: 10, firstTime: { items: 10, passed: 8 } });
    expect(dashboard.commitments).toMatchObject({ committed: 8, onTime: 7 });
    expect(dashboard.forecasts?.initiatives.map((f) => [f.ref, f.remaining])).toEqual([
      ["#1", 8],
      ["#20", 0],
    ]);
    const nudges = await service.nudge({ dryRun: true, now: () => NOW });
    expect(nudges.results.map((r) => r.title)).toEqual(["Saved cards", "Address lookup"]);
  });

  it("refuses a folder that is not empty", async () => {
    const dir = mkdtempSync(join(tmpdir(), "kw-demo-"));
    writeFileSync(join(dir, "notes.md"), "mine");
    await expect(createDemo({ dir, now: NOW, git: false })).rejects.toThrow(`${dir} is not empty\n- A demo needs a folder of its own: remove ${dir}, or name a new folder (kw demo <folder>).`);
  });

  it("merges a pull request once pr-validate passes, and the merge moves its item to testing", async () => {
    const dir = fresh();
    const demo = await createDemo({ dir, now: NOW, git: false });
    const pr = /bob's pull request !(\d+)/.exec(demo.guide)![1]!;
    const rt = createRuntime({ cwd: dir });
    await expect(mergeDemoPullRequest(rt, pr)).rejects.toThrow(
      `!${pr} cannot be merged yet: pr-validate does not pass\n- independent approval: Waiting for an approving review from someone other than the author (@bob).`,
    );
    await rt.service.reviewPullRequest(pr, { verdict: "approve", body: "Checked against the criteria." });
    const merged = await mergeDemoPullRequest(rt, `!${pr}`);
    expect(merged).toMatchObject({ pullRequest: `!${pr}`, results: [{ action: "transitioned", transition: "merge", state: "testing" }] });
    expect(merged.branch).toBeUndefined();
    await expect(mergeDemoPullRequest(rt, pr)).rejects.toThrow(`!${pr} is merged`);
  });

  it("merges your own branch into the default branch, once someone else approves", async () => {
    const dir = fresh();
    const demo = await createDemo({ dir, now: NOW });
    expect(demo.git).toBe(true);
    const git = (...args: string[]) => execFileSync("git", args, { cwd: dir, encoding: "utf8" }).trim();
    const rt = createRuntime({ cwd: dir });
    const mem = rt.service.repo as MemoryProvider;
    const item = demo.items.find((i) => i.title === "Discount codes")!.ref;

    // What dev-work and dev-complete do: a branch with the change and its validation report.
    const id = item.slice(1);
    const branch = `feature/issue-${id}-discount-codes`;
    git("switch", "--quiet", "-c", branch);
    const guest = demo.items.find((i) => i.title === "Guest checkout")!.ref.slice(1);
    const report = readFileSync(join(dir, `docs/sdlc/work/${guest}/validation-report.md`), "utf8");
    mkdirSync(join(dir, `docs/sdlc/work/${id}`));
    writeFileSync(join(dir, `docs/sdlc/work/${id}/validation-report.md`), report);
    writeFileSync(join(dir, "discounts.js"), "export const discount = (total, code) => total;\n");
    git("add", "--all");
    git("-c", "user.name=you", "-c", "user.email=you@example.invalid", "commit", "--quiet", "-m", "Discount codes");
    await rt.service.update(item, { references: [`docs/sdlc/work/${item.slice(1)}/`] });
    const pr = await mem.openPullRequest({ branch, title: `${item} Discount codes`, body: "Delivers it.", closes: [rt.service.ref(item)] });
    await rt.service.transition(item, "submit-for-review");

    await expect(mergeDemoPullRequest(rt, pr.id)).rejects.toThrow(/someone other than the author \(@you\)/);
    mem.setCurrentUser({ login: "bob" }); // a new session, as KWORUM_USER=bob would start
    await createRuntime({ cwd: dir }).service.reviewPullRequest(pr.id, { verdict: "approve", body: "Looks right." });
    mem.setCurrentUser({ login: DEMO_USER });

    writeFileSync(join(dir, "scratch.txt"), "unsaved");
    git("add", "scratch.txt");
    await expect(mergeDemoPullRequest(rt, pr.id)).rejects.toThrow("The working tree has changes that are not committed: commit or stash them first, so the merge cannot lose them.");
    git("rm", "--quiet", "--cached", "scratch.txt");
    rmSync(join(dir, "scratch.txt"));

    const merged = await mergeDemoPullRequest(rt, pr.id);
    expect(merged).toMatchObject({ branch, results: [{ state: "testing" }] });
    expect(git("branch", "--show-current")).toBe("main");
    expect(existsSync(join(dir, "discounts.js"))).toBe(true);
  });

  it("is for the memory backend only", async () => {
    const config = parseRepoConfig({ tracker: { backend: "github", github: { owner: "acme", repo: "shop" } } });
    const rt = createRuntime({ config, tracker: new MemoryProvider(), repo: {} as RepoProvider });
    await expect(mergeDemoPullRequest(rt, "3")).rejects.toThrow(
      "kw demo merge works in a demo only\n- This repository uses the github backend: merge the pull request where it is hosted, and the SDLC follows.",
    );
  });
});
