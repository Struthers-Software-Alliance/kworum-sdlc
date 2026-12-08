import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { createBacklogFromFile, createRuntime, exportDashboard, exportRoadmapFile, preToolUseHook, runDigest, syncProjectBoard } from "@kworum-sdlc/runtime";
import { parseRepoConfig } from "@kworum-sdlc/core";
import { MemoryProvider } from "@kworum-sdlc/provider-memory";
import type { GraphQL } from "@kworum-sdlc/provider-github";

function repoWith(files: Record<string, string>): string {
  const root = mkdtempSync(join(tmpdir(), "sdlc-rt-"));
  for (const [path, content] of Object.entries(files)) {
    mkdirSync(join(root, path, ".."), { recursive: true });
    writeFileSync(join(root, path), content);
  }
  return root;
}

const memoryConfig = `
tracker: { backend: memory }
repo: { backend: memory }
roles:
  product-owner: [local-user]
  engineer: [local-user]
`;

describe("createRuntime", () => {
  it("finds .kworum/config.yml from a subdirectory and persists memory state there", async () => {
    const root = repoWith({ ".kworum/config.yml": memoryConfig, "src/a/.keep": "" });
    const rt = createRuntime({ cwd: join(root, "src", "a") });
    expect(rt.root).toBe(root);
    const { ref } = await rt.service.create({ type: "feature", title: "Hello", summary: "S", acceptanceCriteria: [{ id: "AC-1", text: "Given…" }] });
    // a second runtime (e.g. the CLI next to the MCP server) sees the same item
    const again = createRuntime({ cwd: root });
    expect((await again.service.tracker.get(ref)).title).toBe("Hello");
  });

  it("explains a missing config", () => {
    const root = repoWith({ "README.md": "" });
    expect(() => createRuntime({ cwd: root })).toThrow(/No \.kworum\/config\.yml/);
  });

  it("uses a repo's own gates.yml and extra document types", () => {
    const root = repoWith({
      ".kworum/config.yml": memoryConfig,
      ".kworum/gates.yml": `
version: 1
states:
  intake: { gate: Todo, terminal: false }
  ready: { gate: Todo, terminal: false }
  design: { gate: Todo, terminal: false }
  development: { gate: Doing, terminal: false }
  review: { gate: Doing, terminal: false }
  testing: { gate: Doing, terminal: false }
  uat: { gate: Doing, terminal: false }
  released: { gate: Done, terminal: true }
  cancelled: { gate: Done, terminal: true }
creation:
  initiative: { initial: intake, roles: [product-owner] }
  feature: { initial: intake, roles: [product-owner] }
  bug: { initial: intake, roles: [engineer] }
  defect: { initial: development, roles: [engineer] }
  task: { initial: development, roles: [engineer], owner: actor }
transitions:
  - { name: start, from: [intake], to: development, roles: [engineer], owner: actor }
  - { name: finish, from: [development], to: released, roles: [engineer] }
`,
      ".kworum/documents.yml": "runbook:\n  title: Runbook\n  sections: [Purpose, Steps]\n",
    });
    const rt = createRuntime({ cwd: root });
    expect(rt.service.gates.config.transitions.map((t) => t.name)).toEqual(["start", "finish"]);
    expect(rt.service.gates.gateOf("development")).toBe("Doing");
    expect(Object.keys(rt.service.documents)).toEqual(expect.arrayContaining(["runbook", "initiative-summary"]));
  });

  it("rejects an invalid custom gates.yml at startup", () => {
    const root = repoWith({ ".kworum/config.yml": memoryConfig, ".kworum/gates.yml": "version: 2\n" });
    expect(() => createRuntime({ cwd: root })).toThrow();
  });
});

