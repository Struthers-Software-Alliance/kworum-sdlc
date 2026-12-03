import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { createBacklogFromFile, createRuntime } from "@kworum-sdlc/runtime";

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
