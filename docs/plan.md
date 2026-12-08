# Build Plan: An Agentic SDLC

The goal is to build an agentic SDLC **as a product that any team can adopt to run its
software lifecycle**, modeled on the system reviewed in [overview.md](overview.md).

- It is delivered as a **Claude Code plugin** (skills, subagents and hooks) on top of a **backend-neutral core**.
- **GitHub** is built and proven first; **Azure DevOps** comes last, once everything works on GitHub.
- It supports anything from a solo developer to a team with separate roles, including a manual test team.

The first customer and pilot is [formful-collaboration](pilot-formful.md), starting with its
**Phase 10**. The pilot proves the product; it does not shape it (see §2).

Related documents: [backend-abstraction.md](backend-abstraction.md) ·
[pilot-formful.md](pilot-formful.md)

## 1. Decisions

| # | Decision | Choice |
|---|---|---|
| D1 | Agent runtime | Claude Code plugin (skills + subagents + hooks). The Agent SDK is used later for headless and CI agents |
| D2 | System of record | **Pluggable** through provider interfaces. **GitHub only until every feature works**; the Azure DevOps provider is the final phase. The tracker and repo backends are chosen separately |
| D3 | How skills reach the backend | Through our own **`kw` MCP server**, never through `gh`/`az` or the vendor MCP servers. See [backend-abstraction.md](backend-abstraction.md) |
| D4 | Where gates are enforced | In **`@kworum-sdlc/core`**, shared by the MCP server (agents) and the `kw` CLI (CI, hooks). Prompts check too, but only to give a friendly message |
| D5 | Team model | Separate roles: **product-owner, architect, engineer, tester**, plus devops and designer for later use. Roles map to GitHub teams. One person may hold several roles |
| D6 | Separation of duties | A configurable `selfApproval` policy per transition: `block` or `warn`. Warnings are recorded in the audit trail. Defaults: PR approval = block (author ≠ reviewer); architecture approval, accept, test pass and UAT = warn |
| D7 | Manual testing | A **`testing` state** owned by the test team sits between merge and UAT. Engineers' test plans include a **manual test script**, which testers execute through the `test-queue` skill |
| D8 | Work tracking | **Issues are the unit of work.** Initiatives (e.g. a formful phase) are parent issues of type *initiative*, with their work items as sub-issues. Target repos conform to the SDLC; the SDLC does not bend to them |
| D9 | Stage documents | Committed to the target repo under `docs/sdlc/<initiative-slug>/`: the Initiative Summary, the architecture proposal and the backlog plan. Approval is a PR review by the required role, and the initiative issue links to them |
| D10 | Implementation language | TypeScript on Node 22+, with npm workspaces |
| D11 | Target stacks | **Primary:** Node / Next.js / Postgres on **AWS**. **Secondary:** .NET (ASP.NET Core) on **Azure**. Terraform for IaC on both |
| D12 | Status reporting | Derived from issue events. Exporters write a dashboard, and pluggable exporters write repo-specific formats (the pilot's `status.json` is one of them) |
| D13 | Product, not a tool | Nothing team-specific in code or defaults: people, teams, repos and stacks come from each repo's configuration. Pilot-specific needs are met by general extension points (config, exporters, standards), never by special cases |
| D14 | Customization points | Per repo: `.kworum/config.yml` (backend, roles, policy, environments), `.kworum/gates.yml` (replaces the default workflow; validated), `.kworum/documents.yml` (adds or overrides document schemas). Per organization: standards repos. Defaults ship with the product |
| D15 | Distribution | Claude Code plugin marketplace (skills, agents, hooks, bundled MCP server), plus the CLI and a CI action for server-side checks. Versioned config schemas (`version: 1`), with migration notes on breaking changes |
| D16 | Name | **Kworum SDLC** ("kworum", a respelling of *quorum*: the right people must agree before work moves on). Identifiers: npm scope `@kworum-sdlc/*`, CLI `kworum`, MCP server and plugin `kworum` (tools `kw_*`), per-repo folder `.kworum/`, GitHub org `kworum-sdlc` (free when chosen, 2026-12-03). The process is still called "the SDLC" in prose |

## 2. Product principles

1. **Works out of the box, bends where teams differ.** The default workflow, roles and documents follow [overview.md](overview.md). Teams change them through configuration, never by forking.
2. **Scales from one person to many.** One person may hold every role. Separation of duties is a policy a team turns up or down, not a hard-coded assumption.
3. **Backend-neutral.** Whatever a skill can do on GitHub it will be able to do on Azure DevOps, proven by the shared conformance suite.
4. **The team's data stays in the team's tracker.** No hosted service and no telemetry. The plugin acts with the user's own credentials, with least-privilege tokens in CI.
5. **Every refusal is actionable.** When a gate refuses, it says why and what to do next.
6. **Pilots are customers.** Pilot feedback becomes general features or configuration, available to everyone.

Example role set-up (the pilot's is in [pilot-formful.md §2](pilot-formful.md#2-team-and-roles)):

```yaml
roles:
  product-owner: ["@acme/product"]      # a team, resolved through the tracker
  architect:     [alice]                # or explicit logins
  engineer:      ["@acme/engineering"]
  tester:        ["@acme/qa"]
policy:
  selfApproval: { accept: block }       # tighten (block) or loosen (off) separation of duties
```

## 3. Target architecture

```
┌──────────────────────────── Claude Code (terminal / VS Code) ─────────────────────────────┐
│ kw plugin                                                                                │
│  skills/   plan-initiative · propose-architecture · request-infrastructure                 │
│            derive-/create-foundation-tasks · derive-/create-backlog                        │
│            create-work-item · create-task · review-queue (po|dev) · dev-work               │
│            dev-complete · pr-review · test-queue · uat · next                              │
│  agents/   quality-validator · test-planner · code-reviewer · functional-tester            │
│            doc-writer · dependency-analyzer                                                │
│  hooks/    gate guard on git push / PR creation · audit log                                │
└───────────────┬───────────────────────────────────────────────────────────────────────────┘
                │ MCP (stdio)                             Chrome DevTools MCP → running app
                ▼
        kw MCP server ──┐        kw CLI  (CI jobs, hooks, exporters)
                          ▼          ▼
                     @kworum-sdlc/core: domain model · gates.yml state machine · roles + policy
                                 document schemas + linter · event model
                          │
          ┌───────────────┼──────────────────────────┐
          ▼               ▼                          ▼
  provider-github   provider-memory (tests)   provider-azure-devops (final phase)
          │
   issues, sub-issues, PRs, Actions, Deployments
          │
          └──── events ──► exporters ──► dashboard · formful status.json · …
```

`provider-memory` is an in-memory fake used by the tests. Because the core and skills are
built against two implementations from the start, the abstraction stays honest until the
Azure DevOps provider arrives.

## 4. Repository layout

```
kworum-sdlc/
├── .claude-plugin/{plugin.json, marketplace.json}
├── skills/<name>/SKILL.md            # backend-neutral prompts; call kw MCP tools only
├── agents/<name>.md                  # subagents
├── hooks/hooks.json
├── packages/
│   ├── core/                         # domain model, gate engine, roles/policy, schemas, events
│   ├── provider-github/
│   ├── provider-memory/              # in-memory fake for tests
│   ├── provider-azure-devops/        # final phase
│   ├── conformance/                  # one test suite every provider must pass
│   ├── mcp-server/                   # exposes core to skills
│   ├── cli/                          # `kw check|transition|export|bootstrap`
│   ├── exporters/                    # dashboard data, formful-status, …
│   └── dashboard/                    # static site
├── config/
│   ├── gates.yml                     # states, transitions, required roles, preconditions, policy
│   └── documents.yml                 # stage document schemas (required sections)
├── templates/
│   ├── docs/                         # initiative-summary, architecture-proposal, infra-request,
│   │                                 # foundation-plan, validation-report, manual-test-script
│   ├── testing/                      # testing.md presets: node-nextjs-bun, node-nextjs-npm, dotnet
│   ├── github/                       # issue forms, workflows (gate-check, pr-validate, events)
│   └── azure-devops/                 # final phase
├── standards/
│   ├── architecture/.claude/{options,instructions,template}.md
│   └── devops/.claude/{options,instructions,template}.md   # AWS + Azure catalogs
├── evals/
└── docs/
```

## 5. Gate model

```
intake ──► ready ──► [design] ──► development ──► review ──► testing ──► uat ──► released
  ▲          │                        ▲   │                    │           │
  └──────────┴── needs-clarification ─┼───┘                    │           │
                                      └──── defect (linked) ◄──┴───────────┘
```

| Transition | Who | Preconditions (checked by core) |
|---|---|---|
| intake → ready | product-owner | Acceptance criteria present; quality validator reports no blocking issues |
| ready → design | product-owner | Designer assigned |
| ready / design → development (*accept*) | engineer | Owner = accepting engineer; dependencies not in an earlier state |
| any → intake + `needs-clarification` (*reject*) | engineer, tester | Feedback comment; reassigned to the PO who marked it ready |
| development → review | engineer (via `dev-complete`) | PR open and linked; validation report valid, **including the manual test script** |
| review → testing | system | PR merged with an approving review by someone other than the author, **and** the test environment deployment containing the merge succeeded (or merge alone, if no test environment is configured). Owner = a tester |
| testing → uat (*test pass*) | tester | Every manual test step has a result; evidence attached |
| testing → (defect) (*test fail*) | tester | Defect created, linked to its parent, assigned to the parent's engineer, state `development`. Parent flagged `blocked` until the defect reaches `testing` again |
| uat → released | system | Production deployment succeeded and links to the PR |
| uat → (defect) | product-owner | As for test fail |
| task: create → development | engineer | DoD checklist present (tasks skip PO review, and skip testing unless flagged) |

Initiatives have their own transitions ([ADR-003](decisions/ADR-003-initiative-planning-gates.md)).
Each stage document counts once it is merged on the default branch and complete:

```
intake ──summary-complete──► design ──approve-architecture──► development ──complete──► released
  ▲                            │      (features under it may now be accepted)
  └──── revise-summary ────────┘
```

`config/gates.yml` is the single source of this table, read by the core, the CLI in CI, and
the exporters.

## 6. Phased delivery

Features are general, but their order follows the first pilot's needs: **an initiative must
be planned as issues (Phase 1) before the daily loop can run on it (Phase 2).** Each phase
ends with something usable on the pilot, and is built so any onboarded repo can use it.

### Phase 0: Core and GitHub provider ✅ (built 2026-12-03)
- Monorepo; `@kworum-sdlc/core` domain model; `gates.yml` engine with roles and the `selfApproval` policy; document schema linter.
- Provider interfaces, the conformance suite, `provider-memory`, and `provider-github` (issues, sub-issues, labels, assignment, comments, links, PRs, deployments, label bootstrap).
- `kw` MCP server (14 tools) and CLI. Per-repo `.kworum/gates.yml` and `.kworum/documents.yml` overrides. Plugin skeleton with the `status` skill.
- ADR-001 (provider abstraction), ADR-002 (state representation on GitHub).
- **Setup tool** ([setup-tool.md](setup-tool.md)): `kw init` starts a new repository on the SDLC (prompts for the account, backend, input documents, stack, roles, policy and first initiative); `kw adopt` retrofits an existing one from its origin, docs, manifests, CI and commit history, on a branch with a pull request. Deterministic, with `--dry-run`, `--answers` and `--yes`.

**Exit (met):**
- The memory provider, the GitHub provider against a fake REST client, and the **GitHub provider live against a sandbox repo** all pass the conformance suite.
- The full service path works on GitHub: gates, audit comments, history-based separation-of-duties warnings, and reject → back to the PO.
- `kw init` set up the sandbox end to end (clone, files, push, labels, initiative issue); `kw adopt --dry-run` reads formful correctly.
- The MCP server, run over stdio, reads and transitions items with role checks.

The live runs found real GitHub behaviors, now handled and recorded in
[ADR-002](decisions/ADR-002-github-representation.md). **Still to do:** load the plugin in
Claude Code.

### Phase 1: Onboard formful and plan Phase 10 (≈2–3 weeks): tooling built 2026-12-03
- Onboard formful with `kw adopt` (this replaces the planned `onboard-repo` skill). Still to add: the GitHub teams mapping and the SDLC workflows (Phase 4).
- `plan-initiative`: interview, blockers, nine-section Initiative Summary, and the initiative issue. Brownfield input: the existing spec, requirements and architecture docs.
- `propose-architecture` (brownfield mode): an **addendum** to the repo's existing architecture, with new decisions only. Architect approval by PR review.
- `derive-backlog` → human review of the plan file → `create-backlog`: sub-issues under the initiative, each with Given/When/Then criteria and requirement references.
- `quality-validator` subagent and `create-work-item` (feature/bug).

**Exit:** formful Phase 10 exists as an approved Initiative Summary, an approved architecture
addendum, and a reviewed set of sub-issues in `ready`.

**Built:**
- **Skills:** `plan-initiative`, `propose-architecture` (brownfield addendum or full proposal, with live version checks), `derive-backlog`, `create-backlog` and `create-work-item`, plus the `quality-validator` subagent.
- **Gates:** initiative transitions gated by merged stage documents (`document:<type>`), `parent-started` on `accept`, and `children-done` ([ADR-003](decisions/ADR-003-initiative-planning-gates.md)).
- **Backlog plan files** (`docs/sdlc/<initiative>/backlog-plan.md`, reviewed by the architect and the tester in a pull request), with all-or-nothing validation, dependency-ordered creation and resumable runs. Available as `kw_create_backlog` and `kw backlog`.
- **New tools:** `kw_review_criteria`, `kw_open_pull_request` (reviewers by login or role) and `kw_comments`.
- **Providers:** `RepoProvider.readFile`, which reads the default branch, and `TrackerProvider.comments`. Both are verified live on GitHub.

**Remaining:** run it on formful with the team: `kw adopt` → merge → Simon runs `/plan-initiative` for Phase 10 → architecture addendum → backlog. Also, load the plugin in Claude Code for the first time.

### Phase 2: Daily loop on Phase 10 (≈3 weeks)
- `review-queue` (engineers): accept or reject.
- `dev-work`: preconditions, branch `feature/issue-{id}-{slug}`, **test plan first** (`test-planner` writes automated tests **and** a manual test script), plan approval, persistent plan file.
- `dev-complete`: `code-reviewer`, tests per criterion, `doc-writer`, then the PR with the validation report and manual test script.
- Gate-guard hook. **formful `status.json` exporter** (run in CI on issue and PR events).

**Exit:** the first Phase 10 issues go from accept to merged PR through the skills, and
`status.json` updates itself.

**Built so far (2026-12-03), [ADR-004](decisions/ADR-004-daily-loop-automation.md):**
- **Queues:** `kw_queue` / `kw queue <transition>`: the items waiting for a transition, most urgent first, each evaluated for the current user, with criteria findings. `accept` is the engineers' queue.
- **Merge sync:** `trigger: pull-request-merged` on the `merge` rules; `kw sync --pr <n>` applies it, and `kw sync` sweeps missed merges.
- **Roadmap export:** `exports.roadmap` + `kw export roadmap [--check]`: a curated JSON roadmap (the pilot's `status.json`) whose progress is derived from linked work items, keeping its hand-written layout.
- **Gate guard:** a plugin `PreToolUse` hook on Bash and PowerShell (`kw hook pre-tool-use`), verified in a headless Claude Code session.

- **Skills, [ADR-005](decisions/ADR-005-work-item-records.md):** `review-queue` (accept, accept with comments, reject), `dev-work` (branch, approved test plan before code, tests first, a resumable work plan in `docs/sdlc/work/<id>/`) and `dev-complete` (review, tests per criterion, functional validation, documentation, a linted validation report, the pull request, `submit-for-review`), with the `test-planner`, `code-reviewer` and `doc-writer` subagents. `derive-backlog` and `plan-initiative` link items to the roadmap file.

- **CI:** a composite action (`action.yml`: `kw sync`, then `kw export roadmap` proposed in a `kworum/roadmap` pull request), and the workflow `kw init` / `kw adopt` write on GitHub.

**Remaining:** run it on formful: `kw adopt` (which now adds the workflow), the `exports.roadmap` configuration, and the first Phase 10 items through the skills.

### Phase 3: Testing, UAT and the team workflow (≈2–3 weeks)
- `test-queue` (tester): items in `testing` with the criteria, manual script, environment URL and what changed. It records step results and evidence, and on failure creates a defect. The `functional-tester` subagent can drive the browser (Chrome DevTools MCP) to reproduce issues and capture screenshots.
- Testers can also file exploratory bugs through `create-work-item`.
- `uat` (PO); `review-queue --po` (`needs-clarification` first); `create-task`; `dependency-analyzer`; `CLAUDE.md` learning proposals.
- `next`: a role-aware "what should I do now" view for engineers, PO, architect and testers.
- ~~Test environment deployment event → `testing`.~~ Moved to Phase 4 (open question 4): the pilot has no test environment yet.

**Exit:** a Phase 10 item completes the full chain: accept → build → review → **Benjamin
tests** → Simon UATs.

**Built so far (2026-12-03), [ADR-006](decisions/ADR-006-testing-and-uat.md):**
- **Test runs:** `kw_record_test_run` records a tester's results for each step of the item's Manual Test Script (what was observed, evidence links) as a comment on the item; `kw_test_runs` / `kw test-runs <ref>` read them back. `test-pass` now requires `test-run-passed`: since the item last entered testing, a run passed every step of the script in its merged validation report.
- **Defects block their parent:** the `defect` creation rule's `blocksParent: { flag: blocked, until: testing }`. Filing a defect flags the item it was found in, which then cannot pass testing or UAT; the flag clears once its last open defect reaches testing (or is cancelled).
- **Queues and `next`:** transitions marked `queue: <label>` in `gates.yml` are the work queues. `kw_next` / `kw next` shows each person the queues their roles act on (items they own or nobody owns), then their own unfinished items with what they can do on each. A queue lists items sent back (carrying the flag its transition clears, e.g. `needs-clarification` for `mark-ready`) first, and leaves out items with nothing left to do.

- **Skills:** `test-queue` (tester) with the `functional-tester` subagent, which runs script steps in the session's browser tools and saves evidence; `uat` (product owner); `review-queue --po` (rejected items first, answered point by point, then `mark-ready`); `create-task`; `next`; the `dependency-analyzer` subagent, used by `derive-backlog` and `review-queue`; and `CLAUDE.md` learning proposals in `dev-complete`.

**Remaining:** the exit run on formful with the team. The tester tests merged work locally, from the default branch (open question 4), so a merge moves an item to `testing` directly; `test-queue` already asks for the environment and records it with each run.

### Phase 4: Server-side enforcement and visibility (≈2 weeks)
- `gate-check` Action that reverts or flags illegal transitions; `pr-validate` (linked accepted item, valid report, non-author approval).
- Deployment events, once a team has the environments: a successful deployment to the test environment tells the tester where, and which version, to test (moved from Phase 3); a production deployment → `released`.
- Dashboard: items by state and owner, time-in-stage, blocked items, cycle time, test pass rate, defect escape rate, **commitment reliability**.

**Built so far (2026-12-03), [ADR-007](decisions/ADR-007-gate-check.md):**
- **Gate check:** `kw gate-check` compares each item's state with its audit trail (the core's transition comments, replayed through `gates.yml`) and reports or restores a state changed without the SDLC tools, as `policy.gateCheck` says (`report` by default; `revert` in the strict preset). The action runs it on label changes and in the daily sweep. A transition also repairs an item recorded in no state or several.
- **pr-validate** ([ADR-008](decisions/ADR-008-pr-validate.md)): `kw pr-validate <n>` and a `pr-validate` job in the generated workflow. A pull request closes accepted work (in `development` or `review`) and carries each item's complete validation report, or names an initiative for a stage document, and is approved by someone other than its author. Exempt branches (`kworum/*`, bots, `policy.prValidate.exempt`) are not checked. Teams enforce it as a required check.
- **Dashboard** (on demand, decided 2026-12-03): `kw dashboard [--days n]`, `kw_dashboard` and `/kw:dashboard`. Work in progress by state and owner; blocked and waiting items; the items longest in their stage; time in each stage and cycle time (accepted → released or UAT passed), as median and 85th percentile; test pass rate and first-time pass; and the escape rate (defects found in UAT plus bugs, over those plus defects found in testing). Commitment reliability: see below.

- **Gate check on flags** ([ADR-007](decisions/ADR-007-gate-check.md) §5): a hold (`blocked`, `needs-clarification`) taken off by hand, or a pass (`uat-passed`) put on by hand, is reported or put back, like a state.
- **Deployments** ([ADR-009](decisions/ADR-009-deployments.md)): `kw deployed`. A successful deployment to the test environment notes, once, on each item in testing or UAT it includes, where and at which commit to test it; one to production releases the included items whose UAT passed (the `release` rule now has `trigger: deployed-to-production`) and warns once about any not done. It runs on `deployment_status`, from a team's deploy workflow (the action's `deployment-environment` input), and in the daily sweep.
- **The pilot's workflow:** `kw adopt --force` now keeps the existing config, branches from the latest default branch and picks a free branch name; formful #226 turns `pr-validate` on there.

- **Commitment reliability** (decided 2026-12-03: the engineer, at accept): accepting can carry a done-by date (`committedDate` on `kw_transition`, `--committed` on the CLI), recorded as a marked comment; `kw commit` / `kw_commit` makes or moves one later, and moving it needs the reason. The dashboard measures the share of items done (released, or UAT passed) by the end of the first date committed to since they were accepted, counts those whose date moved and those done without one, and lists open items past their date. `review-queue` asks for the date on accept.

**Remaining:** merging formful #226; and switching the deployment triggers on for the pilot once it deploys. Phase 4 is otherwise built.

### Phase 5: Greenfield initiative planning (≈3 weeks)
- Standards seeds:
  - **Architecture:** Next.js/Node + Postgres (primary) and ASP.NET Core (secondary).
  - **DevOps:** an AWS catalog (ECS Fargate or App Runner, RDS Postgres, Secrets Manager, CloudWatch) and an Azure catalog (App Service or Container Apps, Azure Database for PostgreSQL, Key Vault, App Insights), both in Terraform.
- `propose-architecture` greenfield mode, with live npm/NuGet version checks.
- `request-infrastructure` (TBD for unknowns, never invents; DevOps approval).
- `derive-/create-foundation-tasks`.
- Validated on a small greenfield sample app on GitHub.

**Built so far (2026-12-04):**
- **Standards:** `standards/architecture` (stack options for Node.js + Next.js + PostgreSQL and .NET, per concern, with defaults and when to choose otherwise; the rules a proposal follows and what the architect checks) and `standards/devops` (AWS and Azure catalogs, environments, Terraform; the rules a request follows and what DevOps checks). No versions in them: those are checked live. `standards.<domain>` in `.kworum/config.yml` replaces them with an organization's own (`github:<owner>/<repo>[@<ref>]` or a folder); `kw standards <domain>` and `kw_standards` read them.
- **`propose-architecture`** reads the architecture standards; a greenfield proposal starts from their stack and per-concern defaults, and the standards' template replaces the skill's when there is one.
- **`request-infrastructure`**: the engineer maps the approved architecture's needs to the DevOps catalog, asks for the numbers (load, retention, RPO and RTO, timeline, budget) and marks unknowns TBD, checks Terraform and provider versions live, and opens the request for the `devops` role's review. The infrastructure-request schema gains a Cost section.

- **Foundation tasks:** `derive-foundation-tasks` (engineer, once the architecture is approved) plans the tasks every feature stands on, from the proposal's decisions and the agreed infrastructure request, in the backlog plan format (`## T1: …`, Definitions of Done, `Blocked by`, the dependency-analyzer's waves) as `foundation-plan.md`, and opens it for the architect's and DevOps' review. `create-backlog` creates them (one create skill for both plans); the parser now reads a plan's `## Summary`, `## Dependencies`, `## Out of scope` and `## Notes` as text for people, and the `foundation-plan` schema requires Summary and Out of Scope around the tasks.

