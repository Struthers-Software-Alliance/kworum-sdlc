/** The MCP server over an in-memory transport, as a skill would use it. */
import { describe, expect, it } from "vitest";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { parseRepoConfig } from "@kworum-sdlc/core";
import { MemoryProvider } from "@kworum-sdlc/provider-memory";
import { createRuntime } from "@kworum-sdlc/runtime";
import { createSdlcMcpServer } from "@kworum-sdlc/mcp-server";

async function connect(login = "alice") {
  const mem = new MemoryProvider({ currentUser: { login } });
  const config = parseRepoConfig({
    tracker: { backend: "memory" },
    repo: { backend: "memory" },
    roles: { "product-owner": ["alice"], engineer: ["alice", "bob"], tester: ["carol"] },
  });
  const rt = createRuntime({ config, tracker: mem, repo: mem, cwd: process.cwd() });
  const server = createSdlcMcpServer(() => rt);
  const [a, b] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: "test", version: "0" });
  await Promise.all([server.connect(a), client.connect(b)]);
  const call = async (name: string, args: Record<string, unknown> = {}) => {
    const r = (await client.callTool({ name, arguments: args })) as { content: { text: string }[]; isError?: boolean };
    const text = r.content[0]!.text;
    let parsed: unknown = text;
    try {
      parsed = JSON.parse(text);
    } catch {
      /* plain text */
    }
    return { isError: !!r.isError, data: parsed as any };
  };
  return { client, call, mem };
}

describe("kworum MCP server", () => {
  it("lists only SDLC-vocabulary tools", async () => {
    const { client } = await connect();
    const names = (await client.listTools()).tools.map((t) => t.name).sort();
    expect(names).toEqual([
      "kworum_assign",
      "kworum_branch_name",
      "kworum_check_transition",
      "kworum_comment",
      "kworum_create_work_item",
      "kworum_gate_rules",
      "kworum_get_work_item",
      "kworum_history",
      "kworum_link",
      "kworum_lint_document",
      "kworum_query_work_items",
      "kworum_transition",
      "kworum_update_work_item",
      "kworum_whoami",
    ]);
  });

  it("creates, readies and inspects a work item", async () => {
    const { call } = await connect();
    const created = await call("kworum_create_work_item", {
      type: "feature",
      title: "CSV export",
      summary: "Export results.",
      acceptanceCriteria: ["Given results, when I export, then I get a CSV."],
    });
    expect(created.isError).toBe(false);
    expect(created.data.created).toMatchObject({ ref: "#1", state: "intake", gate: "Intake" });
    expect(created.data.created.acceptanceCriteria).toEqual([{ id: "AC-1", text: "Given results, when I export, then I get a CSV." }]);

    const moved = await call("kworum_transition", { ref: "#1", transition: "mark-ready" });
    expect(moved.data).toMatchObject({ from: "intake", to: "ready", owner: null });

    const got = await call("kworum_get_work_item", { ref: "1" });
    expect(got.data.gate).toBe("Requirements");
    expect(got.data.transitions.find((t: { name: string }) => t.name === "accept")).toMatchObject({ allowed: true });

    expect((await call("kworum_branch_name", { ref: "#1" })).data).toBe("feature/issue-1-csv-export");
    expect((await call("kworum_query_work_items", { states: ["ready"] })).data).toHaveLength(1);
  });

  it("returns refusals as errors with reasons a person can act on", async () => {
    const { call } = await connect("carol");
    const r = await call("kworum_create_work_item", { type: "feature", title: "Nope", summary: "x" });
    expect(r.isError).toBe(true);
    expect(r.data).toEqual({
      error: "Cannot create feature",
      reasons: ["Creating a feature needs role product-owner; carol has tester."],
    });
  });

  it("dry-runs transitions", async () => {
    const { call } = await connect();
    await call("kworum_create_work_item", { type: "feature", title: "Item", summary: "x" });
    const r = await call("kworum_check_transition", { ref: "#1", transition: "mark-ready" });
    expect(r.data).toMatchObject({ allowed: false, reasons: ["Acceptance criteria are required (Given/When/Then)."] });
  });

  it("lints documents", async () => {
    const { call } = await connect();
    const r = await call("kworum_lint_document", { type: "foundation-plan", markdown: "## Summary\n\nx\n" });
    expect(r.data.ok).toBe(false);
    expect(r.data.errors).toHaveLength(3);
  });
});
