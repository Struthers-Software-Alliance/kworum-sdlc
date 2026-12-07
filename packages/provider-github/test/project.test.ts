/** The GitHub Projects board sync (ADR-016) against a small in-process fake of the GraphQL API. */
import { describe, expect, it } from "vitest";
import { GitHubProjectBoard, type BoardEntry, type GraphQL, type ProjectBoardOptions } from "@kworum-sdlc/provider-github";

interface FakeField {
  id: string;
  name: string;
  dataType: string;
  options?: { id: string; name: string }[];
}

/** A project with its fields and items, answering the board's queries by operation name. */
function fakeProjects(opts: { fields?: FakeField[]; items?: { number: number; repo?: string; values?: Record<string, string> }[]; missing?: boolean; error?: string } = {}) {
  const fields: FakeField[] = opts.fields ?? [{ id: "F-status", name: "Status", dataType: "SINGLE_SELECT", options: [{ id: "O-todo", name: "Todo" }] }];
  let nextId = 0;
  const items = (opts.items ?? []).map((i) => ({ id: `I-${i.number}`, number: i.number, repo: i.repo ?? "acme/web", values: { ...(i.values ?? {}) } }));
  const calls: string[] = [];
  const valueOf = (item: (typeof items)[number], name: string) => {
    const field = fields.find((f) => f.name === name);
    const optionId = field && item.values[field.id];
    return optionId ? { optionId } : null;
  };

  const graphql = (async (query: string, v: Record<string, any> = {}) => {
    const op = /(?:query|mutation) (\w+)/.exec(query)![1]!;
    calls.push(op);
    if (opts.error) throw new Error(opts.error);
    switch (op) {
      case "KworumProject":
        return { repositoryOwner: { projectV2: opts.missing ? null : { id: "P-1", title: "Roadmap", url: "https://github.com/orgs/acme/projects/3", fields: { nodes: [...fields, {}] } } } };
      case "KworumCreateField": {
        const field = { id: `F-${++nextId}`, name: v.name, dataType: "SINGLE_SELECT", options: v.options.map((o: { name: string }, n: number) => ({ id: `${v.name}:${n}`, name: o.name })) };
        fields.push(field);
        return { createProjectV2Field: { projectV2Field: field } };
      }
      case "KworumBoardItems":
        return {
          node: {
            items: {
              pageInfo: { hasNextPage: false, endCursor: null },
              nodes: items.map((i) => ({ id: i.id, content: { number: i.number, repository: { nameWithOwner: i.repo } }, state: valueOf(i, v.state), priority: valueOf(i, v.priority) })),
            },
          },
        };
      case "KworumIssueItems": {
        const own = items.filter((i) => i.number === v.number && i.repo === `${v.owner}/${v.repo}`);
        return { repository: { issue: { projectItems: { nodes: own.map((i) => ({ id: i.id, project: { id: "P-1" }, state: valueOf(i, v.state), priority: valueOf(i, v.priority) })) } } } };
      }
      case "KworumIssueId":
        return { repository: { issue: { id: `ISSUE-${v.number}` } } };
      case "KworumAddItem": {
        const number = Number(String(v.content).replace("ISSUE-", ""));
        const item = { id: `I-${number}`, number, repo: "acme/web", values: {} };
        items.push(item);
        return { addProjectV2ItemById: { item: { id: item.id } } };
      }
      case "KworumSetValue": {
        items.find((i) => i.id === v.item)!.values[v.field] = v.option;
        return { updateProjectV2ItemFieldValue: { projectV2Item: { id: v.item } } };
      }
    }
    throw new Error(`unexpected ${op}`);
  }) as GraphQL;
  const optionName = (number: number, fieldName: string) => {
    const field = fields.find((f) => f.name === fieldName)!;
    const id = items.find((i) => i.number === number)?.values[field.id];
    return field.options!.find((o) => o.id === id)?.name ?? null;
  };
  return { graphql, fields, items, calls, optionName };
}

const board = (graphql: GraphQL, over: Partial<ProjectBoardOptions> = {}) =>
  new GitHubProjectBoard({
    owner: "acme",
    number: 3,
    repo: { owner: "acme", repo: "web" },
    fields: { state: "SDLC state", priority: "SDLC priority" },
    options: {},
    graphql,
    ...over,
  });

const entry = (number: number, state: BoardEntry["state"], priority: BoardEntry["priority"] = "normal", add = true): BoardEntry => ({ number, state, priority, add });

