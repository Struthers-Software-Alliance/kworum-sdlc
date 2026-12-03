import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { githubLoginFromEmail, parseRemote, scanCi, scanDocs, scanStack } from "@kworum-sdlc/setup";

function tree(files: Record<string, string>): string {
  const root = mkdtempSync(join(tmpdir(), "sdlc-scan-"));
  for (const [p, c] of Object.entries(files)) {
    mkdirSync(join(root, p, ".."), { recursive: true });
    writeFileSync(join(root, p), c);
  }
  return root;
}

describe("parseRemote", () => {
  it.each([
    ["https://github.com/acme/web.git", "acme", "web"],
    ["https://github.com/acme/web", "acme", "web"],
    ["git@github.com:acme/web.git", "acme", "web"],
    ["ssh://git@github.com/acme/web.git", "acme", "web"],
    ["https://token@github.com/acme/my.repo.git", "acme", "my.repo"],
  ])("GitHub: %s", (url, owner, repo) => {
    expect(parseRemote(url)).toMatchObject({ backend: "github", owner, repo });
  });

  it.each([
    ["https://dev.azure.com/acme/Web%20Team/_git/portal", "acme", "Web Team", "portal"],
    ["https://acme@dev.azure.com/acme/web/_git/portal", "acme", "web", "portal"],
    ["git@ssh.dev.azure.com:v3/acme/web/portal", "acme", "web", "portal"],
    ["https://acme.visualstudio.com/web/_git/portal", "acme", "web", "portal"],
  ])("Azure DevOps: %s", (url, organization, project, repo) => {
    expect(parseRemote(url)).toMatchObject({ backend: "azure-devops", organization, project, repo });
  });

  it("anything else is unknown", () => {
    expect(parseRemote("https://gitlab.com/a/b.git").backend).toBe("unknown");
  });
});

describe("githubLoginFromEmail", () => {
  it("reads GitHub noreply addresses only", () => {
    expect(githubLoginFromEmail("12345+carol@users.noreply.github.com")).toBe("carol");
    expect(githubLoginFromEmail("carol@users.noreply.github.com")).toBe("carol");
    expect(githubLoginFromEmail("carol@example.com")).toBeUndefined();
  });
});

describe("scanStack", () => {
  it("detects a Bun + Next.js + Postgres monorepo and its test scripts", () => {
    const root = tree({
      "package.json": JSON.stringify({ name: "@acme/web", description: "A web app", workspaces: ["apps/*"], scripts: { test: "bun test" } }),
      "bun.lock": "",
      "tsconfig.json": "{}",
      "apps/site/package.json": JSON.stringify({
        dependencies: { next: "16", react: "19" },
        devDependencies: { playwright: "1", typescript: "5" },
        scripts: { "test:e2e": "bun test e2e", "test:watch": "x", build: "next build" },
      }),
      "apps/api/package.json": JSON.stringify({ dependencies: { pg: "8", "pg-boss": "12" }, scripts: { test: "bun test" } }),
    });
    const s = scanStack(root);
    expect(s.packageManager).toBe("bun");
    expect(s.languages).toEqual(["TypeScript"]);
    expect(s.frameworks).toEqual(["Next.js", "React"]);
    expect(s.databases).toEqual(["PostgreSQL"]);
    expect(s.testFrameworks).toEqual(expect.arrayContaining(["bun test", "Playwright"]));
    expect(s.testCommands).toEqual([
      { command: "bun test", cwd: "", label: "tests" },
      { command: "bun test", cwd: "apps/api", label: "tests" },
      { command: "bun run test:e2e", cwd: "apps/site", label: "e2e" },
    ]);
    expect(s.manifest).toEqual({ name: "@acme/web", description: "A web app" });
  });

  it("detects ASP.NET Core with xUnit and PostgreSQL", () => {
    const root = tree({
      "Acme.sln": "",
      "src/Api/Api.csproj": '<Project Sdk="Microsoft.NET.Sdk.Web"><ItemGroup><PackageReference Include="Npgsql.EntityFrameworkCore.PostgreSQL" /></ItemGroup></Project>',
      "tests/Api.Tests/Api.Tests.csproj": '<Project Sdk="Microsoft.NET.Sdk"><ItemGroup><PackageReference Include="xunit" /></ItemGroup></Project>',
    });
    const s = scanStack(root);
    expect(s).toMatchObject({ languages: ["C#"], frameworks: ["ASP.NET Core"], databases: ["PostgreSQL"], testFrameworks: ["xUnit"] });
    expect(s.testCommands).toEqual([{ command: "dotnet test", cwd: "", label: "tests" }]);
  });

  it("finds databases in compose files", () => {
    const root = tree({ "docker-compose.yml": "services:\n  db:\n    image: postgres:17\n" });
    expect(scanStack(root).databases).toEqual(["PostgreSQL"]);
  });
});

describe("scanCi", () => {
  it("reports whether each workflow runs on pull requests", () => {
    const root = tree({
      ".github/workflows/ci.yml": "on:\n  push:\n    branches: [main]\njobs: {}\n",
      ".github/workflows/pr.yml": "on: [push, pull_request]\njobs: {}\n",
    });
    expect(scanCi(root)).toEqual({
      system: "github-actions",
      workflows: [
        { path: ".github/workflows/ci.yml", onPullRequest: false },
        { path: ".github/workflows/pr.yml", onPullRequest: true },
      ],
    });
  });
});

describe("scanDocs", () => {
  it("classifies documentation and ignores READMEs inside the code", () => {
    const root = tree({
      "README.md": "# Acme\n\nAcme does things.\n",
      "docs/Architecture.md": "# How Acme is built\n",
      "docs/ProductUses.md": "# Uses\n",
      "docs/adr/0001-use-postgres.md": "# Use Postgres\n",
      "docs/style.md": "# Style\n",
      "CHANGELOG.md": "# Changes\n",
      "src/lib/README.md": "# lib\n",
    });
    expect(scanDocs(root).map((d) => [d.path, d.kind])).toEqual([
      ["README.md", "overview"],
      ["docs/adr/0001-use-postgres.md", "architecture"],
      ["docs/Architecture.md", "architecture"],
      ["docs/ProductUses.md", "requirements"],
      ["docs/style.md", "other"],
    ]);
  });
});

describe("suggestions from real-world shapes", () => {
  it("never suggests bots or AI agent accounts for roles", async () => {
    const { suggestedPeople } = await import("@kworum-sdlc/setup");
    const facts = { git: { authors: [{ name: "x", email: "e", commits: 1, githubLogin: "dependabot[bot]" }] } } as never;
    expect(
      suggestedPeople(facts, { contributors: ["claude", "bob", "Copilot", "renovate-bot", "github-actions", "carol"].map((login) => ({ login })) }),
    ).toEqual(["bob", "carol"]);
  });

  it("takes the first sentence of the README as the description, without markup", async () => {
    const { firstParagraph } = await import("@kworum-sdlc/setup");
    const root = tree({
      "README.md": "# T\n\n[![badge](x)](y)\n\nForms are made of *sections*, which hold **questions**. More text follows here.\n",
      "LONG.md": `# T\n\n${"word ".repeat(60)}end.\n`,
    });
    expect(firstParagraph(root, "README.md")).toBe("Forms are made of sections, which hold questions.");
    const long = firstParagraph(root, "LONG.md")!;
    expect(long.length).toBeLessThanOrEqual(160);
    expect(long.endsWith("word…")).toBe(true);
  });
});
