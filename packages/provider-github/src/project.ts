/**
 * The GitHub Projects board sync (ADR-016): keeps a project's single-select fields in step with
 * each work item's state and priority, and adds open items to the project. The owner needs no
 * field: it is the issue's assignee, which a project shows in its own Assignees field. Reads and
 * writes only the project; the issues are read by the caller, through the tracker.
 */
import type { Priority, State } from "@kworum-sdlc/core";
import { PRIORITIES, STATES } from "@kworum-sdlc/core";

/** A GraphQL call: Octokit's `graphql`, or a fake in tests. */
export type GraphQL = <T = unknown>(query: string, variables?: Record<string, unknown>) => Promise<T>;

export interface ProjectBoardOptions {
  /** The login of the organization or user that owns the project. */
  owner: string;
  /** The project's number, from its URL. */
  number: number;
  /** The tracker's repository: only its issues are synced. */
  repo: { owner: string; repo: string };
  /** The single-select fields: the state's, and the priority's (false: priority is not synced). */
  fields: { state: string; priority: string | false };
  /** The option to set for a state or a priority, when it is not named after it. */
  options: Partial<Record<State | Priority, string>>;
  graphql: GraphQL;
}

/** A work item as the board needs it. */
export interface BoardEntry {
  /** The issue number. */
  number: number;
  state: State;
  priority: Priority;
  /** Add it to the project if it is not there yet (open items); otherwise only update it. */
  add: boolean;
}

export interface BoardSyncResult {
  project: { title: string; url: string };
  /** What changed (or, on a dry run, would change), one line each. */
  changes: string[];
  /** What it could not do and what to do about it. */
  warnings: string[];
}

interface Field {
  id: string;
  name: string;
  dataType: string;
  options?: { id: string; name: string }[];
}

interface BoardItem {
  id: string;
  state: string | null;
  priority: string | null;
}

const COLORS: Record<string, string> = {
  intake: "GRAY",
  ready: "BLUE",
  design: "PURPLE",
  development: "YELLOW",
  review: "ORANGE",
  testing: "PINK",
  uat: "PINK",
  released: "GREEN",
  cancelled: "GRAY",
  critical: "RED",
  high: "ORANGE",
  normal: "BLUE",
  low: "GRAY",
};

const OPTION_LABELS: Record<string, string> = { uat: "UAT" };
/** The option a field is created with for a value: "Development", "UAT". */
const optionLabel = (v: string) => OPTION_LABELS[v] ?? `${v[0]!.toUpperCase()}${v.slice(1)}`;
/** Option names are matched ignoring case, spaces, dashes and underscores. */
const norm = (s: string) => s.toLowerCase().replace(/[\s_-]+/g, "");

const ITEM_VALUES = `
  state: fieldValueByName(name: $state) { ... on ProjectV2ItemFieldSingleSelectValue { optionId } }
  priority: fieldValueByName(name: $priority) { ... on ProjectV2ItemFieldSingleSelectValue { optionId } }`;

export class GitHubProjectBoard {
  constructor(private readonly opts: ProjectBoardOptions) {}

