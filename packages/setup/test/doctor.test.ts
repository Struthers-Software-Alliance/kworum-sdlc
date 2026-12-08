import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { KWORUM_VERSION } from "@kworum-sdlc/core";
import { KWORUM_ACTION, KWORUM_ACTION_REPO, doctor, formatChecks, renderWorkflow, type Check } from "@kworum-sdlc/setup";

function repoWith(files: Record<string, string>): string {
  const root = mkdtempSync(join(tmpdir(), "sdlc-doctor-"));
  for (const [path, content] of Object.entries(files)) {
    mkdirSync(join(root, path, ".."), { recursive: true });
    writeFileSync(join(root, path), content);
  }
  return root;
}

const allRoles = `
version: 1
tracker: { backend: memory }
repo: { backend: memory }
roles:
  product-owner: [local-user]
  architect: [alice]
  engineer: [local-user, bob]
  tester: [carol]
  devops: [dave]
`;

const by = (checks: Check[], status: Check["status"]) => checks.filter((c) => c.status === status);

describe("kw doctor", () => {
  it("says how to start when there is no config", async () => {
    const checks = await doctor({ cwd: repoWith({ "README.md": "" }) });
    expect(checks).toHaveLength(1);
    expect(checks[0]).toMatchObject({ status: "fail", name: "config", fix: expect.stringMatching(/kw adopt/) });
  });

  it("passes a complete setup, signed in with roles", async () => {
    const checks = await doctor({ cwd: repoWith({ ".kworum/config.yml": allRoles }) });
    expect(by(checks, "fail")).toEqual([]);
    expect(by(checks, "warn")).toEqual([]);
    expect(checks.find((c) => c.name === "tracker")?.detail).toMatch(/local-user \(product-owner, engineer\)/);
    expect(formatChecks(checks)).toMatch(/All good\.$/);
  });

  it("refuses a config from a newer kw, and names unknown settings", async () => {
    const newer = await doctor({ cwd: repoWith({ ".kworum/config.yml": allRoles.replace("version: 1", "version: 2") }) });
    expect(by(newer, "fail")[0]?.detail).toMatch(/version 2, but this kw reads up to version 1\. Update kw/);
    // nothing is asked of the tracker with a config it cannot read
    expect(newer.some((c) => c.name === "tracker")).toBe(false);

    const typo = await doctor({ cwd: repoWith({ ".kworum/config.yml": `${allRoles}polcy: { gateCheck: block }\nrepo2: x\n`.replace("repo: { backend: memory }", "repo: { backend: memory, defaultBrnach: main }") }) });
    expect(by(typo, "fail")).toEqual([]);
    expect(by(typo, "warn")[0]?.detail).toMatch(/repo\.defaultBrnach, polcy, repo2/);
  });

  it("lists schema errors by setting", async () => {
    const checks = await doctor({ cwd: repoWith({ ".kworum/config.yml": `tracker: { backend: github }\npolicy: { gateCheck: sometimes }\n` }) });
    const fail = by(checks, "fail")[0]!;
    expect(fail.detail).toMatch(/^\.kworum\/config\.yml is not valid:\n- policy\.gateCheck: /);
  });

  it("warns about a role nobody holds, naming what is stuck", async () => {
    const checks = await doctor({ cwd: repoWith({ ".kworum/config.yml": allRoles.replace("  architect: [alice]\n", "") }), offline: true });
    const warn = by(checks, "warn").find((c) => c.name === "roles")!;
    expect(warn.detail).toMatch(/^Nobody holds architect, so nobody can: .*approve-architecture/);
    // revise-summary is also open to engineers, so it is not stuck
    expect(warn.detail).not.toMatch(/revise-summary/);
    expect(warn.fix).toMatch(/roles\.architect/);
  });

  it("names a separation-of-duties policy for a transition the workflow lacks", async () => {
    const checks = await doctor({ cwd: repoWith({ ".kworum/config.yml": `${allRoles}policy: { selfApproval: { accept: block, tst-pass: block } }\n` }) });
    const fail = by(checks, "fail")[0]!;
    expect(fail).toMatchObject({ name: "policy", detail: expect.stringMatching(/: tst-pass\.$/), fix: expect.stringMatching(/accept, test-pass, uat-pass/) });
    // the service cannot be built, so nothing online runs
    expect(checks.some((c) => c.name === "tracker")).toBe(false);
  });

  it("checks custom gates and the GitHub workflow file offline", async () => {
    const github = allRoles.replace("tracker: { backend: memory }\nrepo: { backend: memory }", "tracker: { backend: github, github: { owner: acme, repo: shop } }\nrepo: { backend: github, defaultBranch: main }");
    const missing = await doctor({ cwd: repoWith({ ".kworum/config.yml": github, ".kworum/gates.yml": "version: 1\nstates: {}\n" }), offline: true });
    expect(by(missing, "fail").map((c) => c.name)).toEqual(["workflow"]);
    expect(by(missing, "warn").find((c) => c.name === "automation")?.fix).toMatch(/kw adopt --force/);

    const old = await doctor({ cwd: repoWith({ ".kworum/config.yml": github, ".github/workflows/kworum.yml": "name: Kworum SDLC\n" }), offline: true });
    expect(by(old, "warn").find((c) => c.name === "automation")?.detail).toMatch(/differs/);

    const current = await doctor({ cwd: repoWith({ ".kworum/config.yml": github, ".github/workflows/kworum.yml": renderWorkflow().replace(/\n/g, "\r\n") }), offline: true });
    expect(current.find((c) => c.name === "automation")?.status).toBe("ok");
    expect(by(current, "fail")).toEqual([]);
  });

  it("names a workflow that runs the action from a branch, or a release other than this kw's", async () => {
    const github = allRoles.replace("tracker: { backend: memory }\nrepo: { backend: memory }", "tracker: { backend: github, github: { owner: acme, repo: shop } }\nrepo: { backend: github, defaultBranch: main }");
    const automation = async (ref: string) => {
      const workflow = renderWorkflow().replaceAll(KWORUM_ACTION, `${KWORUM_ACTION_REPO}@${ref}`);
      const checks = await doctor({ cwd: repoWith({ ".kworum/config.yml": github, ".github/workflows/kworum.yml": workflow }), offline: true });
      return checks.find((c) => c.name === "automation")!;
    };
    const current = `v${KWORUM_VERSION}`;
    const adopt = `Run "kw adopt --force" to propose the workflow pinned to ${current} in a pull request.`;

    expect(await automation("main")).toEqual({
      status: "warn",
      name: "automation",
      detail: ".github/workflows/kworum.yml runs the Kworum action from main, not a release: every change to Kworum changes this repository's checks, unreviewed.",
      fix: adopt,
    });
    expect(await automation("v0.0.1")).toMatchObject({ detail: `.github/workflows/kworum.yml runs Kworum v0.0.1, older than this kw (${current}).`, fix: adopt });
    expect(await automation("v999.0.0")).toMatchObject({
      detail: `.github/workflows/kworum.yml runs Kworum v999.0.0, newer than this kw (${current}).`,
      fix: expect.stringMatching(/^Update kw to that release/),
    });
    expect((await automation(current)).status).toBe("ok");
  });

  it("checks a code repository of a product offline: its own settings, no rules of its own, the code repository's workflow", async () => {
    const code = "version: 1\nextends: github:acme/shop\nrepo: { backend: github, github: { owner: acme, repo: shop-api } }\n";
    const workflow = renderWorkflow({ codeRepository: true });
    const ok = await doctor({ cwd: repoWith({ ".kworum/config.yml": code, ".github/workflows/kworum.yml": workflow }), offline: true });
    expect(ok).toEqual([
      { status: "ok", name: "config", detail: expect.stringMatching(/\(version 1\): this repository's own settings; the rest is its home's, github:acme\/shop\.$/) },
      { status: "ok", name: "automation", detail: ".github/workflows/kworum.yml is current." },
    ]);

    // The home's workflow file, a rule of its own, and a setting that is the product's.
    const home = await doctor({ cwd: repoWith({ ".kworum/config.yml": code, ".github/workflows/kworum.yml": renderWorkflow(), ".kworum/gates.yml": "version: 1\n" }), offline: true });
    expect(home.filter((c) => c.status !== "ok")).toEqual([
      {
        status: "fail",
        name: "workflow",
        detail: ".kworum/gates.yml is the product's, in its home (github:acme/shop).",
        fix: "Delete it here, and make the change in github:acme/shop's .kworum/gates.yml: every repository applies the same rules.",
      },
      expect.objectContaining({ status: "warn", name: "automation", detail: ".github/workflows/kworum.yml differs from the one this kw writes (an older kw, or edited by hand)." }),
    ]);
    const shared = await doctor({ cwd: repoWith({ ".kworum/config.yml": `${code}roles: { engineer: [bob] }\n` }), offline: true });
    expect(by(shared, "fail")).toEqual([
      {
        status: "fail",
        name: "config",
        detail: "`roles` is the product's, set in its home (github:acme/shop): every repository applies the same, so remove it here and change it there.",
        fix: "Fix .kworum/config.yml: see docs/configuration.md for every setting.",
      },
    ]);
  });

  it("checks a code repository of a product online: its home, the sign-in, and whether the home lists it", async () => {
    const home = "version: 1\ntracker: { backend: memory, memory: { user: bob } }\nroles: { product-owner: [alice], engineer: [bob] }\n";
    const files = (listed: boolean) => ({
      "shop/.kworum/config.yml": listed ? `${home}repositories: [../api]\n` : home,
      "api/.kworum/config.yml": "version: 1\nextends: ../shop\nrepo: { backend: memory }\n",
    });
    const listed = await doctor({ cwd: join(repoWith(files(true)), "api") });
    expect(listed.map((c) => [c.status, c.name, c.detail])).toEqual([
      ["ok", "config", expect.stringMatching(/its home's, \.\.\/shop\.$/)],
      ["ok", "home", "Reads the product's configuration, workflow and document types from ../shop."],
      ["ok", "tracker", "Signed in to memory as bob (engineer)."],
      ["ok", "repositories", "The product's repositories: api, shop."],
    ]);
    const unlisted = await doctor({ cwd: join(repoWith(files(false)), "api") });
    expect(unlisted.find((c) => c.name === "repositories")).toEqual({
      status: "warn",
      name: "repositories",
      detail:
        "../shop does not list this repository (api) under repositories, so the home and the product's other repositories do not see its pull requests. An item with a change here could be released before that change ships.",
      fix: "Add ../api to repositories in ../shop's .kworum/config.yml.",
    });
  });

  it("reports an unreadable standards source", async () => {
    const checks = await doctor({ cwd: repoWith({ ".kworum/config.yml": `${allRoles}standards: { devops: ./nowhere }\n` }) });
    expect(by(checks, "fail").find((c) => c.name === "standards")?.detail).toMatch(/No devops standards at/);
  });
});