describe("the project board sync", () => {
  it("creates its fields when the project lacks them, adds open items and sets their state and priority", async () => {
    const gh = fakeProjects();
    const r = await board(gh.graphql).sync([entry(1, "development", "high"), entry(2, "ready")], { all: true });
    expect(gh.fields.map((f) => f.name)).toEqual(["Status", "SDLC state", "SDLC priority"]);
    expect(gh.fields[1]!.options!.map((o) => o.name)).toEqual(["Intake", "Ready", "Design", "Development", "Review", "Testing", "UAT", "Released", "Cancelled"]);
    expect([gh.optionName(1, "SDLC state"), gh.optionName(1, "SDLC priority"), gh.optionName(2, "SDLC state")]).toEqual(["Development", "High", "Ready"]);
    expect(r.project).toEqual({ title: "Roadmap", url: "https://github.com/orgs/acme/projects/3" });
    expect(r.changes).toEqual([
      'The "SDLC state" field was created',
      'The "SDLC priority" field was created',
      "#1 added to the project",
      "#1 SDLC state set to Development",
      "#1 SDLC priority set to High",
      "#2 added to the project",
      "#2 SDLC state set to Ready",
      "#2 SDLC priority set to Normal",
    ]);
    expect(r.warnings).toEqual([]);
  });

  it("changes only what differs, and is safe to repeat", async () => {
    const gh = fakeProjects();
    await board(gh.graphql).sync([entry(1, "development")], { all: true });
    const again = await board(gh.graphql).sync([entry(1, "review")], { all: true });
    expect(again.changes).toEqual(["#1 SDLC state set to Review"]);
    expect((await board(gh.graphql).sync([entry(1, "review")], { all: true })).changes).toEqual([]);
  });

  it("updates a closed item already on the board, but does not add one", async () => {
    const gh = fakeProjects();
    await board(gh.graphql).sync([entry(1, "uat")], { all: true });
    const r = await board(gh.graphql).sync([entry(1, "released", "normal", false), entry(2, "released", "normal", false)], { all: true });
    expect(r.changes).toEqual(["#1 SDLC state set to Released"]);
    expect(gh.items.map((i) => i.number)).toEqual([1]);
  });

  it("leaves items of other repositories alone", async () => {
    const gh = fakeProjects({ items: [{ number: 1, repo: "acme/api" }] });
    const r = await board(gh.graphql).sync([entry(1, "ready")], { all: true });
    expect(r.changes).toContain("#1 added to the project"); // web#1, not api#1
    expect(gh.items.map((i) => `${i.repo}#${i.number}`)).toEqual(["acme/api#1", "acme/web#1"]);
  });

  it("uses a team's own field and option names, and says which options are missing", async () => {
    const status: FakeField = {
      id: "F-status",
      name: "Status",
      dataType: "SINGLE_SELECT",
      options: [
        { id: "O-todo", name: "Todo" },
        { id: "O-progress", name: "In Progress" },
        { id: "O-ready", name: "ready" },
      ],
    };
    const gh = fakeProjects({ fields: [status] });
    const r = await board(gh.graphql, { fields: { state: "Status", priority: false }, options: { development: "in-progress" } }).sync(
      [entry(1, "development"), entry(2, "ready"), entry(3, "review"), entry(4, "review")],
      { all: true },
    );
    expect(gh.fields.map((f) => f.name)).toEqual(["Status"]); // nothing created, no priority
    expect([gh.optionName(1, "Status"), gh.optionName(2, "Status"), gh.optionName(3, "Status")]).toEqual(["In Progress", "ready", null]);
    expect(r.warnings).toEqual([
      'The project\'s "Status" field has no option for review: add an option named "Review" to it, or name the option to use in tracker.github.project.options.review.',
    ]);
  });

  it("looks up only the given issues when not syncing everything", async () => {
    const gh = fakeProjects();
    await board(gh.graphql).sync([entry(1, "ready")], { all: true });
    gh.calls.length = 0;
    const r = await board(gh.graphql).sync([entry(1, "development")]);
    expect(r.changes).toEqual(["#1 SDLC state set to Development"]);
    expect(gh.calls).toEqual(["KworumProject", "KworumIssueItems", "KworumSetValue"]);
  });

  it("changes nothing on a dry run, and says what it would do", async () => {
    const gh = fakeProjects();
    const r = await board(gh.graphql).sync([entry(1, "ready", "low")], { all: true, dryRun: true });
    expect(r.changes).toEqual([
      'The "SDLC state" field would be created',
      'The "SDLC priority" field would be created',
      "#1 would be added to the project",
      "#1 SDLC state would be set to Ready",
      "#1 SDLC priority would be set to Low",
    ]);
    expect(gh.calls.filter((c) => /Create|Add|Set/.test(c))).toEqual([]);
  });

  it("explains a project it cannot find or reach, and a field that is not a single select", async () => {
    await expect(board(fakeProjects({ missing: true }).graphql).sync([])).rejects.toThrow(
      "No project 3 owned by acme, or the token cannot see it. Check tracker.github.project.number (and .owner, for a project another account owns), and that KWORUM_PROJECT_TOKEN can use Projects.",
    );
    await expect(board(fakeProjects({ error: "Resource not accessible by integration." }).graphql).sync([])).rejects.toThrow(
      /^Cannot read project 3 of acme: Resource not accessible by integration\. .*KWORUM_PROJECT_TOKEN secret, since the workflow's own token cannot reach Projects; from a terminal, run "gh auth refresh -s project"\.$/,
    );
    const text = fakeProjects({ fields: [{ id: "F-t", name: "SDLC state", dataType: "TEXT" }] });
    await expect(board(text.graphql).sync([])).rejects.toThrow(
      'The project\'s "SDLC state" field is not a single select, so it cannot hold the state: name a single-select field (or a new one, which is created) in tracker.github.project.fields.state.',
    );
  });
});
