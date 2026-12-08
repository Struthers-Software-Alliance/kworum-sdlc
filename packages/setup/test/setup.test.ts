/**
 * init and adopt end to end against real git: a local bare repository stands in for the hosted
 * one, and the memory backend for the tracker.
 */
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { beforeAll, describe, expect, it } from "vitest";
import { parse as parseYaml } from "yaml";
import { INTAKE_FORM, parseRepoConfig, type HostingProvider, type RepositoryInfo } from "@kworum-sdlc/core";
import { MemoryProvider } from "@kworum-sdlc/provider-memory";
import { createRuntime } from "@kworum-sdlc/runtime";
import { ADOPT_BRANCH, KWORUM_ACTION, SetupError, WORKFLOW_PATH, applyPlan, buildPlan, freeBranch, gatherFacts, preflight, renderCodeConfig, suggestAnswers } from "@kworum-sdlc/setup";

beforeAll(() => {
  Object.assign(process.env, {
    GIT_AUTHOR_NAME: "Alice",
    GIT_AUTHOR_EMAIL: "1+alice@users.noreply.github.com",
    GIT_COMMITTER_NAME: "Alice",
    GIT_COMMITTER_EMAIL: "1+alice@users.noreply.github.com",
  });
});

const git = (cwd: string, ...args: string[]) => execFileSync("git", args, { cwd, encoding: "utf8" }).trim();
const tmp = (p: string) => mkdtempSync(join(tmpdir(), p));

function bareRemote(): string {
  const dir = tmp("sdlc-remote-");
  git(dir, "init", "--bare", "-b", "main");
  return dir;
}

/** The tracker the runtime will use, whatever backend the written config names. */
function memoryRuntime(mem: MemoryProvider) {
  return (root: string) =>
    createRuntime({
      cwd: root,
      config: parseRepoConfig({ ...(parseYaml(readFileSync(join(root, ".kworum/config.yml"), "utf8")) as object), tracker: { backend: "memory" }, repo: { backend: "memory" } }),
      tracker: mem,
      repo: mem,
    });
}

function fakeHosting(remoteDir: string): HostingProvider & { created: unknown[] } {
  const created: unknown[] = [];
  return {
    backend: "github",
    created,
    currentUser: async () => ({ login: "alice" }),
    accounts: async () => ["alice", "acme"],
    repository: async () => null,
    contributors: async () => [],
    createRepository: async (o): Promise<RepositoryInfo> => {
      created.push(o);
      return { owner: o.owner, name: o.name, webUrl: `https://github.com/${o.owner}/${o.name}`, cloneUrl: remoteDir, defaultBranch: null, private: o.private, empty: true };
    },
  };
}

