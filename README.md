# Kworum SDLC: an agentic software delivery lifecycle

> Status: the whole lifecycle runs on GitHub, from initiative planning through testing, UAT and
> release by deployment (Phases 0–5). Productization is under way (Phase 6). See the
> [plan](docs/plan.md).
>
> New here? [Getting started](docs/getting-started.md) puts a repository on it in fifteen minutes;
> joining a team that uses it, [your first ten minutes](docs/first-ten-minutes.md). `kw demo` makes
> a folder to try the whole lifecycle in, with no repository.
> Then: [configuration reference](docs/configuration.md) · [example workflows](docs/workflows.md)
> · [troubleshooting](docs/troubleshooting.md) · [changelog](CHANGELOG.md).

Kworum SDLC gives a team an AI-assisted lifecycle that runs from idea to release inside
[Claude Code](https://claude.com/claude-code):

- **Your tracker stays the system of record.** Work items are GitHub issues today, with Azure DevOps work items planned. There is no extra service and no telemetry.
- **Gates are enforced.** Requirements → acceptance → development → review → manual testing → UAT → release. Each transition checks roles, preconditions (acceptance criteria, linked PR, dependencies…) and separation of duties, and explains any refusal.
- **One owner at a time.** Each item has exactly one owner, or none while it waits in a queue. Every hand-off sets the next owner and leaves an audit comment. Pairing is not modelled: one of the pair owns the item, and the other is named in its comments or commits.
- **Skills do the busywork.** They write well-formed issues, plan tests before code, validate work against its acceptance criteria, and open PRs with a validation report. People make the judgment calls.
- **Configurable.** Roles, separation-of-duties policy, the workflow itself (`.kworum/gates.yml`) and the document templates can all be changed per repo.

It is inspired by the agentic SDLC described at <https://tech.cmgfi.com/agentic-sdlc/>
(reviewed in [docs/overview.md](docs/overview.md)).

## Install

You need [Claude Code](https://claude.com/claude-code), Node 22 or later, git, and the
[GitHub CLI](https://cli.github.com) signed in (`gh auth login`). The repository is private for
now, so you also need read access to it.

**The `kw` command line** (setup, scripts and CI) from the latest release's package, then **the
Claude Code plugin** (skills and the `sdlc` MCP server) with `kw install`:

```sh
gh release download -R Struthers-Software-Alliance/kworum-sdlc -p "*.tgz" -O kworum-sdlc.tgz --clobber
npm install -g ./kworum-sdlc.tgz
kw install
```

`kw install` checks the prerequisites and says how to put right anything missing; run again, it
brings both up to the latest release (`--check`: only say what it would change). The plugin by
hand: `/plugin marketplace add Struthers-Software-Alliance/kworum-sdlc`, then `/plugin install
kw@kworum-sdlc`, in Claude Code (or `claude plugin marketplace add …` and `claude plugin install
kw@kworum-sdlc` in a terminal, where `/plugin` is not available).

Both run the bundles in `bin/`, which have no dependencies to install. They are released together
with the GitHub Action, as a version ([changelog](CHANGELOG.md)); to upgrade, see
[getting started](docs/getting-started.md#upgrading).

## Set up a repository

See [getting started](docs/getting-started.md) and [docs/setup-tool.md](docs/setup-tool.md).

```sh
kw init my-app          # new repository: prompts, creates it, pushes
cd existing-repo
kw adopt                # existing repository: opens a pull request
kw adopt --extends github:my-org/shop   # one more code repository of a product
```

Both show the plan first (`--dry-run` stops there), accept `--answers answers.yml` and
`--yes` for unattended runs, and write a `.kworum/config.yml` like this one (every setting is in the
[configuration reference](docs/configuration.md)):

```yaml
version: 1
tracker:
  backend: github                # or: memory (local, for trying things out)
  github: { owner: my-org, repo: my-repo }
roles:                           # GitHub teams ("@org/team") or lists of logins
  product-owner: ["@my-org/product"]
  engineer:      ["@my-org/engineering"]
  tester:        [some-login]
policy:
  selfApproval: { accept: warn } # block | warn | off, per transition
  gateCheck: report              # report | revert | off: a state changed without the SDLC tools
  prValidate: { exempt: ["chore/*"] } # branches pr-validate does not check
```

`kw doctor` checks a repository's setup and says how to fix each problem
([troubleshooting](docs/troubleshooting.md)).

A product built in several code repositories (a web front end, an API, a mobile app) is tracked
in one of them, its home, which holds the configuration they share and lists the others. Each
other repository extends the home with `kw adopt --extends`, keeps only its own settings, and
links its pull requests to the home's work items. An item with changes in several repositories
is released when the last of them ships ([configuration](docs/configuration.md#a-product-in-several-repositories),
[ADR-014](docs/decisions/ADR-014-several-repositories.md)).

## Use it

In Claude Code, from the repository:

| Skill | Who | What |
|---|---|---|
| `/kw:next` | anyone | Start here: your queues and your own work, the one thing to do next, and it offers to run it |
| `/kw:plan` | product owner, architect | Where an initiative's planning stands, step by step, and runs the next step's skill with you |
| `/kw:plan-initiative` | product owner | Interview, blockers, Initiative Summary, review PR; then `summary-complete` |
| `/kw:propose-architecture` | architect, engineer | Architecture proposal (an addendum in existing code) from the organization's architecture standards, versions checked live; the architect approves |
| `/kw:request-infrastructure` | engineer, architect | Infrastructure request from the DevOps catalog, unknowns as TBD, Terraform versions checked live; DevOps reviews |
| `/kw:derive-backlog` | product owner | Backlog plan file of features with Given/When/Then criteria, checked by the `quality-validator` |
| `/kw:derive-foundation-tasks` | engineer | Foundation plan of tasks (scaffold, CI, test harness, data, auth, observability, infrastructure, deploy) from the approved architecture |
| `/kw:create-backlog` | product owner, engineer | Creates a reviewed backlog or foundation plan's items under the initiative (dry run first) |
| `/kw:create-work-item` | anyone with a role | One feature, bug, defect or task, well formed; a bug can name the released item it regresses |
| `/kw:design` | designer, product owner | An item sent to design: its flow, screens, states and accessibility, from the design system, as a document reviewed in a pull request; then hands it back |
| `/kw:review-queue` | engineer | Ready work, most urgent first: accept or reject each item |
| `/kw:review-queue --po` | product owner | Items to refine, rejected ones first: answer, revise and mark ready |
| `/kw:create-task` | engineer | A task with a Definition of Done, straight into development |
| `/kw:dev-work` | engineer | The item's branch, an approved test plan before code, tests first, a resumable work plan |
| `/kw:dev-complete` | engineer | Code review, tests per criterion, validation, docs, then the pull request with its validation report |
| `/kw:pr-review` | engineer (not the author) | Someone else's pull request: its checks, the change against the criteria, the report's evidence and manual test script; drafts the review for you to approve or request changes. Never merges |
| `/kw:test-queue` | tester | Items ready to test: run the manual test script (the `functional-tester` can drive the browser), record the run, then pass or file defects |
| `/kw:uat` | product owner | Work that passed testing: review it against the need, then pass UAT or file defects |
| `/kw:dashboard` | anyone | Flow and quality: work in progress, what is stuck, stage and cycle times, test pass and escape rates, and when each initiative will be done |
| `/kw:status` | anyone | Where work stands, and what you can do next |

From a terminal:

```sh
kw install --check                     # are the prerequisites, the CLI and the plugin all current?
kw demo                                # a folder to try the whole lifecycle in (kw demo merge 12: merge there)
kw whoami                              # your SDLC roles here
kw get 42                              # gate, owner, and the transitions open to you
kw transition 42 accept
kw link 51 regression-of 42            # bug 51 breaks what released item 42 delivered
kw backlog docs/sdlc/<initiative>/backlog-plan.md --dry-run
kw next                                # what you can do now, by role: your queues, then your own work
kw plan 7                              # where initiative #7's planning stands, and the next step
kw queue accept --state ready          # ready work, most urgent first, and what blocks each
kw dashboard --days 30                 # flow and quality over the last 30 days
kw forecast                            # when each open initiative will be done
kw transition 42 accept --committed 2026-12-20   # accept, committing to a done-by date
kw commit 42 2026-12-27 --comment "…"  # move the date, saying why
kw test-runs 42                        # the test runs recorded on an item, against its manual test script
kw review                              # pull requests waiting for your review; kw review 12: one, with its checks
kw bootstrap                           # (re)create the SDLC labels
kw triage --all --dry-run              # issues filed outside the tools that triage would bring into intake
kw release 1.4.0 --dry-run             # what releasing 1.4.0 by hand would release, and its notes
kw release-notes v1.4.0                # the notes of a released version
kw audit --from 2026-10-01 --to 2026-12-31   # each change released then, traced to its requirement, approvals, tests and report
kw transition --all uat-pass --dry-run # sign off the whole UAT queue together (without --dry-run)
```

From the issue page, without Claude Code: a comment starting with `/kw` (`/kw help`,
`/kw mark-ready`, `/kw accept 2026-12-31`, `/kw reject <why>`, `/kw block <why>`) runs as its
writer through the same gates ([ADR-011](docs/decisions/ADR-011-comment-commands.md)). An issue
opened there, with the feature or bug form or without, is triaged into `intake`: its author is
asked for what is missing, and likely duplicates are named.

In CI: `kw pr-validate` checks each pull request (accepted work, its validation report, an
approval by someone other than its author: [ADR-008](docs/decisions/ADR-008-pr-validate.md)),
`kw sync` moves items on when their pull requests merge, `kw deployed` notes where to test
what a test deployment includes and releases what production includes
([ADR-009](docs/decisions/ADR-009-deployments.md)), `kw tagged` releases what a release tag
includes and writes its notes ([ADR-012](docs/decisions/ADR-012-releases.md)), `kw gate-check` reports or
restores a state changed without the SDLC tools ([ADR-007](docs/decisions/ADR-007-gate-check.md)),
`kw nudge` reminds people of items that waited too long, if `policy.nudges` is set
([ADR-010](docs/decisions/ADR-010-nudges.md)), `kw digest` posts each person's queues and stale
work to the team's chat, if `policy.digest` is set, and the daily run publishes the dashboard
([ADR-015](docs/decisions/ADR-015-digest-and-dashboard.md)), `kw project sync` keeps a GitHub
project board in step with the items, if `tracker.github.project` is set
([ADR-016](docs/decisions/ADR-016-project-board.md)), and
`kw export roadmap` keeps a roadmap file's progress up to date (see
[ADR-004](docs/decisions/ADR-004-daily-loop-automation.md)). On GitHub, `kw init` and
`kw adopt` add `.github/workflows/kworum.yml`, which runs both through this repository's
action (`action.yml`) when a pull request merges, when an issue changes, and daily. The roadmap
change is proposed in a pull request from `kworum/roadmap`; for the workflow to open it, allow
GitHub Actions to create pull requests (repository Settings → Actions → General).

The plugin also installs a **gate guard**: before Claude Code runs a shell command, it refuses
commits to the default branch, code for an item nobody has accepted, merging pull requests, and
editing issues with `gh`.

### Standards

`/kw:propose-architecture` and `/kw:request-infrastructure` follow the organization's standards:
for each domain (`architecture`, `devops`), up to three files under `.claude/`: `options.md`
(the approved choices and when to pick each, without versions: those are checked live),
`instructions.md` (the rules, and what the reviewer checks) and `template.md` (the document;
when absent, the skill's own). Kworum ships defaults in [standards/](standards/): Node.js,
Next.js and PostgreSQL on AWS first, .NET on Azure second, Terraform for both. An organization
that owns its standards points the config at them, and they replace the defaults whole:

```yaml
standards:
  architecture: github:my-org/standards-architecture   # or @<ref>, or a folder path
  devops: github:my-org/standards-devops
```

`kw standards architecture` shows what the skills will read.

## Develop

```sh
npm install
npm run build      # type-check and compile the packages
npm test
npm run bundle     # rebuild bin/ (commit the result; CI checks it is up to date)
claude --plugin-dir .                     # try the plugin from this checkout
```

## Layout

| Path | What |
|---|---|
| `packages/core` | Domain model, gate engine, roles and policy, document linter, `SdlcService` |
| `packages/provider-github` | GitHub issues/PRs/deployments ([ADR-002](docs/decisions/ADR-002-github-representation.md)) |
| `packages/provider-memory` | In-memory backend for tests and local experiments |
| `packages/conformance` | The test suite every provider must pass |
| `packages/runtime` | Builds a service from a repo's `.kworum/` configuration |
| `packages/mcp-server` | The `kw_*` tools skills use |
| `packages/cli` | `kw` for people, hooks and CI |
| `packages/setup` | `kw init` / `kw adopt`: detection, prompts, plan, apply |
| `config/` | Default workflow (`gates.yml`) and document schemas (`documents.yml`) |
| `standards/` | Default architecture options and DevOps catalog the planning skills follow (see below) |
| `skills/`, `agents/`, `hooks/` | Claude Code skills, subagents and the gate-guard hook |
| `bin/` | Generated bundles of the MCP server and CLI, run by the plugin (`npm run bundle`) |
| `docs/` | [Overview](docs/overview.md) · [Plan](docs/plan.md) · [Backend abstraction](docs/backend-abstraction.md) · [Pilot](docs/pilot-formful.md) · [Decisions](docs/decisions/) |

## Testing against real GitHub

The provider conformance suite can run against a throwaway repository you own. It creates
issues there:

```sh
KWORUM_GITHUB_SANDBOX=owner/sandbox-repo npx vitest run packages/provider-github/test/conformance.live.test.ts
```

## License

Copyright 2026 Struthers Software Alliance. Licensed under the
[Apache License, Version 2.0](LICENSE); see [NOTICE](NOTICE). The bundles in `bin/` include
third-party software, whose license notices are in `bin/*.LEGAL.txt`.
