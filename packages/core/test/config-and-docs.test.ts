import { describe, expect, it } from "vitest";
import {
  GateEngine,
  GatesConfigSchema,
  lintDocument,
  loadDocumentSchemas,
  loadGatesConfig,
  parseRepoConfig,
} from "@kworum-sdlc/core";

describe("gates.yml", () => {
  it("loads, and every precondition it names exists", () => {
    const cfg = loadGatesConfig();
    expect(() => new GateEngine(cfg)).not.toThrow();
    expect(cfg.transitions.map((t) => t.name)).toContain("accept");
  });

  it("every non-terminal state has a way out, and every state is reachable", () => {
    const cfg = loadGatesConfig();
    const reachable = new Set(Object.values(cfg.creation).map((c) => c.initial));
    let grew = true;
    while (grew) {
      grew = false;
      for (const t of cfg.transitions) {
        if (t.from.some((f) => reachable.has(f)) && !reachable.has(t.to)) {
          reachable.add(t.to);
          grew = true;
        }
      }
    }
    // design is optional but still reachable
    for (const s of Object.keys(cfg.states)) expect(reachable, s).toContain(s);
    for (const [s, meta] of Object.entries(cfg.states)) {
      if (meta.terminal) continue;
      expect(cfg.transitions.some((t) => t.from.includes(s as never) && t.to !== s), `exit from ${s}`).toBe(true);
    }
  });

  it("rejects duplicate transitions and human transitions without roles", () => {
    const base = loadGatesConfig();
    const dup = { ...base, transitions: [...base.transitions, base.transitions[0]] };
    expect(() => GatesConfigSchema.parse(dup)).toThrow(/duplicate/);
    const noRoles = { ...base, transitions: [{ name: "x", from: ["intake"], to: "ready" }] };
    expect(() => GatesConfigSchema.parse(noRoles)).toThrow(/roles or system/);
  });

  it("rejects unknown preconditions and policy overrides at startup", () => {
    const base = loadGatesConfig();
    const bad = { ...base, transitions: base.transitions.map((t, i) => (i === 0 ? { ...t, requires: ["nope"] } : t)) };
    expect(() => new GateEngine(bad)).toThrow(/Unknown precondition "nope"/);
    expect(() => new GateEngine(base, { "no-such": "block" })).toThrow(/unknown transition/);
  });
});

describe(".kworum/config.yml", () => {
  it("applies defaults", () => {
    const cfg = parseRepoConfig({ tracker: { backend: "github", github: { owner: "o", repo: "r" } } });
    expect(cfg.roles).toEqual({});
    expect(cfg.policy.selfApproval).toEqual({});
  });

  it("requires a GitHub target for the GitHub backend", () => {
    expect(() => parseRepoConfig({ tracker: { backend: "github" } })).toThrow(/tracker.github/);
  });

  it("accepts groups or login lists for roles, and rejects unknown roles", () => {
    const cfg = parseRepoConfig({
      tracker: { backend: "memory" },
      roles: { "product-owner": ["alice"], engineer: "@org/engineers" },
      repo: { backend: "memory" },
    });
    expect(cfg.repo?.branchPattern).toBe("feature/issue-{id}-{slug}");
    expect(() => parseRepoConfig({ tracker: { backend: "memory" }, roles: { wizard: ["x"] } })).toThrow();
  });
});

describe("document linter", () => {
  const schemas = loadDocumentSchemas();
  const summary = (overrides: Record<string, string> = {}) =>
    [
      "# Phase 10 Initiative Summary",
      ...schemas["initiative-summary"]!.sections.map((s) => `## ${s}\n\n${overrides[s] ?? `Content for ${s}.`}`),
    ].join("\n\n");

  it("passes a complete document", () => {
    const r = lintDocument(summary(), "initiative-summary", schemas);
    expect(r.ok).toBe(true);
    expect(r.errors).toEqual([]);
  });

  it("reports missing and empty sections", () => {
    const doc = summary({ Glossary: "" }).replace(/## Blockers[\s\S]*?(?=## Next Steps)/, "");
    const r = lintDocument(doc, "initiative-summary", schemas);
    expect(r.ok).toBe(false);
    expect(r.errors).toEqual([
      'Section "Glossary" is empty; write "None identified." if there is nothing to say.',
      'Missing section "## Blockers".',
    ]);
  });

  it("accepts numbered headings and reports TBD as open items", () => {
    const doc = summary({ Integrations: "Payment provider: TBD" }).replace("## Overview", "## 1. Overview");
    const r = lintDocument(doc, "initiative-summary", schemas);
    expect(r.ok).toBe(true);
    expect(r.openItems).toEqual(["Integrations"]);
  });

  it("does not count an HTML comment as content", () => {
    const r = lintDocument(summary({ Blockers: "<!-- fill me in -->" }), "initiative-summary", schemas);
    expect(r.errors).toEqual(['Section "Blockers" is empty; write "None identified." if there is nothing to say.']);
  });

  it("names unknown document types", () => {
    expect(lintDocument("", "memo", schemas).errors[0]).toMatch(/Unknown document type "memo"/);
  });
});

describe("standards sources", () => {
  it("are the defaults, a GitHub repository (with a ref), or a folder", async () => {
    const { standardsSource, describeSource } = await import("@kworum-sdlc/core");
    expect(standardsSource("devops")).toMatchObject({ kind: "default" });
    expect(standardsSource("architecture", "github:acme/standards-architecture@v2")).toEqual({ kind: "github", owner: "acme", repo: "standards-architecture", ref: "v2" });
    expect(describeSource(standardsSource("architecture", "github:acme/arch"))).toBe("github:acme/arch");
    expect(standardsSource("architecture", "../standards")).toEqual({ kind: "path", path: "../standards" });
    expect(standardsSource("architecture", String.raw`C:\org\standards`)).toEqual({ kind: "path", path: String.raw`C:\org\standards` });
    expect(() => standardsSource("devops", "gitlab:acme/x")).toThrow('standards.devops "gitlab:acme/x" is not a source: use github:<owner>/<repo>[@<ref>] or a folder path.');
  });
});