describe("a product in several repositories: folders on the memory backend (ADR-014)", () => {
  const HOME = "tracker: { backend: memory, memory: { user: alice } }\nroles:\n  product-owner: [alice]\n  engineer: [alice, bob]\n";
  function product(files: Record<string, string> = {}) {
    const root = repoWith({
      "shop/.kworum/config.yml": `${HOME}repositories: [../api]\n`,
      "api/.kworum/config.yml": "extends: ../shop\nrepo: { backend: memory, defaultBranch: trunk }\n",
      ...files,
    });
    return { shop: join(root, "shop"), api: join(root, "api") };
  }
  const draft = { type: "feature" as const, title: "Export answers", summary: "S", acceptanceCriteria: [{ id: "AC-1", text: "Given answers, when I export them, then I get a CSV file." }] };

  it("runs a code repository on its home's configuration and tracker, and sees each repository's pull requests from the others", async () => {
    const { shop, api } = product();
    const code = createRuntime({ cwd: api });
    expect(code.config.roles).toEqual({ "product-owner": ["alice"], engineer: ["alice", "bob"] });
    expect(code.config.repo?.defaultBranch).toBe("trunk");
    expect(code.product).toEqual({ home: "../shop", here: "api", others: ["shop"], listed: true });
    const home = createRuntime({ cwd: shop });
    expect(home.product).toEqual({ home: null, here: "shop", others: ["api"], listed: true });

    const { ref } = await code.service.create(draft);
    expect((await home.service.tracker.get(ref)).title).toBe("Export answers");
    await code.service.repo!.createBranch(`feature/issue-${ref.id}-export`);
    const pr = await code.service.repo!.openPullRequest({ branch: `feature/issue-${ref.id}-export`, title: "Export", body: "", closes: [ref] });
    expect(pr).toMatchObject({ display: "api!1", repository: "api" });
    expect((await home.service.repo!.pullRequestsFor(ref)).map((p) => p.ref.display)).toEqual(["api!1"]);
  });

  it("refuses the product's settings in a code repository, and a workflow of its own", () => {
    const { api } = product({ "api/.kworum/config.yml": "extends: ../shop\nrepo: { backend: memory }\nroles: { engineer: [bob] }\n" });
    expect(() => createRuntime({ cwd: api })).toThrow(
      ".kworum/config.yml extends ../shop, and:\n- `roles` is the product's, set in its home (../shop): every repository applies the same, so remove it here and change it there.",
    );
    const own = product({ "api/.kworum/gates.yml": "version: 1\n" });
    expect(() => createRuntime({ cwd: own.api })).toThrow(
      "- .kworum/gates.yml is the product's, in its home (../shop): every repository applies the same, so delete it here and change the home's.",
    );
  });

  it("knows when the home does not list a code repository", () => {
    const { api } = product({ "shop/.kworum/config.yml": HOME });
    expect(createRuntime({ cwd: api }).product).toMatchObject({ here: "api", others: ["shop"], listed: false });
  });

  it("guards a code repository's own default branch, without reading the home's tracker for it", async () => {
    const { api } = product();
    const out = await preToolUseHook({ tool_name: "Bash", tool_input: { command: "git push" }, cwd: api }, { branchOf: () => "trunk" });
    expect(out?.hookSpecificOutput.permissionDecision).toBe("deny");
  });
});

describe("planning an initiative locally (memory backend)", () => {
  it("reads stage documents from the working tree and writes created refs back into the backlog plan", async () => {
    const sections = ["Overview", "Glossary", "User Roles and Workflows", "Capabilities", "Integrations", "Business Constraints", "Scope and Boundaries", "Blockers", "Next Steps"];
    const root = repoWith({
      ".kworum/config.yml": memoryConfig,
      "docs/sdlc/reminders/initiative-summary.md": sections.map((s) => `## ${s}\n\nNone identified.\n`).join("\n"),
    });
    const rt = createRuntime({ cwd: root });
    const { ref } = await rt.service.create({ type: "initiative", title: "Reminders", summary: "S", references: ["docs/sdlc/reminders/"] });
    await rt.service.transition(ref, "summary-complete");

    const plan = join("docs", "sdlc", "reminders", "backlog-plan.md");
    mkdirSync(join(root, "docs", "sdlc", "reminders"), { recursive: true });
    writeFileSync(
      join(root, plan),
      `Initiative: ${ref.display}\n\n## F1: Send a reminder\nType: feature\n\nOne reminder.\n\n### Acceptance criteria\n- Given progress, when 24h remain, then one reminder is sent.\n`,
    );
    const first = await createBacklogFromFile(rt, plan, { markReady: true });
    expect(first.errors).toEqual([]);
    expect(first.items).toEqual([expect.objectContaining({ id: "F1", action: "created", ref: "#2", state: "ready" })]);
    expect(readFileSync(join(root, plan), "utf8")).toContain("## F1: Send a reminder\nType: feature\nWork item: #2\n");

    const again = await createBacklogFromFile(rt, plan);
    expect(again.items.map((i) => i.action)).toEqual(["skip-existing"]);
  });
});