**Remaining:** the greenfield sample app, to validate the track end to end.

### Phase 6: Productization, quality and scale (≈3 weeks, then ongoing)
- **Packaging:**
  - ✅ bundle the MCP server and CLI into single files, so the plugin works straight from the marketplace with no `npm install`. Done early, on 2026-12-03, for the pilot: `npm run bundle` writes `bin/`, and CI checks it is up to date. The plugin installs with `/plugin marketplace add` and the CLI from the package attached to each release (not from git: npm 12 refuses git installs by default);
  - ✅ versioned releases (2026-12-07; [releasing.md](releasing.md)): the CLI, the MCP server, the plugin and the action released together as `v<version>`, with [CHANGELOG.md](../CHANGELOG.md) and a Release workflow that tags and releases a new version when it reaches `main`. `kw adopt` pins the action to its own release and `kw doctor` warns about a workflow on a branch or another release. Not on npm (open question 2): the CLI installs from the tag;
  - ✅ version the config schema, with migration notes (`version: 1`; [configuration.md](configuration.md#versions-and-migrations)), and `kw doctor`, which checks a repository's setup and says how to fix each problem.
- ✅ **Docs for adopters:**
  - [getting started](getting-started.md) (onboard a repo in 15 minutes);
  - [configuration reference](configuration.md) (config, gates and documents);
  - [example workflows](workflows.md) (solo developer, small team, team with a separate QA function);
  - [troubleshooting](troubleshooting.md).
- ✅ **Quality:** [`evals/`](../evals/README.md), run with `claude plugin eval`: the quality-validator and test-planner agents, `test-queue` (a failed step becomes a defect) and `dev-complete` (a seeded bug the code-reviewer must catch and the skill fix). The `kw` server is mocked from its real answers. The Evals workflow runs them on pull requests that change skills, agents or evals, once the repository has an `ANTHROPIC_API_KEY` secret.
- **Second pilot:** a repo with a different stack and team shape, to flush out anything formful-specific.
- **Also:**
  - ✅ `pr-review` skill: a reviewer checks someone else's pull request (pr-validate on its own files, the change against the criteria with the `code-reviewer`, the report's evidence and manual test script) and leaves a review they decided on. `kw_review_queue`, `kw_pull_request` and `kw_review_pull_request`; `kw review`. Refuses a review of one's own pull request, and approval until pr-validate's other checks pass. Never merges;
  - ✅ stale-item nudges ([ADR-010](decisions/ADR-010-nudges.md)): with `policy.nudges` set, the daily sweep reminds the owner, or the people who work the item's queue, of items that waited too long in a state, stayed blocked or needing clarification, or passed their committed date. It reminds each item at most once every `every` days. `kw nudge [--dry-run]`. Opt-in, with no model needed;
  - headless agents: triage (needs a model, and an API key in CI). Now part of Phase 7, item 2;
  - optional per-PR preview environments, so testing can happen before merge.

### Phase 7: General use (planned 2026-12-07)

A review of the product on 2026-12-07 found it strong for an engineer in Claude Code and weak
for everyone else and for teams whose routine differs from the default. This phase closes those
gaps, in this order. Each item is one or more pull requests, and those that change the workflow
get an ADR first. The formful Phase 3 exit run (§11) is still the best test of the order: real
friction re-ranks the list.

1. **Act from the issue page** (ADR-011, done). Everyone who works in a browser, not only people with
   Claude Code:
   - **comment commands**: `/kw <transition> [text]` in an issue comment, run by the action as
     the person who wrote it, through the same gates (roles, separation of duties, required
     comments), with the outcome or the refusal as a reply. Also `/kw help` (what that person
     can do with this item), `/kw assign`, `/kw block`, `/kw unblock`;
   - **issue forms** written by `kw adopt`: feature and bug forms whose fields become the summary
     and the acceptance criteria and set the type (done with item 2). Tasks and defects start in
     development and come from the team, so they have no form.
2. **Triage of incoming work** (done):
   - an issue opened outside the SDLC tools gets its type from its form or labels and an
     acknowledgement. If its criteria are missing or untestable, it gets a question for the
     author and `needs-clarification`. Likely duplicates are named. All of this works without a
     model; a model-backed triage agent can improve it once CI has an API key (item 11);
     `/kw type bug` (or `kw retype`) corrects the type before work starts;
   - adopting a repository with open issues needs no setting: an issue without SDLC labels is not
     an SDLC item until it is triaged. The workflow triages issues as they are opened and sweeps
     the last 7 days daily; `kw triage --all` brings in the older ones, if the team wants them.
3. **Release without deployments** (ADR-012, done). `release.trigger` picks one way to release:
   a production deployment (as before), a pushed tag matching `release.tags`, or
   `kw release <version>` by a role in `release.roles`, which releases every item that passed
   UAT. Each release records its version. **Release notes** are generated from a version's
   items, grouped by type: printed by `kw release` and `kw release-notes`, and written into the
   GitHub release of a tag. A tag pushed, or a GitHub release published, both trigger it.
4. **Lanes as settings** (ADR-013), not edits to `gates.yml`:
   - `policy.testing.automated` for chosen types: merged work with a complete validation report
     goes straight to UAT; passing CI is the branch protection's to require (done);
   - `policy.uat.skip` for chosen types; batched sign-off is `kw transition --all uat-pass`
     (`kw_transition_queue`), not a setting (done);
   - **expedite**: the `expedite` transition and flag on a bug, straight into development by an
     engineer or product owner with a reason; on merge past testing and UAT, then released the
     usual way; the dashboard lists them for review afterwards (done);
   - **severity** on bugs and defects (critical, major, minor), beside priority (done).
5. **One entry point.** `/kw:next` offers to run the step it recommends, so most people need no
   other skill name; a guided `/kw:plan` runs the planning skills in order. The individual
   skills stay, for people who know them (done: `kw_plan_status` / `kw plan` say where an
   initiative's planning stands, from the documents on the default branch and on their review
   branches).
6. **Notifications and a shared view** (ADR-015, ADR-016, done):
   - a daily digest (what waits for each person, what they own that is stale), to Slack or
     Microsoft Teams through an incoming-webhook secret, as one message with a section per
     person, and on the run's summary page. Nudges remain the comments on items (done);
   - the dashboard published by the daily sweep (the workflow run's summary page, and with
     `exports.dashboard` a file on a branch of its own for GitHub Pages) (done);
   - optional sync of state, owner and priority to a GitHub Projects board (ADR-016, done).
7. **Forecasting and limits** (ADR-017, done): when an initiative will finish, from the team's past throughput
   (a Monte Carlo forecast, no estimates); optional work-in-progress limits per state and per
   person, reported through the nudges.
8. **Several code repositories** (ADR-014, done): one tracker serving several code repositories, with
   an initiative's items built across them, pull requests linked from any of them, and
   `pr-validate` in each reading the tracker's configuration (done: a home repository holds the
   shared configuration and lists the others under `repositories`; each code repository
   `extends` it with only its own settings, read at run time; pull requests close the home's
   items by full reference; the core sees one `RepositorySet`; an item with changes in several
   repositories is released when the last ships; `kw adopt --extends`, `kw doctor`, and the
   `KWORUM_TOKEN` product token).
