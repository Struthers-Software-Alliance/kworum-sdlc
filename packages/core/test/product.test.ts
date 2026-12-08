/**
 * A product built in several code repositories (ADR-014): one home holds the work items and the
 * rules, and each code repository extends it. Repositories: shop (the home) and api. Team: alice
 * (product owner, engineer), bob (engineer).
 */
import { beforeEach, describe, expect, it } from "vitest";
import {
  GateEngine,
  RepositorySet,
  RoleDirectory,
  SdlcError,
  SdlcService,
  extendsProblems,
  loadDocumentSchemas,
  loadGatesConfig,
  mergeProductConfig,
  parseRepoConfig,
  repositorySource,
  type PullRequestRef,
  type WorkItemRef,
} from "@kworum-sdlc/core";
import { MemoryProvider } from "@kworum-sdlc/provider-memory";

const config = parseRepoConfig({
  tracker: { backend: "memory" },
  roles: { "product-owner": ["alice"], engineer: ["alice", "bob"] },
  environments: { production: "production" },
  repositories: ["../api"],
});

const REPORT = [
  "# Validation Report",
  "## Summary",
  "Exports answers.",
  "## Acceptance Criteria",
  "| Criterion | Proven by |\n|---|---|\n| AC-1 | export.test.ts |",
  "## Automated Tests",
  "All pass.",
  "## Functional Validation",
  "Tried it.",
  "## Manual Test Script",
  "| Step | Criterion | Action | Expected result |\n|---|---|---|---|\n| 1 | AC-1 | Export the answers | A CSV file |",
  "## Code Review",
  "No findings.",
  "## Documentation",
  "No documentation affected.",
  "## Discrepancies and Decisions",
  "None.",
].join("\n\n");

let shop: MemoryProvider;
let api: MemoryProvider;

beforeEach(() => {
  shop = new MemoryProvider({ currentUser: { login: "alice" }, repository: "shop" });
  api = new MemoryProvider({ currentUser: { login: "alice" }, repository: "api" });
});

/** The service as `login`, running in one of the product's repositories. */
function as(login: string, here: "shop" | "api"): SdlcService {
  shop.setCurrentUser({ login });
  api.setCurrentUser({ login });
  const repos = { shop: { name: "shop", provider: shop }, api: { name: "api", provider: api } };
  return new SdlcService({
    tracker: shop,
    repo: new RepositorySet(repos[here], [here === "shop" ? repos.api : repos.shop]),
    gates: new GateEngine(loadGatesConfig()),
    roles: new RoleDirectory(config.roles, shop),
    documents: loadDocumentSchemas(),
    repoConfig: config,
  });
}

/** A feature bob has accepted. */
async function accepted(title = "Export answers"): Promise<WorkItemRef> {
  const { ref } = await as("alice", "shop").create({
    type: "feature",
    title,
    summary: "Respondents' answers as a file.",
    acceptanceCriteria: [{ id: "AC-1", text: "Given answers, when I export them, then I get a CSV file." }],
  });
  await as("alice", "shop").update(ref, { references: [`docs/sdlc/work/${ref.id}/`] });
  await as("alice", "shop").transition(ref, "mark-ready");
  await as("bob", "shop").transition(ref, "accept");
  return ref;
}

/** bob's pull request for the item in one repository, with its report, approved by alice. */
async function pullRequest(repo: MemoryProvider, ref: WorkItemRef, branch: string): Promise<PullRequestRef> {
  as("bob", repo === shop ? "shop" : "api");
  await repo.createBranch(branch);
  repo.setFile(`docs/sdlc/work/${ref.id}/validation-report.md`, REPORT, branch);
  const pr = await repo.openPullRequest({ branch, title: `${ref.display}: export`, body: "The export.", closes: [ref] });
  repo.approvePullRequest(pr, [{ login: "alice" }]);
  return pr;
}