describe("the Claude Code gate-guard hook", () => {
  const bash = (command: string, cwd: string) => ({ hook_event_name: "PreToolUse", tool_name: "Bash", tool_input: { command }, cwd });

  it("denies a commit on a work item's branch until the item is accepted", async () => {
    const root = repoWith({ ".kworum/config.yml": memoryConfig });
    const rt = createRuntime({ cwd: root });
    const { ref } = await rt.service.create({ type: "feature", title: "CSV export", summary: "S", acceptanceCriteria: [{ id: "AC-1", text: "Given a form, when exported, then a CSV downloads." }] });
    await rt.service.transition(ref, "mark-ready");
    const deps = { runtime: () => rt, branchOf: () => `feature/issue-${ref.id}-csv-export` };

    const denied = await preToolUseHook(bash('git commit -m "start"', root), deps);
    expect(denied?.hookSpecificOutput).toMatchObject({ hookEventName: "PreToolUse", permissionDecision: "deny" });
    expect(denied?.hookSpecificOutput.permissionDecisionReason).toMatch(/^Kworum SDLC: .* is in ready/);

    await rt.service.transition(ref, "accept");
    expect(await preToolUseHook(bash('git commit -m "start"', root), deps)).toBeNull();
  });

  it("lets everything through outside an SDLC repository, and for other tools", async () => {
    const plain = repoWith({ "README.md": "" });
    expect(await preToolUseHook(bash("git push origin HEAD:main", plain), { branchOf: () => "main" })).toBeNull();
    const root = repoWith({ ".kworum/config.yml": memoryConfig });
    expect(await preToolUseHook({ tool_name: "Edit", tool_input: { file_path: "x" }, cwd: root })).toBeNull();
    expect(await preToolUseHook("not an event")).toBeNull();
  });

  it("denies pushing to the default branch", async () => {
    const root = repoWith({ ".kworum/config.yml": memoryConfig });
    const out = await preToolUseHook(bash("git push", root), { branchOf: () => "main" });
    expect(out?.hookSpecificOutput.permissionDecisionReason).toContain("Never push to main");
    // Claude Code on Windows runs shell commands through its PowerShell tool.
    const ps = await preToolUseHook({ tool_name: "PowerShell", tool_input: { command: "git add -A; git push" }, cwd: root }, { branchOf: () => "main" });
    expect(ps?.hookSpecificOutput.permissionDecision).toBe("deny");
  });
});

describe("roadmap export to the configured file", () => {
  it("updates the file from work items that reference it, and --check reports without writing", async () => {
    const roadmap = `{\n  "updated": "2026-01-01",\n  "phases": [\n    {\n      "id": "10",\n      "closed": null\n    }\n  ],\n  "items": [\n    {\n      "id": "reminders",\n      "phase": "10",\n      "state": "planned",\n      "pr": null\n    }\n  ]\n}\n`;
    const root = repoWith({
      ".kworum/config.yml": `${memoryConfig}exports:\n  roadmap: { path: web/status.json }\n`,
      "web/status.json": roadmap,
    });
    const rt = createRuntime({ cwd: root });
    const { ref } = await rt.service.create({ type: "feature", title: "Reminders", summary: "S", references: ["roadmap:reminders"], acceptanceCriteria: [{ id: "AC-1", text: "Given progress, when 24h remain, then one reminder is sent." }] });
    await rt.service.transition(ref, "mark-ready");
    await rt.service.transition(ref, "accept");

    const check = await exportRoadmapFile(rt, { check: true, today: "2026-12-03" });
    expect(check).toMatchObject({ changed: true, changes: ["item reminders: planned → in-progress"] });
    expect(readFileSync(join(root, "web/status.json"), "utf8")).toBe(roadmap);

    await exportRoadmapFile(rt, { today: "2026-12-03" });
    const written = JSON.parse(readFileSync(join(root, "web/status.json"), "utf8"));
    expect(written).toMatchObject({ updated: "2026-12-03", items: [{ id: "reminders", state: "in-progress" }] });
  });

  it("explains a missing configuration", async () => {
    const rt = createRuntime({ cwd: repoWith({ ".kworum/config.yml": memoryConfig }) });
    await expect(exportRoadmapFile(rt)).rejects.toThrow(/exports\.roadmap/);
  });
});

