# Backend abstraction: GitHub and Azure DevOps

The SDLC must run on **GitHub** first and on **Azure DevOps** next, without the skills being
rewritten. Skills therefore never call `gh`, `az` or a REST API directly. They speak a small
SDLC vocabulary (work items, gates, owners, pull requests, deployments), and pluggable
providers translate it for each backend.

## 1. Layers

```
 Skills & subagents (prompts)          ── backend-neutral: "transition #42 to development"
        │  MCP tool calls
        ▼
 kw MCP server  ─┬─ kw CLI        ── same core, two front doors (agents / CI + hooks)
        │          │
        ▼          ▼
 @kworum-sdlc/core       domain model, gates.yml state machine, document schemas, role checks
        │  provider interfaces
        ├──────────────────────────────┬───────────────────────────────┐
        ▼                              ▼                               ▼
 TrackerProvider               RepoProvider                     EventSource
 (work items, gates,           (branches, PRs, checks,          (normalises webhooks /
  owners, comments, links)      deployments)                      history into SdlcEvents)
        │                              │                               │
  github | azure-devops          github | azure-repos            github | azure-devops
```

- **The tracker and the repo are chosen separately.** A common enterprise setup is Azure Boards for work items with code in GitHub, linked through `AB#123`. Config picks one `tracker` and one `repo` provider independently.
- **Gate enforcement lives in `@kworum-sdlc/core`, not in prompts.** `transition()` checks `gates.yml` and the caller's role before it calls the provider, and refuses illegal moves with a reason. Skills still check preconditions so they can give a friendly message, but the core is the real guard. The same check runs on the server in CI (GitHub Actions or Azure Pipelines) through the CLI.
- **Skills use our MCP server, not the vendor MCP servers.** The GitHub and Azure DevOps MCP servers expose each backend's own concepts, which would leak those concepts into every skill. Providers use the vendor SDKs (Octokit, `azure-devops-node-api`) directly.

## 2. Domain model (sketch)

```ts
type Backend = "github" | "azure-devops";
type WorkItemRef = { backend: Backend; id: string; display: string }; // "#42" | "AB#42"

type WorkItemType = "feature" | "bug" | "defect" | "task" | "initiative";
type State =
  | "intake" | "ready" | "design" | "development"
  | "review" | "testing" | "uat" | "released" | "cancelled";
// The gate shown to people is derived from the state:
// intake→Intake, ready→Requirements, design→Design, development|review→Development,
// testing→Testing, uat→UAT, released→Released
type Flag = "needs-clarification" | "blocked";
type Role = "product-owner" | "architect" | "engineer" | "tester" | "devops" | "designer";

interface WorkItem {
  ref: WorkItemRef;
  type: WorkItemType;
  title: string;
  summary: string;
  acceptanceCriteria: Criterion[];      // Given/When/Then, each with a stable id (AC-1…)
  definitionOfDone?: string[];          // tasks
  state: State;
  flags: Flag[];
  owner?: Person;                       // exactly one: the person who owns the next step
  priority: "critical" | "high" | "normal" | "low";
  links: { kind: "parent" | "blocks" | "blocked-by" | "relates"; ref: WorkItemRef }[];
  externalRefs: string[];               // references to docs, e.g. requirement REG-04, decision D148
}
```

## 3. Provider interfaces

```ts
interface TrackerProvider {
  get(ref: WorkItemRef): Promise<WorkItem>;
  query(q: { state?: State[]; flags?: Flag[]; owner?: string; type?: WorkItemType[];
             repos?: string[] }): Promise<WorkItem[]>;
  create(draft: WorkItemDraft): Promise<WorkItemRef>;
  update(ref: WorkItemRef, patch: Partial<WorkItemDraft>): Promise<void>;
  setState(ref: WorkItemRef, to: State): Promise<void>;   // called only by core after gate checks
  setFlags(ref: WorkItemRef, add: Flag[], remove: Flag[]): Promise<void>;
  assign(ref: WorkItemRef, person: Person | null): Promise<void>;
  comment(ref: WorkItemRef, markdown: string): Promise<void>;
  link(from: WorkItemRef, kind: LinkKind, to: WorkItemRef): Promise<void>;
  history(ref: WorkItemRef): Promise<SdlcEvent[]>;
  membersOf(role: Role): Promise<Person[]>;                 // resolves role → team/group
}

interface RepoProvider {
  createBranch(name: string, from?: string): Promise<void>;
  linkBranch(item: WorkItemRef, branch: string): Promise<void>;
  openPullRequest(pr: { branch: string; title: string; body: string;
                        closes: WorkItemRef[]; reviewers?: Person[] }): Promise<PrRef>;
  pullRequest(pr: PrRef): Promise<PullRequestInfo>;       // status, checks, reviews, linked items
  deployments(q: { environment: string; since?: Date }): Promise<Deployment[]>;
}

interface EventSource {
  normalise(raw: unknown): SdlcEvent | null;   // webhook payload → domain event
  backfill(since: Date): AsyncIterable<SdlcEvent>;
}
```