describe("kw init", () => {
  it("creates the repository, the files, the first commit, labels and the first initiative", async () => {
    const dir = join(tmp("sdlc-init-"), "new-app");
    const remote = bareRemote();
    const overview = join(tmp("sdlc-in-"), "vision.md");
    writeFileSync(overview, "# Vision\n\nA great app.\n");
    const facts = gatherFacts(dir);
    expect(facts.exists).toBe(false);

    const a = suggestAnswers(facts, "init", { me: { login: "alice" } });
    expect(a).toMatchObject({ target: { owner: "alice", repo: "new-app" }, createRemote: true, policy: "solo" });
    a.target.owner = "acme";
    a.project = { name: "New App", description: "A great app." };
    a.inputs.overview = [overview];
    a.roles = { "product-owner": ["alice"], engineer: ["alice", "bob"], tester: ["carol"] };
    a.policy = "team";
    a.initiative = { title: "MVP" };

    const plan = buildPlan(facts, a, { remote: null });
    expect(plan.steps.map((s) => s.kind)).toEqual([
      "create-remote", "clone", "write-files", "commit", "push", "bootstrap-labels", "create-initiative",
    ]);

    const mem = new MemoryProvider({ currentUser: { login: "alice" } });
    const hosting = fakeHosting(remote);
    const result = await applyPlan(plan, { hosting, runtime: memoryRuntime(mem) });

    expect(hosting.created).toEqual([{ owner: "acme", name: "new-app", private: true, description: "A great app." }]);
    expect(result).toMatchObject({ repoUrl: "https://github.com/acme/new-app", initiative: "#1", warnings: [] });
    expect(git(remote, "log", "--format=%s", "main")).toBe("Set up the SDLC");
    expect(git(dir, "ls-files").split("\n").sort()).toEqual([
      ".claude/testing.md", ".github/ISSUE_TEMPLATE/bug.yml", ".github/ISSUE_TEMPLATE/feature.yml", ".github/workflows/kworum.yml", ".gitignore", ".kworum/config.yml", "CLAUDE.md", "docs/sdlc/README.md", "docs/sdlc/inputs/vision.md", "docs/sdlc/mvp/README.md",
    ]);
    expect(readFileSync(join(dir, ".gitignore"), "utf8")).toContain(".kworum/memory.json\n");
    const configText = readFileSync(join(dir, ".kworum/config.yml"), "utf8");
    expect(configText).toMatch(/^(#.*\r?\n)+\r?\nversion: 1\r?\n/);
    const config = parseRepoConfig(parseYaml(configText));
    expect(config).toMatchObject({
      version: 1,
      project: { name: "New App" },
      tracker: { backend: "github", github: { owner: "acme", repo: "new-app" } },
      roles: { "product-owner": ["alice"], engineer: ["alice", "bob"], tester: ["carol"] },
      context: { overview: ["docs/sdlc/inputs/vision.md"] },
    });
    expect(await mem.get({ backend: "memory", id: "1", display: "#1" })).toMatchObject({ type: "initiative", title: "MVP", state: "intake" });
  });

  it("works with a SHA-256 hosted repository (it clones rather than inits)", async () => {
    const remote = tmp("sdlc-sha256-");
    git(remote, "init", "--bare", "--object-format=sha256", "-b", "main");
    const dir = join(tmp("sdlc-init-"), "app");
    const facts = gatherFacts(dir);
    const a = { ...suggestAnswers(facts, "init", { me: { login: "alice" } }), createRemote: false };
    const existing: RepositoryInfo = { owner: "alice", name: "app", webUrl: "w", cloneUrl: remote, defaultBranch: null, private: true, empty: true };
    const plan = buildPlan(facts, a, { remote: existing });
    expect(plan.steps.map((s) => s.kind)).toEqual(["clone", "write-files", "commit", "push", "bootstrap-labels"]);
    await applyPlan(plan, { runtime: memoryRuntime(new MemoryProvider({ currentUser: { login: "alice" } })) });
    expect(git(dir, "rev-parse", "--show-object-format")).toBe("sha256");
    expect(git(remote, "log", "--format=%s", "main")).toBe("Set up the SDLC");
  });

  it("refuses a directory that already has history, pointing to adopt", () => {
    const dir = tmp("sdlc-has-");
    git(dir, "init", "-b", "main");
    git(dir, "commit", "--allow-empty", "-m", "x");
    const facts = gatherFacts(dir);
    expect(() => buildPlan(facts, { ...suggestAnswers(facts, "init", { me: { login: "alice" } }) })).toThrow(/Use `kw adopt`/);
  });

  it("refuses Azure DevOps for now, and a name that is taken", () => {
    const facts = gatherFacts(join(tmp("sdlc-x-"), "x"));
    const a = suggestAnswers(facts, "init", { me: { login: "alice" } });
    const taken: RepositoryInfo = { owner: "alice", name: "x", webUrl: "", cloneUrl: "", defaultBranch: "main", private: true, empty: false };
    try {
      buildPlan(facts, { ...a, backend: "azure-devops" }, { remote: taken });
      throw new Error("expected refusal");
    } catch (e) {
      expect(e).toBeInstanceOf(SetupError);
      expect((e as SetupError).problems).toEqual([
        "Azure DevOps is not supported yet (it arrives after the GitHub feature set is complete). Choose GitHub.",
        'alice/x already exists. Choose another name, or answer "no" to creating it (an empty existing repository is used as is).',
      ]);
    }
  });
});

describe("kw adopt", () => {
  /** An existing project: history by two people, docs, Next.js, CI on push only, a CLAUDE.md. */
  function existingRepo() {
    const remote = bareRemote();
    const dir = tmp("sdlc-adopt-");
    git(dir, "clone", remote, ".");
    const files: Record<string, string> = {
      "package.json": JSON.stringify({ name: "acme-web", description: "Acme's web app.", scripts: { test: "vitest run" }, dependencies: { next: "16", pg: "8" }, devDependencies: { vitest: "5" } }),
      "package-lock.json": "{}",
      "README.md": "# Acme web\n\nAcme's web app.\n",
      "docs/architecture.md": "# Architecture\n",
      "CLAUDE.md": "# Acme\n\n## Hard rules\n\n- Never use floats for money.\n",
      ".github/workflows/ci.yml": "on:\n  push:\n    branches: [main]\njobs: {}\n",
    };
    for (const [p, c] of Object.entries(files)) {
      mkdirSync(join(dir, p, ".."), { recursive: true });
      writeFileSync(join(dir, p), c);
    }
    git(dir, "add", ".");
    git(dir, "commit", "-m", "Initial");
    git(dir, "-c", "user.name=Bob", "-c", "user.email=2+bob@users.noreply.github.com", "commit", "--allow-empty", "--author=Bob <2+bob@users.noreply.github.com>", "-m", "Work");
    git(dir, "push", "-u", "origin", "main");
    git(dir, "remote", "set-url", "origin", "https://github.com/acme/web.git");
    git(dir, "remote", "set-url", "--push", "origin", remote); // pushes still go to the local bare repo
    return { dir, remote };
  }

  it("learns from the repository and opens a pull request with the SDLC files", async () => {
    const { dir, remote } = existingRepo();
    const facts = gatherFacts(dir);
    expect(facts.git).toMatchObject({ origin: { backend: "github", owner: "acme", repo: "web" }, defaultBranch: "main", commitCount: 2 });
    expect(facts.git.authors.map((a) => a.githubLogin)).toEqual(["alice", "bob"]);

    const a = suggestAnswers(facts, "adopt", { me: { login: "alice" } });
    expect(a).toMatchObject({
      project: { name: "acme-web", description: "Acme's web app." },
      target: { owner: "acme", repo: "web" },
      stack: { languages: ["JavaScript"], frameworks: ["Next.js"], databases: ["PostgreSQL"], packageManager: "npm" },
      testing: { commands: [{ command: "npm test", cwd: "", label: "tests" }] },
      context: { overview: ["README.md"], architecture: ["docs/architecture.md"] },
      roles: { "product-owner": ["alice"], engineer: ["alice", "bob"] },
      policy: "team",
    });
    a.roles.tester = ["carol"];

    const plan = buildPlan(facts, a);
    expect(plan.files.map((f) => [f.path, f.action])).toEqual([
      [".kworum/config.yml", "create"],
      [".gitignore", "create"],
      [".claude/testing.md", "create"],
      ["CLAUDE.md", "append"],
      ["docs/sdlc/README.md", "create"],
      [".github/workflows/kworum.yml", "create"],
      [".github/ISSUE_TEMPLATE/feature.yml", "create"],
      [".github/ISSUE_TEMPLATE/bug.yml", "create"],
    ]);
    // the intake forms ask the questions triage reads, and label the issue with its type
    for (const type of ["feature", "bug"] as const) {
      const form = parseYaml(plan.files.find((f) => f.path === `.github/ISSUE_TEMPLATE/${type}.yml`)!.content);
      expect(form.labels).toEqual([`type:${type}`]);
      expect(form.body.map((b: { attributes: { label: string } }) => b.attributes.label)).toEqual(Object.values(INTAKE_FORM[type]));
    }
    const workflow = parseYaml(plan.files.find((f) => f.path === WORKFLOW_PATH)!.content);
    // an issue opened on the page is triaged
    expect(workflow.on.issues.types).toContain("opened");
    // a pushed tag can release (ADR-012), and only a tag: a push to a branch starts nothing
    expect(workflow.on.push).toEqual({ tags: ["**"] });
    expect(workflow.on.release).toEqual({ types: ["published"] });
    expect(workflow.on.pull_request.types).toEqual(["opened", "synchronize", "reopened", "edited", "ready_for_review", "closed"]);
    expect(workflow.on.pull_request_review).toEqual({ types: ["submitted", "dismissed"] });
    // a successful deployment runs the main job; a pending or failed one does not
    expect(workflow.on).toHaveProperty("deployment_status");
    expect(workflow.jobs.kworum.if).toContain("github.event.deployment_status.state == 'success'");
    // comment commands (ADR-011): their own job, never queued behind the sweep, and not on pull requests or from bots
    expect(workflow.on.issue_comment).toEqual({ types: ["created"] });
    expect(workflow.jobs.kworum.if).toContain("github.event_name != 'issue_comment'");
    expect(workflow.jobs.command.if).toContain("startsWith(github.event.comment.body, '/kw')");
    expect(workflow.jobs.command.if).toContain("!github.event.issue.pull_request");
    expect(workflow.jobs.command.if).toContain("github.event.comment.user.type != 'Bot'");
    expect(workflow.jobs.command.concurrency).toBeUndefined();
    expect(workflow.jobs.command.permissions).toEqual({ contents: "read", issues: "write", "pull-requests": "read" });
    for (const job of ["kworum", "command", "pr-validate"]) {
      expect(workflow.jobs[job].steps.map((s: { uses: string }) => s.uses), job).toEqual(["actions/checkout@v7", KWORUM_ACTION]);
    }
    // validation runs per pull request, apart from the tracker writes, which never cancel
    expect(workflow.jobs.kworum.concurrency).toEqual({ group: "kworum-sdlc", "cancel-in-progress": false });
    expect(workflow.jobs["pr-validate"].concurrency["cancel-in-progress"]).toBe(true);
    expect(workflow.jobs["pr-validate"].permissions).toEqual({ contents: "read", issues: "read", "pull-requests": "read" });
    // the daily sweep reads deployments (a 403 without this stopped the gate check and roadmap)
    expect(workflow.permissions).toEqual({ contents: "write", issues: "write", "pull-requests": "write", deployments: "read" });
    expect(plan.nextSteps).toContain("Add a `pull_request` trigger to CI so validation reports can link to CI runs before merge.");

    const mem = new MemoryProvider({ currentUser: { login: "alice" } });
    await mem.createBranch(ADOPT_BRANCH); // the hosted side sees the pushed branch
    const result = await applyPlan(plan, { runtime: memoryRuntime(mem) });
    expect(result.pullRequestUrl).toBe("memory:pull/1");
    const pr = await mem.pullRequest({ backend: "memory", id: "1", display: "!1" });
    expect(pr).toMatchObject({ branch: ADOPT_BRANCH, title: "Adopt the SDLC for all future work" });

    // the default branch is untouched; the work is on the adopt branch, pushed
    expect(git(remote, "log", "--format=%s", "main")).toBe("Work\nInitial");
    expect(git(remote, "log", "-1", "--format=%s", ADOPT_BRANCH)).toBe("Adopt the SDLC for all future work");
    const claude = readFileSync(join(dir, "CLAUDE.md"), "utf8");
    expect(claude).toMatch(/^# Acme\n\n## Hard rules\n\n- Never use floats for money\.\n\n## SDLC\n/);
  });

  it("makes a code repository of a product (--extends): only its own settings, a workflow for its part, and what to do in the home", () => {
    const { dir } = existingRepo();
    const facts = gatherFacts(dir);
    const a = { ...suggestAnswers(facts, "adopt", { me: { login: "alice" } }), extends: "github:acme/shop", bootstrapLabels: false };
    const plan = buildPlan(facts, a);
    // How the team works, and the intake forms, are the home's.
    expect(plan.files.map((f) => [f.path, f.action])).toEqual([
      [".kworum/config.yml", "create"],
      [".gitignore", "create"],
      [".claude/testing.md", "create"],
      ["CLAUDE.md", "append"],
      [".github/workflows/kworum.yml", "create"],
    ]);
    const config = parseYaml(plan.files[0]!.content);
    expect(Object.keys(config)).toEqual(["version", "extends", "repo", "stack", "context"]);
    expect(config).toMatchObject({ extends: "github:acme/shop", repo: { backend: "github", github: { owner: "acme", repo: "web" }, defaultBranch: "main" } });
    const workflow = parseYaml(plan.files.find((f) => f.path === WORKFLOW_PATH)!.content);
    expect(Object.keys(workflow.on)).toEqual(["pull_request", "pull_request_review", "deployment_status", "push", "release", "schedule", "workflow_dispatch"]);
    expect(Object.keys(workflow.jobs)).toEqual(["kworum", "pr-validate"]);
    expect(workflow.jobs.kworum.steps[1].with).toEqual({
      "product-token": "${{ secrets.KWORUM_TOKEN }}",
      "gate-check": "false",
      triage: "false",
      nudges: "false",
      digest: "false",
      dashboard: "false",
      project: "false",
      commands: "false",
    });
    expect(plan.steps.map((s) => s.kind)).toEqual(["branch", "write-files", "commit", "push", "open-pr"]);
    expect(plan.nextSteps[0]).toBe(
      "In the home (github:acme/shop), add github:acme/web under `repositories` in .kworum/config.yml, in a pull request there: the home and the product's other repositories then see this one's pull requests.",
    );
    expect(plan.files.find((f) => f.path === "CLAUDE.md")!.content).toContain("Its work items, roles and rules are in the product's home, github:acme/shop");
  });

  it("turns a repository already on the SDLC into a code repository of a product, keeping its own hand-added settings", () => {
    const existing = [
      "# Ours.",
      "version: 1",
      "tracker: { backend: github, github: { owner: acme, repo: web } }",
      "repo: { backend: github, defaultBranch: main, branchPattern: \"work/{id}-{slug}\" }",
      "roles: { engineer: [bob] }",
      "policy: { gateCheck: revert, prValidate: { exempt: [\"docs/*\"] } }",
      "environments: { test: web-staging }",
      "exports: { roadmap: { path: roadmap.json } }",
      "",
    ].join("\n");
    const { dir } = existingRepo();
    const a = { ...suggestAnswers(gatherFacts(dir), "adopt", { me: { login: "alice" } }), extends: "github:acme/shop" };
    const config = parseYaml(renderCodeConfig(a, existing));
    expect(config).toEqual({
      version: 1,
      extends: "github:acme/shop",
      repo: { backend: "github", defaultBranch: "main", branchPattern: "work/{id}-{slug}", github: { owner: "acme", repo: "web" } },
      policy: { prValidate: { exempt: ["docs/*"] } },
      environments: { test: "web-staging" },
      exports: { roadmap: { path: "roadmap.json" } },
      stack: a.stack.cloud ? expect.anything() : expect.objectContaining({ languages: ["JavaScript"] }),
      context: expect.objectContaining({ overview: ["README.md"] }),
    });
  });

  it("runs again with --force: a free branch, the answers and hand-added settings kept, the workflow brought up to date", async () => {
    const { dir } = existingRepo();
    let facts = gatherFacts(dir);
    const first = suggestAnswers(facts, "adopt", { me: { login: "alice" } });
    first.roles.tester = ["carol"];
    const mem = new MemoryProvider({ currentUser: { login: "alice" } });
    await mem.createBranch(ADOPT_BRANCH);
    await applyPlan(buildPlan(facts, first), { runtime: memoryRuntime(mem) });

    // merged; then the team adds settings by hand, and the workflow is an older version
    git(dir, "switch", "main");
    git(dir, "merge", "--ff-only", ADOPT_BRANCH);
    const config = readFileSync(join(dir, ".kworum/config.yml"), "utf8").replace(/\r\n/g, "\n"); // a checkout may use CRLF
    writeFileSync(
      join(dir, ".kworum/config.yml"),
      config
        .replace(/^version: 1\n/m, "") // a config written before versions
        .replace(/\n {2}branchPattern: feature.*\n/, "\n")
        .replace("repo:\n", "repo:\n  branchPattern: work/{id}\n")
        .replace("policy:\n", "policy:\n  prValidate:\n    exempt: [docs/*]\n") +
        "exports:\n  # the website's roadmap\n  roadmap:\n    path: status.json\n",
    );
    writeFileSync(join(dir, WORKFLOW_PATH), "name: older\n");
    git(dir, "commit", "-am", "Customise");

    facts = gatherFacts(dir);
    expect(facts.git.branches).toContain(ADOPT_BRANCH);
    expect(() => buildPlan(facts, suggestAnswers(facts, "adopt", { me: { login: "alice" } }))).toThrow(/Use --force/);

    const again = suggestAnswers(facts, "adopt", { me: { login: "dave" } });
    // the answers start from the config, not from what is detected
    expect(again.roles).toMatchObject({ "product-owner": ["alice"], tester: ["carol"] });
    expect(again.policy).toBe("team");
    again.environments.test = "qa";

    const plan = buildPlan(facts, again, { force: true });
    expect(plan.steps[0]).toEqual({ kind: "branch", name: `${ADOPT_BRANCH}-2`, from: "main" });
    // docs/sdlc/README.md would be rewritten as it is, so it is left out
    expect(plan.files.map((f) => [f.path, f.action])).toEqual([
      [".kworum/config.yml", "replace"],
      [WORKFLOW_PATH, "replace"],
    ]);
    const written = plan.files[0]!.content;
    expect(written).toContain("# the website's roadmap");
    expect(written).toMatch(/^version: 1\nproject:/m);
    const parsed = parseYaml(written);
    expect(parsed).toMatchObject({
      repo: { branchPattern: "work/{id}", defaultBranch: "main" },
      environments: { test: "qa" },
      exports: { roadmap: { path: "status.json" } },
      policy: { prValidate: { exempt: ["docs/*"] }, gateCheck: "report" },
      roles: { tester: ["carol"] },
    });
    expect(parseYaml(plan.files[1]!.content).jobs["pr-validate"]).toBeDefined();

    await mem.createBranch(`${ADOPT_BRANCH}-2`);
    await applyPlan(plan, { runtime: memoryRuntime(mem) });
    const pr = await mem.pullRequest({ backend: "memory", id: "2", display: "!2" });
    expect(pr).toMatchObject({ branch: `${ADOPT_BRANCH}-2`, title: "Update the SDLC files" });
    expect(pr.body).toMatch(/up to date with the current version/);

    // and with nothing left to change, it says so
    git(dir, "switch", "main");
    git(dir, "merge", "--ff-only", `${ADOPT_BRANCH}-2`);
    facts = gatherFacts(dir);
    const same = suggestAnswers(facts, "adopt", { me: { login: "alice" } });
    expect(() => buildPlan(facts, same, { force: true })).toThrow(/Nothing to change/);
  });

  it("picks a branch name that is free", () => {
    expect(freeBranch("kworum/adopt", [])).toBe("kworum/adopt");
    expect(freeBranch("kworum/adopt", ["main", "kworum/adopt", "kworum/adopt-2"])).toBe("kworum/adopt-3");
  });

  it("will not run on a dirty tree, and not twice without --force", async () => {
    const { dir } = existingRepo();
    writeFileSync(join(dir, "scratch.txt"), "x");
    let facts = gatherFacts(dir);
    expect(() => buildPlan(facts, suggestAnswers(facts, "adopt", { me: { login: "alice" } }))).toThrow(/uncommitted changes/);

    git(dir, "add", ".");
    git(dir, "commit", "-m", "scratch");
    mkdirSync(join(dir, ".kworum"));
    writeFileSync(join(dir, ".kworum/config.yml"), "tracker: { backend: memory }\n");
    git(dir, "add", ".");
    git(dir, "commit", "-m", "config");
    facts = gatherFacts(dir);
    expect(() => buildPlan(facts, suggestAnswers(facts, "adopt", { me: { login: "alice" } }))).toThrow(/already has \.kworum\/config\.yml/);
    expect(buildPlan(facts, suggestAnswers(facts, "adopt", { me: { login: "alice" } }), { force: true }).files[0]).toMatchObject({ path: ".kworum/config.yml", action: "replace" });
  });

  it("starts only from the latest default branch", () => {
    const { dir } = existingRepo();
    // origin has a commit the local main lacks
    git(dir, "commit", "--allow-empty", "-m", "Newer work");
    git(dir, "update-ref", "refs/remotes/origin/main", "HEAD");
    git(dir, "reset", "--hard", "HEAD~1");
    let facts = gatherFacts(dir);
    expect(facts.git.behind).toBe(1);
    expect(preflight(facts, "adopt")).toEqual(["main is 1 commit behind origin/main. Update it first (`git switch main`, then `git pull`), so the pull request starts from the latest main."]);
    expect(() => buildPlan(facts, suggestAnswers(facts, "adopt", { me: { login: "alice" } }))).toThrow(/behind origin\/main/);

    git(dir, "reset", "--hard", "origin/main");
    git(dir, "switch", "-c", "elsewhere");
    facts = gatherFacts(dir);
    expect(preflight(facts, "adopt")).toEqual(["You are on elsewhere, not main. Switch to it first (`git switch main`): adopt reads the repository as it is on main and branches from it."]);

    git(dir, "switch", "main");
    expect(preflight(gatherFacts(dir), "adopt")).toEqual([]);
  });

  it("keeps an existing testing.md, workflow and issue form, and does not append the SDLC section or ignore entries twice", () => {
    const { dir } = existingRepo();
    mkdirSync(join(dir, ".claude"));
    writeFileSync(join(dir, ".claude/testing.md"), "# Ours\n");
    mkdirSync(join(dir, ".github/workflows"), { recursive: true });
    writeFileSync(join(dir, WORKFLOW_PATH), "name: ours\n");
    mkdirSync(join(dir, ".github/ISSUE_TEMPLATE"));
    writeFileSync(join(dir, ".github/ISSUE_TEMPLATE/bug.yml"), "name: Our bug form\n");
    writeFileSync(join(dir, "CLAUDE.md"), "# Acme\n\n## SDLC\n\nAlready here.\n");
    writeFileSync(join(dir, ".gitignore"), "node_modules\r\n.kworum/plans/\r\n.kworum/memory.json\r\n");
    git(dir, "add", ".");
    git(dir, "commit", "-m", "x");
    const facts = gatherFacts(dir);
    const plan = buildPlan(facts, suggestAnswers(facts, "adopt", { me: { login: "alice" } }));
    // only the form the repository lacks is added
    expect(plan.files.map((f) => f.path)).toEqual([".kworum/config.yml", "docs/sdlc/README.md", ".github/ISSUE_TEMPLATE/feature.yml"]);
    expect(plan.warnings).toContain(`Kept the existing ${WORKFLOW_PATH}.`);
    expect(existsSync(join(dir, ".kworum"))).toBe(false); // planning changed nothing
  });
});