describe("standards", () => {
  it("reads the Kworum defaults when the config names none", async () => {
    const rt = createRuntime({ cwd: repoWith({ ".kworum/config.yml": memoryConfig }) });
    for (const domain of ["architecture", "devops"] as const) {
      const st = await rt.standards(domain);
      expect(st).toMatchObject({ domain, source: "kworum defaults", missing: ["template"] });
      expect(st.files.options).toMatch(/^# (Architecture options|DevOps catalog)/);
      expect(st.files.instructions).toContain("Never invent.");
    }
  });

  it("reads an organization's folder instead, whole, and explains one with nothing in it", async () => {
    const root = repoWith({
      ".kworum/config.yml": `${memoryConfig}standards:\n  architecture: ../org-standards\n  devops: empty-standards\n`,
    });
    mkdirSync(join(root, "..", "org-standards", ".claude"), { recursive: true });
    writeFileSync(join(root, "..", "org-standards", ".claude", "options.md"), "# Ours\n");
    writeFileSync(join(root, "..", "org-standards", ".claude", "template.md"), "# Our template\n");
    const rt = createRuntime({ cwd: root });
    expect(await rt.standards("architecture")).toEqual({
      domain: "architecture",
      source: "../org-standards",
      files: { options: "# Ours\n", template: "# Our template\n" },
      missing: ["instructions"],
    });
    await expect(rt.standards("devops")).rejects.toThrow(
      "No devops standards at empty-standards: it has none of .claude/options.md, .claude/instructions.md, .claude/template.md. Check standards.devops in .kworum/config.yml, or remove it to use the Kworum defaults.",
    );
  });
});

describe("the daily digest and the dashboard export", () => {
  async function withReadyItem(extra: string) {
    const rt = createRuntime({ cwd: repoWith({ ".kworum/config.yml": memoryConfig + extra }) });
    const { ref } = await rt.service.create({
      type: "feature",
      title: "Reminders",
      summary: "Reminders.",
      acceptanceCriteria: [{ id: "AC-1", text: "Given a form, when it closes, then its owner is told." }],
    });
    await rt.service.transition(ref, "mark-ready");
    return rt;
  }
  const digestPolicy = "policy:\n  digest: { chat: slack }\n";

  it("posts to the webhook as JSON, and does not post without one or on a dry run", async () => {
    const rt = await withReadyItem(digestPolicy);
    const sent: { url: string; body: unknown }[] = [];
    const fetch = (async (url: string, init: RequestInit) => {
      sent.push({ url, body: JSON.parse(String(init.body)) });
      return new Response("ok");
    }) as typeof globalThis.fetch;

    expect((await runDigest(rt, { dryRun: true, webhook: "https://hooks.example/x", fetch })).status).toBe("dry-run");
    expect((await runDigest(rt, { webhook: "", fetch })).status).toBe("no-webhook");
    expect(sent).toEqual([]);

    const r = await runDigest(rt, { webhook: "https://hooks.example/x", fetch });
    expect(r).toMatchObject({ enabled: true, status: "posted", people: ["local-user"] });
    expect(r.markdown).toContain("Ready to accept: 1 item");
    expect(sent).toHaveLength(1);
    expect(sent[0]!.url).toBe("https://hooks.example/x");
    expect((sent[0]!.body as { text: string }).text).toContain("*local-user* (product-owner, engineer)");
  });

  it("says what to check when the webhook refuses it, and is off without policy.digest", async () => {
    const rt = await withReadyItem(digestPolicy);
    const fetch = (async () => new Response("invalid_token", { status: 403 })) as unknown as typeof globalThis.fetch;
    await expect(runDigest(rt, { webhook: "https://hooks.example/x", fetch })).rejects.toThrow(
      "The slack webhook refused the digest (HTTP 403: invalid_token). Check that KWORUM_DIGEST_WEBHOOK holds a current incoming-webhook URL for slack, and that policy.digest.chat names the chat it belongs to.",
    );
    expect((await runDigest(await withReadyItem(""))).status).toBe("off");
  });

  it("gives the dashboard with where exports.dashboard keeps it, and explains a missing export", async () => {
    const rt = await withReadyItem("exports:\n  dashboard: { days: 14 }\n");
    const d = await exportDashboard(rt);
    expect(d).toMatchObject({ branch: "kworum/dashboard", path: "index.md", days: 14 });
    expect(d.markdown).toMatch(/^## SDLC dashboard: the last 14 days/);
    await expect(exportDashboard(await withReadyItem(""))).rejects.toThrow(/exports\.dashboard/);
  });
});

describe("the project board sync", () => {
  it("sends every SDLC item to the board, adding only open ones, and explains a missing project", async () => {
    const mem = new MemoryProvider({ currentUser: { login: "local-user" } });
    const config = parseRepoConfig({
      tracker: { backend: "github", github: { owner: "acme", repo: "web", project: { number: 3 } } },
      roles: { "product-owner": ["local-user"], engineer: ["local-user"] },
    });
    const rt = createRuntime({ cwd: repoWith({}), config, tracker: mem, repo: mem });
    const draft = (title: string) => ({ type: "feature" as const, title, summary: `${title}.`, acceptanceCriteria: [{ id: "AC-1", text: "Given a form, when it closes, then its owner is told." }] });
    const open = (await rt.service.create(draft("Open"))).ref;
    const gone = (await rt.service.create(draft("Gone"))).ref;
    await rt.service.transition(gone, "cancel", { comment: "Not needed." });

    const seen: Record<string, unknown>[] = [];
    const graphql = (async (query: string, v: Record<string, unknown> = {}) => {
      seen.push({ op: /(?:query|mutation) (\w+)/.exec(query)![1], ...v });
      if (query.includes("KworumProject")) {
        const opts = (name: string, values: readonly string[]) => ({ id: name, name, dataType: "SINGLE_SELECT", options: values.map((x) => ({ id: `${name}:${x}`, name: x })) });
        return { repositoryOwner: { projectV2: { id: "P", title: "Board", url: "u", fields: { nodes: [opts("SDLC state", ["intake", "cancelled"]), opts("SDLC priority", ["normal"])] } } } };
      }
      if (query.includes("KworumBoardItems")) return { node: { items: { pageInfo: { hasNextPage: false, endCursor: null }, nodes: [] } } };
      if (query.includes("KworumIssueId")) return { repository: { issue: { id: `N${v.number}` } } };
      if (query.includes("KworumAddItem")) return { addProjectV2ItemById: { item: { id: `I${v.content}` } } };
      return {};
    }) as GraphQL;

    const r = await syncProjectBoard(rt, { graphql });
    expect(r.changes).toEqual([`${open.display} added to the project`, `${open.display} SDLC state set to intake`, `${open.display} SDLC priority set to normal`]);
    expect(seen[0]).toMatchObject({ op: "KworumProject", owner: "acme", number: 3 });

    const none = createRuntime({ cwd: repoWith({}), config: parseRepoConfig({ tracker: { backend: "memory" }, roles: {} }), tracker: mem, repo: mem });
    await expect(syncProjectBoard(none, { graphql })).rejects.toThrow(/tracker\.github\.project\.number/);
  });
});