  /**
   * Bring the project in line with the entries. With `all`, the entries are every work item: the
   * whole project is read once. Otherwise only the entries' issues are looked up.
   */
  async sync(entries: readonly BoardEntry[], o: { all?: boolean; dryRun?: boolean } = {}): Promise<BoardSyncResult> {
    const { graphql } = this.opts;
    const project = await this.load();
    const changes: string[] = [];
    const warnings: string[] = [];
    const would = o.dryRun ? "would be " : "";

    // The fields, created with an option for every value when the project lacks them.
    const stateField = await this.field(project, this.opts.fields.state, STATES, changes, o.dryRun);
    const priorityField = this.opts.fields.priority === false ? null : await this.field(project, this.opts.fields.priority, PRIORITIES, changes, o.dryRun);

    const missing = new Set<string>();
    const option = (field: Field | null, value: string): string | null => {
      if (!field?.options) return null;
      const want = this.opts.options[value as State] ?? value;
      const found = field.options.find((x) => norm(x.name) === norm(want));
      if (!found && !missing.has(`${field.name}:${value}`)) {
        missing.add(`${field.name}:${value}`);
        warnings.push(
          `The project's "${field.name}" field has no option for ${value}: add an option named "${optionLabel(want)}" to it, or name the option to use in tracker.github.project.options.${value}.`,
        );
      }
      return found?.id ?? null;
    };

    const onBoard = o.all ? await this.boardItems(project.id) : await this.issueItems(project.id, entries.map((e) => e.number));
    for (const e of entries) {
      let item = onBoard.get(e.number);
      if (!item) {
        if (!e.add) continue;
        changes.push(`#${e.number} ${would}added to the project`);
        if (o.dryRun) item = { id: "", state: null, priority: null };
        else item = { id: await this.add(project.id, e.number), state: null, priority: null };
      }
      const sets: [Field | null, string, string | null][] = [
        [stateField, e.state, item.state],
        [priorityField, e.priority, item.priority],
      ];
      for (const [field, value, current] of sets) {
        const id = option(field, value);
        if (!field || !id || id === current) continue;
        changes.push(`#${e.number} ${field.name} ${would}set to ${field.options!.find((x) => x.id === id)!.name}`);
        if (!o.dryRun) {
          await graphql(
            `mutation KworumSetValue($project: ID!, $item: ID!, $field: ID!, $option: String!) {
              updateProjectV2ItemFieldValue(input: { projectId: $project, itemId: $item, fieldId: $field, value: { singleSelectOptionId: $option } }) { projectV2Item { id } }
            }`,
            { project: project.id, item: item.id, field: field.id, option: id },
          );
        }
      }
    }
    return { project: { title: project.title, url: project.url }, changes, warnings };
  }

  private async load(): Promise<{ id: string; title: string; url: string; fields: Field[] }> {
    const { owner, number } = this.opts;
    let data: { repositoryOwner: { projectV2?: { id: string; title: string; url: string; fields: { nodes: (Field | null)[] } } | null } | null };
    try {
      data = await this.opts.graphql(
        `query KworumProject($owner: String!, $number: Int!) {
          repositoryOwner(login: $owner) {
            ... on ProjectV2Owner {
              projectV2(number: $number) {
                id title url
                fields(first: 100) { nodes {
                  ... on ProjectV2FieldCommon { id name dataType }
                  ... on ProjectV2SingleSelectField { options { id name } }
                } }
              }
            }
          }
        }`,
        { owner, number },
      );
    } catch (e) {
      // GitHub repeats a missing scope for every field: the first error says it.
      const first = (e as { errors?: { message?: string }[] }).errors?.[0]?.message ?? (e as Error).message;
      throw new Error(
        `Cannot read project ${number} of ${owner}: ${first.replace(/\s*Please modify your token's scopes at: \S+$/, "")} Check tracker.github.project in .kworum/config.yml, and that the token can use Projects: in a workflow, store a fine-grained token with Projects read and write access (or a classic token with the project scope) in the KWORUM_PROJECT_TOKEN secret, since the workflow's own token cannot reach Projects; from a terminal, run "gh auth refresh -s project".`,
      );
    }
    const p = data.repositoryOwner?.projectV2;
    if (!p) {
      throw new Error(
        `No project ${number} owned by ${owner}, or the token cannot see it. Check tracker.github.project.number (and .owner, for a project another account owns), and that KWORUM_PROJECT_TOKEN can use Projects.`,
      );
    }
    return { id: p.id, title: p.title, url: p.url, fields: p.fields.nodes.filter((f): f is Field => !!f?.id) };
  }

  private async field(
    project: { id: string; fields: Field[] },
    name: string,
    values: readonly string[],
    changes: string[],
    dryRun?: boolean,
  ): Promise<Field | null> {
    const existing = project.fields.find((f) => norm(f.name) === norm(name));
    if (existing) {
      if (existing.dataType !== "SINGLE_SELECT") {
        throw new Error(
          `The project's "${existing.name}" field is not a single select, so it cannot hold the ${values === STATES ? "state" : "priority"}: name a single-select field (or a new one, which is created) in tracker.github.project.fields.${values === STATES ? "state" : "priority"}.`,
        );
      }
      return existing;
    }
    const options = values.map((v) => ({ name: optionLabel(this.opts.options[v as State] ?? v), color: COLORS[v] ?? "GRAY", description: "" }));
    if (dryRun) {
      changes.push(`The "${name}" field would be created`);
      return { id: "", name, dataType: "SINGLE_SELECT", options: options.map((x) => ({ id: `new:${x.name}`, name: x.name })) };
    }
    const data = await this.opts.graphql<{ createProjectV2Field: { projectV2Field: Field } }>(
      `mutation KworumCreateField($project: ID!, $name: String!, $options: [ProjectV2SingleSelectFieldOptionInput!]!) {
        createProjectV2Field(input: { projectId: $project, dataType: SINGLE_SELECT, name: $name, singleSelectOptions: $options }) {
          projectV2Field { ... on ProjectV2SingleSelectField { id name dataType options { id name } } }
        }
      }`,
      { project: project.id, name, options },
    );
    changes.push(`The "${name}" field was created`);
    return data.createProjectV2Field.projectV2Field;
  }

