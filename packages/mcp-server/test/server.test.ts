/** The MCP server over an in-memory transport, as a skill would use it. */
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { parseRepoConfig } from "@kworum-sdlc/core";
import { MemoryProvider } from "@kworum-sdlc/provider-memory";
import { createRuntime } from "@kworum-sdlc/runtime";
import { createSdlcMcpServer } from "@kworum-sdlc/mcp-server";

/** A session as `login`; pass `shared` for a second person on the same backend. */
async function connect(login = "alice", shared?: MemoryProvider) {
  const mem = shared ?? new MemoryProvider({ currentUser: { login } });
  if (shared) shared.setCurrentUser({ login });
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

describe("kw MCP server", () => {
  it("lists only SDLC-vocabulary tools", async () => {
    const { client } = await connect();
    const names = (await client.listTools()).tools.map((t) => t.name).sort();
    expect(names).toEqual([
      "kw_assign",
      "kw_branch_name",
      "kw_check_transition",
      "kw_comment",
      "kw_comments",
      "kw_commit",
      "kw_create_backlog",
      "kw_create_work_item",
      "kw_dashboard",
      "kw_forecast",
      "kw_gate_rules",
      "kw_get_work_item",
      "kw_history",
      "kw_link",
      "kw_lint_document",
      "kw_next",
      "kw_open_pull_request",
      "kw_plan_status",
      "kw_pull_request",
      "kw_query_work_items",
      "kw_queue",
      "kw_record_test_run",
      "kw_release",
      "kw_release_notes",
      "kw_review_criteria",
      "kw_review_pull_request",
      "kw_review_queue",
      "kw_standards",
      "kw_test_runs",
      "kw_transition",
      "kw_transition_queue",
      "kw_update_work_item",
      "kw_whoami",
    ]);
  });

  it("says what to do next, and records test runs only in testing", async () => {
    const { call } = await connect();
    await call("kw_create_work_item", {
      type: "feature",
      title: "CSV export",
      summary: "Export results.",
      acceptanceCriteria: ["Given results, when I export, then I get a CSV."],
    });
    await call("kw_transition", { ref: "#1", transition: "mark-ready" });
    const next = await call("kw_next", {});
    expect(next.data.queues.find((q: { transition: string }) => q.transition === "accept")).toMatchObject({
      label: "Ready to accept",
      items: [expect.objectContaining({ ref: "#1", allowed: true })],
    });

    const run = await call("kw_record_test_run", { ref: "#1", environment: "local", steps: [{ step: 1, result: "pass", observed: "Downloaded." }] });
    expect(run.isError).toBe(true);
    expect(run.data.reasons[0]).toMatch(/in ready: test runs are recorded while an item is in testing or uat/);
    expect((await call("kw_test_runs", { ref: "#1" })).data).toEqual({ runs: [], scriptSteps: null });
  });

  it("creates, readies and inspects a work item", async () => {
    const { call } = await connect();
    const created = await call("kw_create_work_item", {
      type: "feature",
      title: "CSV export",
      summary: "Export results.",
      acceptanceCriteria: ["Given results, when I export, then I get a CSV."],
    });
    expect(created.isError).toBe(false);
    expect(created.data.created).toMatchObject({ ref: "#1", state: "intake", gate: "Intake" });
    expect(created.data.created.acceptanceCriteria).toEqual([{ id: "AC-1", text: "Given results, when I export, then I get a CSV." }]);

    const moved = await call("kw_transition", { ref: "#1", transition: "mark-ready" });
    expect(moved.data).toMatchObject({ from: "intake", to: "ready", owner: null });

    const got = await call("kw_get_work_item", { ref: "1" });
    expect(got.data.gate).toBe("Requirements");
    expect(got.data.transitions.find((t: { name: string }) => t.name === "accept")).toMatchObject({ allowed: true });

    expect((await call("kw_branch_name", { ref: "#1" })).data).toBe("feature/issue-1-csv-export");
    expect((await call("kw_query_work_items", { states: ["ready"] })).data).toHaveLength(1);
    const queue = await call("kw_queue", { transition: "accept", states: ["ready"] });
    expect(queue.data).toEqual([expect.objectContaining({ ref: "#1", state: "ready", allowed: true, reasons: [], criteriaFindings: [] })]);
  });

  it("returns refusals as errors with reasons a person can act on", async () => {
    const { call } = await connect("carol");
    const r = await call("kw_create_work_item", { type: "feature", title: "Nope", summary: "x" });
    expect(r.isError).toBe(true);
    expect(r.data).toEqual({
      error: "Cannot create feature",
      reasons: ["Creating a feature needs role product-owner; carol has tester."],
    });
  });

  it("dry-runs transitions", async () => {
    const { call } = await connect();
    await call("kw_create_work_item", { type: "feature", title: "Item", summary: "x" });
    const r = await call("kw_check_transition", { ref: "#1", transition: "mark-ready" });
    expect(r.data).toMatchObject({ allowed: false, reasons: ["Acceptance criteria are required (Given/When/Then)."] });
  });

  it("lints documents", async () => {
    const { call } = await connect();
    const r = await call("kw_lint_document", { type: "foundation-plan", markdown: "## Summary\n\nx\n" });
    expect(r.data.ok).toBe(false);
    expect(r.data.errors).toEqual(['Missing section "## Out of Scope".']);
  });
it("reviews acceptance criteria mechanically", async () => {
    const { call } = await connect();
    const r = await call("kw_review_criteria", { criteria: ["Given a form, when saved, then it is listed.", "It should be fast."] });
    expect(r.data.ok).toBe(false);
    expect(r.data.findings.map((f: { criterion: string }) => f.criterion)).toEqual(["AC-2", "AC-2"]);
  });

  it("opens a pull request with reviewers resolved from roles, never the author", async () => {
    const { call, mem } = await connect();
    await mem.createBranch("docs/summary");
    const r = await call("kw_open_pull_request", { branch: "docs/summary", title: "Initiative Summary", body: "Review please.", reviewerRoles: ["engineer"] });
    expect(r.isError).toBe(false);
    expect(r.data.reviewers).toEqual(["bob"]);
    expect(mem.reviewersOf({ backend: "memory", id: "1", display: "!1" })).toEqual(["bob"]);
  });

  it("finds pull requests to review, shows their checks, and records a review", async () => {
    const { call, mem } = await connect();
    const created = await call("kw_create_work_item", { type: "task", title: "Upgrade the database driver", summary: "Security fix.", definitionOfDone: ["Tests pass"] });
    expect(created.isError).toBe(false);
    await mem.createBranch("feature/issue-1-driver");
    await call("kw_open_pull_request", { branch: "feature/issue-1-driver", title: "Upgrade the driver", body: "Upgrade.", closes: ["#1"] });
    expect((await call("kw_transition", { ref: "#1", transition: "submit-for-review" })).isError).toBe(false);

    // the author has nothing to review; bob does
    expect((await call("kw_review_queue")).data).toEqual([]);
    const bob = (await connect("bob", mem)).call;
    const queue = await bob("kw_review_queue");
    expect(queue.data).toEqual([{ item: expect.objectContaining({ ref: "#1", state: "review" }), pullRequest: expect.objectContaining({ pullRequest: "!1", author: "alice", branch: "feature/issue-1-driver", base: "main" }) }]);

    const pr = await bob("kw_pull_request", { number: "1" });
    expect(pr.data.validation.passed).toBe(false);

    const approve = await bob("kw_review_pull_request", { number: "1", verdict: "approve", body: "Looks right." });
    expect(approve.isError).toBe(true);
    expect(JSON.stringify(approve.data)).toMatch(/does not pass pr-validate yet/);
    const changes = await bob("kw_review_pull_request", { number: "1", verdict: "request-changes", body: "Add the validation report." });
    expect(changes.data).toMatchObject({ verdict: "request-changes", workItems: ["#1"] });
    expect(mem.reviewsOf({ backend: "memory", id: "1", display: "!1" })).toEqual([expect.objectContaining({ author: "bob", verdict: "request-changes" })]);
  });

  it("creates a backlog from a plan file, dry run first", async () => {
    const { call, mem } = await connect();
    const init = await call("kw_create_work_item", { type: "initiative", title: "Reminders", summary: "S", references: ["docs/sdlc/r/"] });
    mem.setFile("docs/sdlc/r/initiative-summary.md", ["Overview", "Glossary", "User Roles and Workflows", "Capabilities", "Integrations", "Business Constraints", "Scope and Boundaries", "Blockers", "Next Steps"].map((x) => "## " + x + "\n\nNone identified.\n").join("\n"));
    expect((await call("kw_transition", { ref: init.data.created.ref, transition: "summary-complete" })).isError).toBe(false);

    const dir = mkdtempSync(join(tmpdir(), "kworum-mcp-"));
    const file = join(dir, "backlog.md");
    writeFileSync(file, "Initiative: " + init.data.created.ref + "\n\n## F1: Send a reminder\nType: feature\n\nOne reminder.\n\n### Acceptance criteria\n- Given progress, when 24h remain, then one reminder is sent.\n");
    const dry = await call("kw_create_backlog", { path: file, dryRun: true });
    expect(dry.data.items).toEqual([expect.objectContaining({ id: "F1", action: "create" })]);
    const real = await call("kw_create_backlog", { path: file });
    expect(real.data.items).toEqual([expect.objectContaining({ id: "F1", action: "created", ref: "#2" })]);
    expect(readFileSync(file, "utf8")).toContain("Work item: #2");
  });
});
