# Kworum SDLC: an agentic software delivery lifecycle

> Status: the core, GitHub provider, MCP server, CLI and setup tool are built (Phase 0), along with
> the initiative-planning skills (Phase 1). The daily delivery loop is next. See the [plan](docs/plan.md).

Kworum SDLC gives a team an AI-assisted lifecycle that runs from idea to release inside
[Claude Code](https://claude.com/claude-code):

- **Your tracker stays the system of record.** Work items are GitHub issues today, with Azure DevOps work items planned. There is no extra service and no telemetry.
- **Gates are enforced.** Requirements → acceptance → development → review → manual testing → UAT → release. Each transition checks roles, preconditions (acceptance criteria, linked PR, dependencies…) and separation of duties, and explains any refusal.
- **One owner at a time.** Every hand-off sets the next owner and leaves an audit comment.
- **Skills do the busywork.** They write well-formed issues, plan tests before code, validate work against its acceptance criteria, and open PRs with a validation report. People make the judgment calls.
- **Configurable.** Roles, separation-of-duties policy, the workflow itself (`.kworum/gates.yml`) and the document templates can all be changed per repo.

It is inspired by the agentic SDLC described at <https://tech.cmgfi.com/agentic-sdlc/>
(reviewed in [docs/overview.md](docs/overview.md)).

## Try it (development build)

Requires Node 22+.

```sh
npm install
npm run build
npm test
```

Set up a repository ([docs/setup-tool.md](docs/setup-tool.md)):

```sh
node <path-to-kworum-sdlc>/packages/cli/dist/main.js init my-app      # new repository: prompts, creates it, pushes
cd existing-repo
node <path-to-kworum-sdlc>/packages/cli/dist/main.js adopt            # existing repository: opens a pull request
```

Both show the plan first (`--dry-run` stops there), accept `--answers answers.yml` and
`--yes` for unattended runs, and write a `.kworum/config.yml` like this one:

```yaml
tracker:
  backend: github                # or: memory (local, for trying things out)
  github: { owner: my-org, repo: my-repo }
roles:                           # GitHub teams ("@org/team") or lists of logins
  product-owner: ["@my-org/product"]
  engineer:      ["@my-org/engineering"]
  tester:        [some-login]
policy:
  selfApproval: { accept: warn } # block | warn | off, per transition
```

Then, from that repository:

```sh
node <path-to-kworum-sdlc>/packages/cli/dist/main.js bootstrap --dry-run   # labels it would create
node <path-to-kworum-sdlc>/packages/cli/dist/main.js bootstrap
node <path-to-kworum-sdlc>/packages/cli/dist/main.js whoami
node <path-to-kworum-sdlc>/packages/cli/dist/main.js get 42               # gate, owner, open transitions
node <path-to-kworum-sdlc>/packages/cli/dist/main.js transition 42 accept
```

To use it from Claude Code, load this repository as a plugin
(`claude --plugin-dir <path-to-kworum-sdlc>`). The plugin starts the `kworum` MCP server and adds
these skills:

| Skill | Who | What |
|---|---|---|
| `/plan-initiative` | product owner | Interview, blockers, Initiative Summary, review PR; then `summary-complete` |
| `/propose-architecture` | architect, engineer | Architecture proposal (an addendum in existing code), versions checked live; the architect approves |
| `/derive-backlog` | product owner | Backlog plan file of features with Given/When/Then criteria, checked by the `quality-validator` |
| `/create-backlog` | product owner | Creates the reviewed plan's items under the initiative (dry run first) |
| `/create-work-item` | anyone with a role | One feature, bug, defect or task, well formed |
| `/kworum-status` | anyone | Where work stands, and what you can do next |

A reviewed backlog plan can also be created from the command line:
`kworum backlog .kworum/plans/<initiative>-backlog.md --dry-run`.

## Layout

| Path | What |
|---|---|
| `packages/core` | Domain model, gate engine, roles and policy, document linter, `SdlcService` |
| `packages/provider-github` | GitHub issues/PRs/deployments ([ADR-002](docs/decisions/ADR-002-github-representation.md)) |
| `packages/provider-memory` | In-memory backend for tests and local experiments |
| `packages/conformance` | The test suite every provider must pass |
| `packages/runtime` | Builds a service from a repo's `.kworum/` configuration |
| `packages/mcp-server` | The `kworum_*` tools skills use |
| `packages/cli` | `kworum` for people, hooks and CI |
| `packages/setup` | `kworum init` / `kworum adopt`: detection, prompts, plan, apply |
| `config/` | Default workflow (`gates.yml`) and document schemas (`documents.yml`) |
| `skills/`, `agents/` | Claude Code skills and subagents |
| `docs/` | [Overview](docs/overview.md) · [Plan](docs/plan.md) · [Backend abstraction](docs/backend-abstraction.md) · [Pilot](docs/pilot-formful.md) · [Decisions](docs/decisions/) |

## Testing against real GitHub

The provider conformance suite can run against a throwaway repository you own. It creates
issues there:

```sh
KWORUM_GITHUB_SANDBOX=owner/sandbox-repo npx vitest run packages/provider-github/test/conformance.live.test.ts
```