Every provider must pass the same **conformance test suite** in `packages/conformance`. It runs
against recorded fixtures in CI and against a live sandbox (a GitHub test repo and an Azure
DevOps test project) on demand. This is how we keep the abstraction honest.

## 4. Mapping

| Concept | GitHub | Azure DevOps |
|---|---|---|
| Work item types | Issue types (Feature, Bug, Task) where available, else `type:*` labels. Defect = Bug + `defect` label | Work item types: User Story / PBI (feature), Bug, Bug + `Defect` tag, Task, Epic (initiative) |
| State | One exclusive `state:*` label, optionally mirrored to a Projects v2 *Status* field for a board view | **Mode A:** custom States in an inherited process (needs org admin). **Mode B:** native states plus an exclusive `sdlc-state:*` tag (no admin needed) |
| Flags | `needs-clarification`, `blocked` labels | Tags |
| Owner | Single assignee (core enforces one) | *Assigned To* (already single-valued) |
| Acceptance criteria | `## Acceptance criteria` section in the body, parsed by id | *Acceptance Criteria* field (HTML ↔ markdown) |
| Links | Sub-issues for parent links; `blocked by #N` in the body or the dependencies API | Native link types: Parent, Predecessor/Successor, Related |
| Comments | Issue comments | Discussion |
| Roles | GitHub teams (`@org/product-owners`) | Azure DevOps security groups / teams |
| Branch link | `Closes #N` in the PR, plus the development link | Development link on the work item, or `AB#N` when code is in GitHub |
| PR | GitHub PR | Azure Repos PR (`Fixes AB#N` / work item links) |
| A PR in another code repository of the product (ADR-014) | `Closes owner/repo#N`, the item by its full reference; shown as `owner/repo#5` | `AB#N`, as work items belong to the project, not a repository |
| Server-side gate check | GitHub Action on `issues`, `pull_request` events running `kw check` | Azure Pipelines PR validation plus a service hook → Azure Function running `kw check` |
| Released | Deployments API `success` on the production environment | Pipeline environment deployment `succeeded` on production |
| Events | Webhooks / timeline API | Service hooks / work item updates API |

## 5. Configuration

Each target repo holds `.kworum/config.yml`:

```yaml
tracker:
  backend: github                 # github | azure-devops
  github: { owner: my-org, repo: my-repo }
  # azure-devops: { org: https://dev.azure.com/my-org, project: MyProject, stateMode: tags }
repo:
  backend: github
  branchPattern: "feature/issue-{id}-{slug}"   # SDLC default; ADO uses the same with its id
roles:                             # a team/group reference, or an explicit list of logins
  product-owner: "@my-org/product-owners"
  architect:     "@my-org/architects"
  engineer:      "@my-org/engineers"
  tester:        "@my-org/testers"
  devops:        ["some-login"]
policy:
  selfApproval:                    # per transition: block | warn (default from gates.yml)
    accept: warn
    test-pass: warn
environments:
  test: staging                    # deployment here moves merged items into `testing`
  production: production
standards:                         # domain-owned knowledge bases, fetched at runtime
  architecture: github:my-org/standards-architecture
  devops:       github:my-org/standards-devops
```

A product built in several code repositories keeps this file whole in one of them, its home,
which lists the others under `repositories`. Each other repository `extends` the home, with only
its own `repo`, `stack`, `context` and `exports` ([ADR-014](decisions/ADR-014-several-repositories.md)).
The runtime gives the core one `RepositorySet`, itself a `RepoProvider`, over the repository it
runs in and the product's others, so the core never names a backend's repository.

## 6. Things that do not abstract cleanly (decided up front)

- **ID formats** differ (`#42` vs `AB#42`). Always carry a `WorkItemRef`, and format it only for display.
- **Rich text.** GitHub is markdown and Azure DevOps fields are HTML. Providers convert, and core works only in markdown.
- **Cross-repo queries.** GitHub needs search across repos; Azure DevOps queries a project with WIQL. `query({repos})` hides this, and the PO review queue relies on it.
- **Admin rights.** Azure DevOps custom states need process admin rights. Tag mode is the fallback, and the conformance suite covers both modes.
- **Rate limits and auth.** GitHub uses `gh auth token` or a GitHub App. Azure DevOps uses a PAT or Entra ID. Providers read credentials from the environment and never from config.
