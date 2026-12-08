/**
 * The plugin's skills and subagents are prompts, but they name real things: MCP tools, gate
 * transitions, subagents, templates. These checks keep the names in step with the code.
 */
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { loadDocumentSchemas, loadGatesConfig, lintDocument, parseRepoConfig } from "@kworum-sdlc/core";
import { MemoryProvider } from "@kworum-sdlc/provider-memory";
import { createRuntime } from "@kworum-sdlc/runtime";
import { createSdlcMcpServer } from "@kworum-sdlc/mcp-server";

const root = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "..");
const read = (path: string) => readFileSync(join(root, path), "utf8").replace(/\r\n/g, "\n");

const skills = readdirSync(join(root, "skills")).map((name) => ({ name, path: `skills/${name}/SKILL.md` }));
const agents = readdirSync(join(root, "agents"))
  .filter((f) => f.endsWith(".md"))
  .map((f) => ({ name: f.replace(/\.md$/, ""), path: `agents/${f}` }));
/**
 * Subagents that inherit the session's tools: the functional-tester drives whatever browser MCP
 * server the session has, and those tool names differ between setups. Every other subagent
 * names its tools.
 */
const INHERITS_TOOLS = new Set(["functional-tester"]);
const prompts = [...skills, ...agents].map((p) => ({ ...p, text: read(p.path) }));

function frontmatter(text: string): Record<string, string> {
  const m = /^---\n([\s\S]*?)\n---\n/.exec(text);
  if (!m) return {};
  return Object.fromEntries(
    m[1]!.split("\n").flatMap((line) => {
      const kv = /^([a-z-]+):\s*(.*)$/.exec(line);
      return kv ? [[kv[1]!, kv[2]!]] : [];
    }),
  );
}

async function toolNames(): Promise<string[]> {
  const mem = new MemoryProvider({ currentUser: { login: "alice" } });
  const config = parseRepoConfig({ tracker: { backend: "memory" }, repo: { backend: "memory" }, roles: { engineer: ["alice"] } });
  const rt = createRuntime({ config, tracker: mem, repo: mem, cwd: process.cwd() });
  const [a, b] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: "test", version: "0" });
  await Promise.all([createSdlcMcpServer(() => rt).connect(a), client.connect(b)]);
  return (await client.listTools()).tools.map((t) => t.name);
}

describe("plugin skills and subagents", () => {
  it("each has front matter naming it, with a description", () => {
    for (const p of prompts) {
      const fm = frontmatter(p.text);
      expect(fm.name, p.path).toBe(p.name);
      expect(fm.description?.length ?? 0, p.path).toBeGreaterThan(40);
    }
    for (const a of agents) {
      if (INHERITS_TOOLS.has(a.name)) expect(frontmatter(read(a.path)).tools, a.path).toBeUndefined();
      else expect(frontmatter(read(a.path)).tools, a.path).toBeTruthy();
    }
  });

  it("name only MCP tools that exist", async () => {
    const tools = new Set(await toolNames());
    for (const p of prompts) {
      for (const [name] of p.text.matchAll(/\bkw(?:orum)?_[a-z_]+/g)) expect(tools.has(name), `${p.path} names ${name}`).toBe(true);
    }
  });

  it("name only transitions the default gate rules define", () => {
    const transitions = new Set(loadGatesConfig().transitions.map((t) => t.name));
    for (const p of prompts) {
      for (const m of p.text.matchAll(/kw_(?:check_)?transition`\s+with\s+`([a-z-]+)`/g)) {
        expect(transitions.has(m[1]!), `${p.path} names transition ${m[1]}`).toBe(true);
      }
    }
  });

  it("name only skills that exist, as /name or kw:name", () => {
    const names = new Set(skills.map((s) => s.name));
    for (const p of prompts) {
      for (const m of p.text.matchAll(/`\/([a-z-]+)[` ]|\bkw:([a-z-]+)/g)) {
        expect(names.has(m[1] ?? m[2]!), `${p.path} names skill ${m[1] ?? m[2]}`).toBe(true);
      }
    }
  });

  it("name only subagents that exist, and link only files that exist", () => {
    const names = new Set(agents.map((a) => a.name));
    for (const p of prompts) {
      for (const m of p.text.matchAll(/\*\*([a-z-]+)\*\* subagent/g)) expect(names.has(m[1]!), `${p.path} names ${m[1]}`).toBe(true);
      for (const m of p.text.matchAll(/\]\(([^)#:]+\.md)\)/g)) {
        expect(existsSync(join(root, dirname(p.path), m[1]!)), `${p.path} links ${m[1]}`).toBe(true);
      }
    }
  });

  it("the validation report template has every section the schema requires", () => {
    const result = lintDocument(read("skills/dev-complete/report-template.md"), "validation-report", loadDocumentSchemas());
    expect(result.errors).toEqual([]);
  });

  it("the design template has every section the schema requires", () => {
    expect(lintDocument(read("skills/design/template.md"), "design", loadDocumentSchemas()).errors).toEqual([]);
  });
});
