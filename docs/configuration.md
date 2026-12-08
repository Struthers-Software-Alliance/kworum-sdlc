# Configuration reference

A repository on Kworum SDLC has up to three files under `.kworum/`:

| File | Needed | What it holds |
|---|---|---|
| `config.yml` | Yes | The tracker, roles, policy, environments and the context the skills read. Written by `kw init` or `kw adopt` |
| `gates.yml` | No | The repository's own workflow: states, who creates what, and transitions. Replaces the [default](../config/gates.yml) whole |
| `documents.yml` | No | Stage document types: adds new ones, or overrides a default one by name |

`kw doctor` checks all three, says what is wrong and how to fix it. Run it after editing any of
them.

A product built in several code repositories keeps these files in one of them, its home. The
others extend it, and hold only their own settings: see
[A product in several repositories](#a-product-in-several-repositories).

## `.kworum/config.yml`

```yaml
version: 1

project:
  name: Shop
  description: The web shop and its back office

tracker:
  backend: github                      # github | memory
  github:
    owner: my-org
    repo: shop
    project: { number: 3 }             # optional: a project board kept in step

repo:
  backend: github
  defaultBranch: main
  branchPattern: feature/issue-{id}-{slug}

roles:
  product-owner: ["@my-org/product"]
  architect: [alice]
  engineer: ["@my-org/engineering"]
  tester: [carol]
  devops: [dave]

policy:
  selfApproval: { accept: warn, test-pass: block }
  gateCheck: report
  prValidate: { exempt: ["chore/*"] }
  nudges: { after: { ready: 14, development: 10, review: 2, testing: 5, uat: 7 } }
  digest: { chat: slack, mentions: { alice: U01ALICE } }
  wip: { states: { development: 6, review: 4 }, person: 3 }
  testing: { automated: [bug] }
  uat: { skip: [bug, defect] }

environments:
  test: staging
  production: production

release:
  trigger: deployment
  roles: [product-owner]

stack:
  languages: [TypeScript]
  frameworks: [Next.js, React]
  databases: [PostgreSQL]
  packageManager: npm
  cloud: AWS

context:
  overview: [README.md]
  architecture: [docs/architecture.md]
  requirements: []
  design: [docs/design-system.md]
  other: []

standards:
  architecture: github:my-org/standards-architecture
  devops: github:my-org/standards-devops

exports:
  roadmap: { path: public/roadmap.json, doneWhen: released }
  dashboard: { branch: kworum/dashboard, days: 30 }
```

### `version`

The version of this file's format. `1` is the only version; a file without one is read as `1`.
`kw init` and `kw adopt` write it, and `kw adopt --force` adds it to a file that has none. See
[Versions and migrations](#versions-and-migrations).

### `project`

| Setting | Default | |
|---|---|---|
| `name` | none | The project's name, shown in documents and pull requests |
| `description` | none | One line about what it is |

### `tracker`

Where work items live.

| Setting | Default | |
|---|---|---|
| `backend` | required | `github`: GitHub issues. `memory`: a local file, for trying Kworum out without a hosted repository. (`azure-devops` is planned: Phase 8) |
| `github.owner`, `github.repo` | required for `github` | The repository whose issues are the work items |
| `github.project` | none | A GitHub Projects board kept in step with the items; see below ([ADR-016](decisions/ADR-016-project-board.md)) |
| `memory.stateFile` | `.kworum/memory.json` | Where the `memory` backend keeps its items. Keep it out of git |
| `memory.user` | `local-user` | The login you act as on the `memory` backend. The `KWORUM_USER` environment variable overrides it, to act as someone else (`kw demo` sets it to `you`) |

On GitHub, `kw` uses `GITHUB_TOKEN` or `GH_TOKEN`, then the token of `gh auth login`.

#### `tracker.github.project`

With `project` set, the workflow keeps a GitHub project (the new Projects, not the classic ones)
in step with the work items:

- each open SDLC item is added to it. A closed item already on it is kept up to date, but is not
  added;
- a single-select field holds each item's state, and another holds its priority. By default
  these are `SDLC state` and `SDLC priority`, created with an option for every value if the
  project lacks them. Group a board view by `SDLC state` to get a column per state;
- the owner is the issue's assignee, which the project shows in its own Assignees field.

The fields are separate from the project's built-in `Status` because the project's own
workflows set `Status` to Todo or Done, and the two would undo each other. To use `Status` or
another existing field anyway, name it in `fields`, and turn off the project's workflows that
set it.

| Setting | Default | |
|---|---|---|
| `number` | required | The project's number, from its URL (`…/projects/3`) |
| `owner` | `github.owner` | The organization or user that owns the project |
| `fields.state` | `SDLC state` | The single-select field for the state. Created if missing |
| `fields.priority` | `SDLC priority` | The single-select field for the priority, created if missing; `false` leaves priority off the board |
| `options` | `{}` | The option to use for a state or priority, when it is not named after it, for example `development: In progress`. Otherwise options are matched to the value's name, ignoring case, spaces and dashes |

The workflow's own token cannot use Projects. Store a token that can in the repository secret
`KWORUM_PROJECT_TOKEN`, and the workflow passes it to the action: a fine-grained token with
Projects read and write access on the organization (and read access to the repository's
issues), or a classic token with the `project` and `repo` scopes. On an issue event or a comment
command it syncs that issue, and on every other run (merges, releases, the daily sweep) the whole
board. `kw project sync [<ref>] --dry-run` shows what it would change. From a terminal it uses
`KWORUM_PROJECT_TOKEN` if set, otherwise your sign-in, which needs the `project` scope
(`gh auth refresh -s project`).

### `repo`

Where the code and pull requests live. Without it, the tracker's repository is used.

| Setting | Default | |
|---|---|---|
| `backend` | required | `github` or `memory` |
| `github.owner`, `github.repo` | the tracker's | When the code is in a different repository from the issues. For a product with several code repositories, see [below](#a-product-in-several-repositories) |
| `defaultBranch` | `main` | The branch pull requests merge into |
| `branchPattern` | `feature/issue-{id}-{slug}` | The branch `/kw:dev-work` creates for an item. `{id}` is the item's number, `{type}` its type, `{slug}` its title in lower case with dashes |

### `roles`

Who does what. Each role is a login, a list of logins, or a group: on GitHub, a team as
`"@org/team"` (quote it: YAML reads a leading `@` as reserved). A list can mix logins and
groups.

| Role | Does |
|---|---|
| `product-owner` | Writes and readies requirements; answers clarifications; signs off UAT; closes initiatives |
| `architect` | Approves architecture proposals |
| `engineer` | Accepts ready work, builds it, opens pull requests, reviews others' |
| `tester` | Tests merged work against its manual test script; raises defects |
| `devops` | Reviews infrastructure requests; owns environments and deployments |
| `designer` | The optional design step: designs an item the product owner sends to `design` (`/kw:design`) |

A role nobody holds blocks the transitions only it can make: `kw doctor` lists them. When a
transition hands an item to a role (`owner: role:tester`), the item is assigned to that role's
one member, or left unassigned for the role's queue when it has several.

### `policy`

| Setting | Default | |
|---|---|---|
| `selfApproval` | from `gates.yml` | Separation of duties, per transition: `block` refuses when the same person did the earlier step (accepting their own request, testing or signing off their own work), `warn` allows it and records a warning, `off` does not check. The transitions that check are `accept`, `test-pass` and `uat-pass` |
| `gateCheck` | `report` | What CI does when an item's state changed without the SDLC tools, for example a label edited by hand: `report` comments on it, `revert` restores the state and comments, `off` does nothing ([ADR-007](decisions/ADR-007-gate-check.md)) |
| `prValidate.exempt` | `[]` | Branch patterns `kw pr-validate` does not check, besides `kworum/*`, `dependabot/*` and `renovate/*` ([ADR-008](decisions/ADR-008-pr-validate.md)) |
| `nudges` | none: no reminders | Reminders on items that waited too long; see below ([ADR-010](decisions/ADR-010-nudges.md)) |
| `digest` | none: no digest | A daily digest of what waits for whom, posted to the team's chat; see below ([ADR-015](decisions/ADR-015-digest-and-dashboard.md)) |
| `wip` | none: no limits | Work-in-progress limits per state and per person; see below ([ADR-017](decisions/ADR-017-forecasts-and-wip-limits.md)) |
| `testing.automated` | `[]` | Types (`feature`, `bug`, `defect`) whose testing is the automated tests; see [Lanes](#lanes) |
| `uat.skip` | `[]` | Types that need no UAT sign-off; see [Lanes](#lanes) |

#### Lanes

Every feature, bug and defect is tested by hand and signed off in UAT unless these say
otherwise ([ADR-013](decisions/ADR-013-lanes.md)):

- **`testing.automated`**: a merged item of these types goes from `testing` straight to `uat`,
  to whoever readied it, if its validation report is on the default branch with every section.
  Without one, it stays in `testing` for the tester, with a comment saying why. Require CI and
  `pr-validate` for merging (branch protection) so a merged change has passed both.
- **`uat.skip`**: an item of these types is marked `uat-passed` as it enters `uat`, and waits
  only for the release (see `release`). The product owner's UAT queue does not show it.

Both are applied by automation, with an audit comment naming the setting, and the gate check
accounts for them. Tasks already skip testing and UAT. To sign off a release's items together
instead of one by one, `kw transition --all uat-pass` (or `/kw:uat`) passes every item in the
queue, listing any the gates refuse.

#### `policy.nudges`

With `nudges` set, the daily sweep leaves a reminder on each open item that has waited too
long. `nudges: {}` turns them on with the defaults.

The reminder mentions the item's owner. An item with no owner is waiting in a queue, so the
reminder mentions the people in the roles that work that queue. For example, the engineers
for an item that is ready to accept. It names the steps that move the item on. A blocked item's
reminder names what blocks it instead, such as its open defects, since no step moves it on
until they are fixed.

| Setting | Default | |
|---|---|---|
| `after` | `ready: 14`, `development: 10`, `review: 3`, `testing: 5`, `uat: 7` | Days an item may stay in a state before a reminder. Given, it replaces the whole list: a state left out is never nudged for waiting |
| `flagged` | `7` | Days an item may stay blocked or needing clarification |
| `overdue` | `true` | Remind the owner of an item past the date they committed to |
| `every` | `7` | Days before the same item is reminded again. After a change to its state or flags, it is reminded as soon as it is due again |

Initiatives are never nudged. `kw nudge --dry-run` lists what the sweep would remind, without
writing anything.

#### `policy.wip`

Work-in-progress limits: how many items a state may hold, and how many items one person may
have in progress. A limit is a signal, not a gate: nothing is refused for going over it. Instead:

- the dashboard lists each state and person over a limit under "Needs attention";
- the item that went over it gets a reminder with the daily nudges (`policy.nudges`): the last
  item to enter the state, or the person's most recently started item. It says to finish work
  before starting more;
- the digest (`policy.digest`) shows that reminder to the item's owner.

Initiatives, and items that passed UAT and wait only for the release, are not counted.

| Setting | Default | |
|---|---|---|
| `states` | `{}` | The most items a state may hold at once, by state (`intake` to `uat`) |
| `person` | none | The most items one person may own in progress, from `design` to `uat` |

#### `policy.digest`

With `digest` set, the daily sweep posts one message to the team's chat. For each person in an
SDLC role it lists:

- the items waiting in the queues their roles work, for example the ready items for an
  engineer, that nobody owns or that they own;
- the open items they own that need attention: those past a `policy.nudges` limit (waiting too
  long, blocked, waiting for clarification, or past a committed date). With nudges off, the
  nudge defaults apply.

People with nothing waiting are left out. The same digest is written to the workflow run's
summary page.

| Setting | Default | |
|---|---|---|
| `chat` | (required) | `slack` or `teams`: the chat the webhook belongs to |
| `mentions` | `{}` | Login → chat member to mention: a Slack member id (`U…`), or a Teams user's sign-in name. People not listed are named, not mentioned |
| `limit` | `5` | The most items listed per queue and per person; the rest are counted |

The webhook URL is a secret, so it never goes in this file. Store it in the repository secret
`KWORUM_DIGEST_WEBHOOK`, which the workflow passes to the action. For Slack, that is an
[incoming webhook](https://api.slack.com/messaging/webhooks). For Teams, it is the URL of a
workflow started by "When a Teams webhook request is received" that posts the card it receives
to a channel. Without the secret, the digest goes only to the run's summary page.
`kw digest --dry-run` prints the digest without posting it. A manual run of the workflow posts
it again.

The setup presets set `selfApproval` and `gateCheck` together:

| Preset | `selfApproval` | `gateCheck` |
|---|---|---|
| Solo | `accept`, `test-pass`, `uat-pass`: `off` | `report` |
| Small team | the defaults (`warn`) | `report` |
| Strict | `accept`, `test-pass`, `uat-pass`: `block` | `revert` |

### `environments`

The deployment environments, by their name on the hosting backend (on GitHub, the
environment a deployment names).

| Setting | |
|---|---|
| `test` | Where testers test merged work. A successful deployment here notes on each item it includes where to test it |
| `production` | A successful deployment here releases the items it includes that passed UAT, when `release.trigger` is `deployment` (its default with a production environment) |

Without them, deployments move nothing: testers test from the default branch, and work that
passed UAT waits for a release (see `release`). See
[ADR-009](decisions/ADR-009-deployments.md).

### `release`

What moves work that passed UAT to `released`, and records the version it went out in
([ADR-012](decisions/ADR-012-releases.md)). One trigger per repository, so `released` means one
thing.

| Setting | Default | |
|---|---|---|
| `trigger` | `deployment` with `environments.production`, otherwise `manual` | `deployment`: a successful deployment to the production environment. `tag`: a pushed tag matching `tags` releases the items the tagged commit includes. `manual`: `kw release <version>` releases every item whose UAT passed |
| `tags` | `v*` | With `trigger: tag`, which tags are releases. `*` matches anything |
| `roles` | `[product-owner]` | With `trigger: manual`, who may run `kw release` |
| `notes` | `true` | With `trigger: tag`, write the release notes into the tag's GitHub release (created if there is none). Text already in the release is kept |

```yaml
release:
  trigger: tag
  tags: "v*"
```

Release notes list a version's features, bug fixes and other changes (tasks), each linked to its
item; defects are fixes to work in the same release, so they are left out. `kw release` prints
them, and `kw release-notes <version>` gives them again later. A tag pushed with a workflow's
own `GITHUB_TOKEN` (a release tool running in Actions, say) starts no other workflow: push it
with a personal or app token, or run `kw tagged --tag <tag> --sha <commit>` from that workflow.

### `stack`

What the repository is built with: `languages`, `frameworks`, `databases` (lists),
`packageManager` and `cloud`. The architecture, infrastructure and test skills read it; nothing
is enforced.

### `context`

Existing documents the skills read before they write: `overview`, `architecture`,
`requirements`, `design` and `other`, each a list of paths from the repository root. `kw adopt`
fills it from what it finds. `design` is the design system (a style guide, components, the
brand): `/kw:design` follows it, and the engineer builds to it.

An item's own design is `docs/sdlc/work/<id>/design.md`, with its images in
`docs/sdlc/work/<id>/design/`, beside the item's validation report. `/kw:design` writes it and
opens its pull request with a line `Design: #<id>`, which `kw pr-validate` checks: the item is in
`design`, the document has every section of the `design` type, and someone other than its author
approved it. `design-complete` waits until it is merged.

### `standards`

Where `/kw:propose-architecture` and `/kw:request-infrastructure` read the organization's
standards, per domain (`architecture`, `devops`):

- `github:<owner>/<repo>`, or `github:<owner>/<repo>@<ref>` for a branch or tag;
- a folder, relative to the repository root or absolute.

Either holds `.claude/options.md`, `.claude/instructions.md` and optionally
`.claude/template.md`. A configured source replaces the [Kworum defaults](../standards/) whole.
`kw standards <domain>` shows what the skills will read.

### `exports`

Files Kworum keeps up to date from the tracker.

| Setting | Default | |
|---|---|---|
| `roadmap.path` | none | A roadmap JSON file whose items link to work items; `kw export roadmap` updates their progress, and CI proposes the change in a pull request |
| `roadmap.doneWhen` | `released` | When a work item counts as done: `released`, or `uat-passed` |
| `dashboard` | none | The dashboard kept as a markdown file on a branch of its own, replaced by the daily sweep. `dashboard: {}` uses the defaults below ([ADR-015](decisions/ADR-015-digest-and-dashboard.md)) |
| `dashboard.branch` | `kworum/dashboard` | The branch. It holds only the dashboard file, in one commit, so the default branch is never touched |
| `dashboard.path` | `index.md` | The file on that branch |
| `dashboard.days` | `30` | The period it covers |

The daily sweep writes the dashboard to the workflow run's summary page whether or not this is
set. To serve the branch as a site, choose it in the repository's Settings → Pages ("Deploy from
a branch"). The dashboard names items and people, so check who can see the site, which may be
public even when the repository is private.

## A product in several repositories

A product built in several code repositories (a web front end, an API, a mobile app) is planned,
tracked and released as one ([ADR-014](decisions/ADR-014-several-repositories.md)). One
repository is the product's **home**. Its `.kworum/` holds what every repository shares: the
tracker, roles, policy, project board, standards, the workflow (`gates.yml`) and the document
types (`documents.yml`). Its initiative documents are there too. Its `repositories` lists the
product's other code repositories:

```yaml
# .kworum/config.yml in the home, my-org/shop: a whole configuration, as above, and
repositories:
  - github:my-org/shop-api
  - github:my-org/shop-mobile
```

Each code repository's `.kworum/config.yml` names the home with `extends`, and holds only its own
settings:

```yaml
# .kworum/config.yml in my-org/shop-api
version: 1
extends: github:my-org/shop
repo:
  backend: github
  github: { owner: my-org, repo: shop-api }
stack: { languages: [Go], databases: [PostgreSQL] }
environments: { test: api-staging, production: api-production }
```

| Setting | |
|---|---|
| `extends` | The home: `github:<owner>/<repo>`, with `@<ref>` to read a branch other than its default, or a folder, relative to this repository or absolute |
| `repo` | Required. It names this repository |
| `stack`, `context`, `exports` | This repository's own. The home's do not apply here |
| `environments`, `release` | The home's, with the settings here over them |
| `policy.prValidate` | The home's, unless set here |
| Anything else | Refused, and so is a `gates.yml` or `documents.yml` here: they are the home's, so that an item moves by the same rules whichever repository moves it. The refusal names the setting to move to the home |

The home's `repositories` are written in the same way: `github:<owner>/<repo>`, or a folder
relative to the home. A home cannot itself extend another. Every run in a code repository reads
the home's files from its default branch, so a change merged there applies to every repository
on its next run.

Across the product:

- A code repository's pull request names its items by their full reference, `Closes
  my-org/shop#12`, which GitHub also closes on merge. `/kw:dev-complete` writes it. A bare `#12`
  there is the code repository's own issue, and `kw pr-validate` says what to write instead.
- A pull request outside the home is shown with its repository (`my-org/shop-api#5`), and
  `kw review my-org/shop-api#5` reads it from any of the product's repositories.
- An item's pull requests are looked up in every repository: in its views, the review queue, the
  audit and the roadmap. A stage document is read from the first repository that has it on its
  default branch: the one `kw` runs in, then the home, then the others.
- An item with changes in several repositories is released by the deployment or tag that ships
  the last of them, in that release's version. Each repository that ships its change first notes
  it on the item, with the changes still to ship.
- Each repository's workflow does its own part. A code repository's validates its pull requests
  and acts on its merges, deployments and tags. The home's does the rest, once for the product:
  triage, comment commands, the gate check, reminders, the digest, the dashboard and the project
  board.

To add a code repository:

1. Run `kw adopt --extends github:my-org/shop` in it. It opens a pull request with the code
   repository's configuration and workflow.
2. In the home, add `github:my-org/shop-api` under `repositories`, in a pull request there.
3. Store a token in the `KWORUM_TOKEN` secret of every repository of the product, the home's
   included. A workflow's own token reaches only its own repository, and the generated workflow
   passes this one to the action as `product-token`. It needs, on every repository of the
   product, read access to contents and pull requests, and on the home, read and write access to
   issues. A fine-grained token or a GitHub App's token can be limited to the product's
   repositories. Without it, a run that needs another repository fails and says so. From a
   terminal, `kw` uses your own sign-in.
4. Run `kw doctor` in it. It checks that the home can be read and lists this repository, and that
   the product's other repositories are on the SDLC.

## `.kworum/gates.yml`

The workflow as data: the states, where each type of item starts, and the transitions between
states. Start from a copy of [config/gates.yml](../config/gates.yml); its header documents every
owner rule and precondition. A repository's file replaces the default whole, and is checked the
same way: unknown states, roles, flags or owner rules are refused, and every transition needs
roles or `system: true`.

| Part | |
|---|---|
| `version` | `1` |
| `states` | Each state's gate (shown to people) and whether it is terminal |
| `creation` | Per item type: its first state, who may create it, what it needs (`criteria-or-dod`, `has-parent`), its owner, and whether it blocks its parent (`blocksParent`) |
| `transitions` | Each one's `name`, `from` states, `to` state, `roles` (or `system: true` with a `trigger`), `types`, `requires` (preconditions), flags it adds or removes, the `owner` after it, `selfApproval`, and the `queue` label people see in `kw next` |

The skills and the default documents name the default transitions (`accept`, `test-pass`, …).
Rename one and the skills that use it stop working: add states and transitions rather than
renaming.

## `.kworum/documents.yml`

Stage document types, each with a `title` and the `sections` it must have as `## ` headings.
The defaults are in [config/documents.yml](../config/documents.yml). A repository's file adds
types, or replaces a default type of the same name:

```yaml
architecture-proposal:
  title: Architecture Proposal
  sections: [Context, Decisions, Components, Data, Security, Observability, Compliance, Risks, Open Questions]
```

`kw lint <file> --type <type>` checks a document against its type.

## Versions and migrations

`version` in `.kworum/config.yml` changes only when a release would read an existing file
differently. Settings are added without a new version: a `kw` older than a setting ignores it, and
`kw doctor` names settings it does not know (a typo, or a setting from a newer `kw`).

When a `kw` meets a newer version than it reads, it stops and says to update `kw`. When a
release raises the version, it still reads the version before, and the steps from one to the
next are listed here. `kw adopt --force` applies them in a pull request.

| Version | Since | Changes |
|---|---|---|
| 1 | 0.1.0 | The first version. A file written before `version` existed is version 1 as it is; `kw adopt --force` adds the line |