9. **Easier start** (done):
   - `kw install`: checks the prerequisites and installs the plugin and the CLI (done);
   - a demo mode on the in-memory backend, to try the whole lifecycle without a repository
     (done: `kw demo`, seeded with a team's history made through the gates, and `kw demo
     merge` standing in for the hosting service);
   - a first-ten-minutes page for a new teammate; the `claude plugin …` commands for editors
     where `/plugin` is not available (done: docs/first-ten-minutes.md).
10. **Smaller gaps** (done):
    - a compliance export: `kw audit --from --to`, every change released in the period traced to
      its requirement, approvals, test runs and validation report (done: exceptions first, from
      the audit comments, the pull requests and the reports on the default branch);
    - a `regression-of` link from a new bug to the released item it regresses (done: only a bug,
      only to released work; counted on the dashboard and in the audit);
    - design work: a `design` skill for the design state, and a place for design files that the
      skills read (done: `/kw:design`, `docs/sdlc/work/<id>/design.md` reviewed in a pull request
      that pr-validate checks, `design-complete` waiting for it, and `context.design` for the
      design system);
    - the docs say plainly that each item has one owner and pairing is not modelled (done).
11. **Evals in CI** (done): the Evals workflow runs the suite with the repository's
    `ANTHROPIC_API_KEY` on pull requests that change a skill, an agent or a case, and uploads each
    run's transcript. The first full run scored `dev-complete` 1.00, and every case passed its
    0.8 threshold ([evals/README.md](../evals/README.md)).

### Phase 8: More trackers (after everything above works on GitHub)

- **Jira**, the most common tracker and often paired with GitHub code: Kworum already sets the
  tracker and the code host separately. Needs a Jira Cloud sandbox for the live conformance run.
- **GitLab**, issues and merge requests.
- **Azure DevOps**, as designed below.

#### Azure DevOps (≈3–4 weeks)
- `provider-azure-devops` passing the full conformance suite, in both state modes (custom process states and tags). WIQL queries, HTML ↔ markdown, group-based roles, Azure Repos PRs, the `AB#` hybrid with GitHub code, and Epics for initiatives.
- Azure Pipelines PR validation, plus a service hook → Azure Function running `kw check`. Environment deployments drive `testing` and `released`.
- **Validation target:** a sandbox Azure DevOps project with an **ASP.NET Core + Postgres** sample app (xUnit + Playwright), running the whole lifecycle.

## 7. Skill design rules

1. **Backend-neutral.** Use only `kw` MCP tools. Never name `gh`, `az`, labels or tags in prompts.
2. **Preconditions first,** with a clear next step when refusing.
3. **Interview, don't assume.** Record deferred blockers together with their risk.
4. **Never invent.** Unknown values become `TBD` in an Open Questions section.
5. **Generate → review → create** for any bulk write to the tracker.
6. **Handle, stop, report.** Fix trivial issues and list them, stop on judgment calls, and always end with a summary.
7. **Every handoff sets the single owner** and leaves a comment saying why.
8. **Process is the SDLC's; technical rules are the repo's.** Tracking, branching, PR format and gates follow the SDLC. The repo's `CLAUDE.md` technical constraints are always obeyed.

## 8. Success measures

- Cycle time: accepted → PR ready → merged → tested → released.
- Commitment reliability: the share of items released by their committed date.
- Rejection rate at acceptance, as a proxy for requirements quality.
- Test fail rate in `testing`, and defects escaping past testing (UAT and production).
- Validation report and manual test script completeness (target 100%).

## 9. Risks

| Risk | Mitigation |
|---|---|
| The abstraction leaks GitHub concepts while ADO waits | `provider-memory` as a second implementation from day one; conformance suite; skills forbidden from naming backend concepts; ADO mapping already designed ([backend-abstraction.md §4](backend-abstraction.md#4-mapping)) |
| One person holds several roles (common in small teams, including the pilot) | The `selfApproval` policy, audit trail, and non-author PR review |
| The product grows around one pilot | D13: pilot needs become general extension points; a second pilot with a different shape in Phase 6 |
| Testing becomes a bottleneck with one tester | The `testing` queue shows wait time on the dashboard; tasks skip testing by default; the functional-tester subagent prepares evidence ahead of time |
| No shared test environment | Testers run the stack locally (`docker compose`) until a test environment exists; see §10 |
| Ceremony overhead | `create-task` fast path; skip optional gates; fix overhead in the SDLC, not per repo |
| People bypass the skills | Server-side checks using the same `gates.yml` |
| Prompt regressions | `evals/` in CI |

## 10. Remaining open questions

**Product**
1. **Name.** Decided: Kworum SDLC (D16). The `@kworum-sdlc` npm org is claimed. Still to do: a trademark search before publishing.
2. **License and visibility.** For now: **private, and not published to npm** (decided 2026-12-03). The source lives in the private repo `Struthers-Software-Alliance/kworum-sdlc`; the packages keep `"private": true`; teams install from the repository. License: **Apache-2.0**, copyright Struthers Software Alliance (decided 2026-12-03; `LICENSE` and `NOTICE`). Free npm orgs publish public packages only.
5. **Where backlog plan files live.** Decided 2026-12-03: `docs/sdlc/<initiative>/backlog-plan.md`, committed and reviewed in a pull request like the other stage documents (D9). They were in `.kworum/plans/`, out of git, until the first plugin run showed that Claude Code asks for approval of every edit under `.kworum/`.

**Pilot** (see [pilot-formful.md](pilot-formful.md))

3. **The tester's GitHub login,** and whether we can create GitHub teams in the pilot's org.
4. **Test environment.** Decided 2026-12-03: for now the tester runs formful locally from the default branch (option a); the pilot has no deploy workflow or GitHub environments. A shared staging server or AWS staging, (b) or (c), is still needed before deployment events can drive `testing` (Phase 4).

## 11. Immediate next steps

1. Everyone updates to the latest release: `kw install` brings the CLI and the plugin up to it (from a `kw` older than `kw install`, the release package first: [getting started](getting-started.md#1-install-2-minutes)).
2. The tester's GitHub access to the pilot (open question 3), and the pilot's `.claude/testing.md` saying how to run formful locally for manual testing.
3. Simon plans Phase 10 with `/kw:plan-initiative` ([pilot-formful.md §4](pilot-formful.md#4-first-initiative-phase-10)), then the architecture addendum and the backlog.
4. The Phase 3 exit run: one Phase 10 item through accept → build → review → test → UAT.
5. Release 0.4.0 (the changelog's Unreleased section); each repository then runs `kw adopt --force` for the new workflow.