describe("a product in several repositories", () => {
  it("validates a code repository's pull request for the home's item, shows it from the home, and moves the item on its merge", async () => {
    const ref = await accepted();
    const pr = await pullRequest(api, ref, `feature/issue-${ref.id}-export`);
    expect(pr.display).toBe("api!1");

    // pr-validate, in the code repository and from the home: the report is read from api's branch.
    expect((await as("bob", "api").pullRequestView("1")).validation).toMatchObject({ kind: "work", passed: true });
    expect((await as("alice", "shop").pullRequestView("api!1")).validation).toMatchObject({ kind: "work", passed: true });
    expect((await as("alice", "shop").repo!.pullRequestsFor(ref)).map((p) => [p.ref.display, p.ref.repository])).toEqual([["api!1", "api"]]);

    const unknown = await as("alice", "shop").pullRequestView("web!1").catch((e: unknown) => e);
    expect(unknown).toBeInstanceOf(SdlcError);
    expect((unknown as SdlcError).reasons).toEqual(["web is not one of this product's repositories: shop, api."]);

    // The item's pull request is in another repository than its issue: it is still its linked one.
    expect((await as("bob", "shop").transition(ref, "submit-for-review")).item.state).toBe("review");
    api.mergePullRequest(pr, [{ login: "alice" }]);
    expect(await as("bob", "api").syncPullRequest(pr)).toMatchObject([{ action: "transitioned", transition: "merge", state: "testing" }]);
  });

  it("reads a document on the default branch from the first repository that has it, this one first", async () => {
    shop.setFile("docs/sdlc/shop/initiative-summary.md", "the home's");
    api.setFile("docs/sdlc/work/3/design.md", "the api's");
    api.setFile("README.md", "api");
    shop.setFile("README.md", "shop");
    const repo = as("bob", "api").repo!;
    expect(await repo.readFile("docs/sdlc/shop/initiative-summary.md")).toBe("the home's");
    expect(await repo.readFile("docs/sdlc/work/3/design.md")).toBe("the api's");
    expect(await repo.readFile("README.md")).toBe("api");
    expect(await repo.readFile("docs/sdlc/shop/initiative-summary.md", "feature/x")).toBeNull(); // a branch is this repository's
  });

  it("releases an item built in two repositories when the last of its changes ships", async () => {
    const both = await accepted("Export answers");
    const apiOnly = await accepted("Export endpoint");
    for (const [repo, ref, branch] of [
      [shop, both, "feature/issue-1-page"],
      [api, both, "feature/issue-1-endpoint"],
      [api, apiOnly, "feature/issue-2-endpoint"],
    ] as const) {
      repo.mergePullRequest(await pullRequest(repo, ref, branch), [{ login: "alice" }]);
    }
    for (const ref of [both, apiOnly]) {
      await shop.setState(ref, "uat");
      await shop.setFlags(ref, ["uat-passed"], []);
    }

    // The api ships first: its own item is released, and the shared one waits for the home's change.
    const first = await as("bob", "api").syncDeployment({ environment: "production", sha: api.headCommit()! });
    expect(first.results.map((r) => [r.ref.display, r.action, r.reason])).toEqual([
      [both.display, "waiting", "Its changes in other repositories have not shipped yet: shop!1."],
      [apiOnly.display, "transitioned", undefined],
    ]);
    expect((await shop.get(both)).state).toBe("uat");
    const shipped = () => shop.commentsOf(both).filter((c) => c.body.startsWith("**SDLC** shipped"));
    expect(shipped().map((c) => c.body.split("\n")[0])).toEqual([
      "**SDLC** shipped: `production` at merge-2 includes this item's change in api (api!1). It is released once its other changes ship too: shop!1.",
    ]);
    await as("bob", "api").syncDeployment({ environment: "production", sha: api.headCommit()! });
    expect(shipped()).toHaveLength(1); // said once

    // The home ships the last change: released.
    const last = await as("alice", "shop").syncDeployment({ environment: "production", sha: shop.headCommit()! });
    expect(last.results).toMatchObject([{ ref: both, action: "transitioned", state: "released" }]);
  });
});

describe("a code repository's configuration", () => {
  it("names a repository on a hosting service or in a folder, and says how to write one", () => {
    expect(repositorySource("github:my-org/shop", "extends")).toEqual({ kind: "hosted", backend: "github", name: "my-org/shop" });
    expect(repositorySource("github:my-org/shop@release", "extends")).toEqual({ kind: "hosted", backend: "github", name: "my-org/shop", ref: "release" });
    expect(repositorySource("../shop", "extends")).toEqual({ kind: "path", path: "../shop" });
    expect(repositorySource("C:\\work\\shop", "extends")).toEqual({ kind: "path", path: "C:\\work\\shop" });
    expect(() => repositorySource("x:", "repositories[0]")).toThrow(
      'repositories[0] "x:" is not a repository: write <backend>:<name> (for example github:my-org/shop) or a folder path.',
    );
    expect(() => parseRepoConfig({ tracker: { backend: "memory" }, repositories: [""] })).toThrow();
  });

  it("refuses the product's settings, which are the home's, and wants the repository named", () => {
    const local = { extends: "github:my-org/shop", roles: { engineer: ["bob"] }, policy: { gateCheck: "revert", prValidate: { exempt: ["docs/*"] } }, stack: {} };
    expect(extendsProblems(local, "github:my-org/shop")).toEqual([
      "`roles` is the product's, set in its home (github:my-org/shop): every repository applies the same, so remove it here and change it there.",
      "`policy.gateCheck` is the product's, set in its home (github:my-org/shop): every repository applies the same, so remove it here and change it there.",
      "`repo` must name this repository: a repository that extends a home describes only itself.",
    ]);
    expect(extendsProblems({ extends: "../shop", repo: { backend: "memory" }, environments: { test: "qa" } }, "../shop")).toEqual([]);
  });

  it("is the home's, with the repository's own settings and overrides", () => {
    const home = {
      tracker: { backend: "github", github: { owner: "my-org", repo: "shop" } },
      repo: { backend: "github", defaultBranch: "trunk" },
      roles: { engineer: ["bob"] },
      policy: { gateCheck: "revert", prValidate: { exempt: ["chore/*"] } },
      environments: { test: "staging", production: "production" },
      context: { overview: ["README.md"] },
      repositories: ["github:my-org/shop-api"],
    };
    const local = {
      extends: "github:my-org/shop",
      repo: { backend: "github", github: { owner: "my-org", repo: "shop-api" } },
      environments: { test: "api-staging" },
      policy: { prValidate: { exempt: ["deps/*"] } },
    };
    const merged = parseRepoConfig(mergeProductConfig(home, local));
    expect(merged).toMatchObject({
      extends: "github:my-org/shop",
      tracker: { github: { owner: "my-org", repo: "shop" } },
      repo: { github: { owner: "my-org", repo: "shop-api" }, defaultBranch: "main" },
      roles: { engineer: ["bob"] },
      policy: { gateCheck: "revert", prValidate: { exempt: ["deps/*"] } },
      environments: { test: "api-staging", production: "production" },
      repositories: ["github:my-org/shop-api"],
    });
    expect(merged.context).toBeUndefined(); // the home's documents are not this repository's
  });
});