  private valueVars() {
    const p = this.opts.fields.priority;
    return { state: this.opts.fields.state, priority: p === false ? this.opts.fields.state : p };
  }

  private toItem(n: { id: string; state: { optionId?: string } | null; priority: { optionId?: string } | null }): BoardItem {
    return { id: n.id, state: n.state?.optionId ?? null, priority: this.opts.fields.priority === false ? null : (n.priority?.optionId ?? null) };
  }

  /** Every item of the project that is an issue of the tracker's repository, by issue number. */
  private async boardItems(project: string): Promise<Map<number, BoardItem>> {
    const repo = `${this.opts.repo.owner}/${this.opts.repo.repo}`.toLowerCase();
    const out = new Map<number, BoardItem>();
    let cursor: string | null = null;
    do {
      type Node = { id: string; content: { number?: number; repository?: { nameWithOwner: string } } | null; state: { optionId?: string } | null; priority: { optionId?: string } | null };
      const data: { node: { items: { pageInfo: { hasNextPage: boolean; endCursor: string | null }; nodes: Node[] } } } = await this.opts.graphql(
        `query KworumBoardItems($project: ID!, $cursor: String, $state: String!, $priority: String!) {
          node(id: $project) { ... on ProjectV2 { items(first: 100, after: $cursor) {
            pageInfo { hasNextPage endCursor }
            nodes { id content { ... on Issue { number repository { nameWithOwner } } } ${ITEM_VALUES} }
          } } }
        }`,
        { project, cursor, ...this.valueVars() },
      );
      for (const n of data.node.items.nodes) {
        if (n.content?.number !== undefined && n.content.repository?.nameWithOwner.toLowerCase() === repo) out.set(n.content.number, this.toItem(n));
      }
      cursor = data.node.items.pageInfo.hasNextPage ? data.node.items.pageInfo.endCursor : null;
    } while (cursor);
    return out;
  }

  /** The project items of the given issues, by issue number. */
  private async issueItems(project: string, numbers: readonly number[]): Promise<Map<number, BoardItem>> {
    const out = new Map<number, BoardItem>();
    for (const number of numbers) {
      type Node = { id: string; project: { id: string }; state: { optionId?: string } | null; priority: { optionId?: string } | null };
      const data = await this.opts.graphql<{ repository: { issue: { projectItems: { nodes: Node[] } } | null } }>(
        `query KworumIssueItems($owner: String!, $repo: String!, $number: Int!, $state: String!, $priority: String!) {
          repository(owner: $owner, name: $repo) { issue(number: $number) {
            projectItems(first: 50) { nodes { id project { id } ${ITEM_VALUES} } }
          } }
        }`,
        { owner: this.opts.repo.owner, repo: this.opts.repo.repo, number, ...this.valueVars() },
      );
      const item = data.repository.issue?.projectItems.nodes.find((n) => n.project.id === project);
      if (item) out.set(number, this.toItem(item));
    }
    return out;
  }

  private async add(project: string, number: number): Promise<string> {
    const { repository } = await this.opts.graphql<{ repository: { issue: { id: string } | null } }>(
      `query KworumIssueId($owner: String!, $repo: String!, $number: Int!) {
        repository(owner: $owner, name: $repo) { issue(number: $number) { id } }
      }`,
      { owner: this.opts.repo.owner, repo: this.opts.repo.repo, number },
    );
    if (!repository.issue) throw new Error(`#${number} is not an issue of ${this.opts.repo.owner}/${this.opts.repo.repo}.`);
    const data = await this.opts.graphql<{ addProjectV2ItemById: { item: { id: string } } }>(
      `mutation KworumAddItem($project: ID!, $content: ID!) {
        addProjectV2ItemById(input: { projectId: $project, contentId: $content }) { item { id } }
      }`,
      { project, content: repository.issue.id },
    );
    return data.addProjectV2ItemById.item.id;
  }
}
