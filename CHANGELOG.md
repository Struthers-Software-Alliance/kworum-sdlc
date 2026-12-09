# Changelog

What changed in each release of Kworum SDLC: the `kw` CLI, the `sdlc` MCP server, the Claude
Code plugin and the GitHub Action, released together as the tag `v<version>`. How to upgrade is in
[getting started](docs/getting-started.md#upgrading); how a release is made, in
[releasing](docs/releasing.md).

## Unreleased

## 0.4.0

**Upgrading from 0.3:** update the CLI and the plugin with the install commands in
[getting started](docs/getting-started.md#1-install-2-minutes), as `kw install` is new in this
release (it does this from now on), then restart Claude Code. In each repository, run
`kw adopt --force` and merge the pull request it opens: the workflow moves to this release's
action and passes it the secrets for the digest, the project board and several repositories.
Each of those stays off until you set it (`policy.digest`, `tracker.github.project`,
`repositories`) and add its secret. A repository with its own `.kworum/gates.yml` keeps its
`design-complete` rule until it adds `requires: [document:design]`.

- **Daily digest** ([ADR-015](docs/decisions/ADR-015-digest-and-dashboard.md)): with
  `policy.digest: { chat: slack }` (or `teams`), the daily sweep posts one message to the team's
  chat. For each person in an SDLC role, it lists the items waiting in their queues and the items
  they own that need attention (past a nudge limit). `mentions` maps logins to chat members, so
  people are notified. The webhook URL is the repository secret `KWORUM_DIGEST_WEBHOOK`.
  `kw digest [--dry-run]` gives the same digest from a terminal.
- **The dashboard is published**: the daily sweep writes it to the workflow run's summary page.
  With `exports.dashboard`, it also keeps the dashboard as a file on its own branch
  (`kworum/dashboard`) for GitHub Pages to serve. `kw export dashboard` prints it.
- **Project board sync** ([ADR-016](docs/decisions/ADR-016-project-board.md)): with
  `tracker.github.project: { number: 3 }`, the workflow keeps a GitHub project in step. Open
  items are added, and the `SDLC state` and `SDLC priority` fields are set from each item.
  Those fields are created if missing; a team can name its own fields and options instead. The
  owner is the assignee, already on the board. It needs a token that can use Projects, in the
  secret `KWORUM_PROJECT_TOKEN`. `kw project sync [<ref>] [--dry-run]` runs it from a terminal.
- **Forecasts** ([ADR-017](docs/decisions/ADR-017-forecasts-and-wip-limits.md)): when each open
  initiative will be done, as the dates its remaining work is finished by with 50%, 85% and 95%
  likelihood. They come from the items the team finished each week over the last 12 weeks, by
  Monte Carlo simulation, with no estimates. `kw forecast [<ref>] [--weeks n]`, the
  `kw_forecast` tool, and a new Forecasts section of the dashboard.
- **Work-in-progress limits**: `policy.wip: { states: { development: 6 }, person: 3 }`. A state or
  person over a limit is listed on the dashboard, and the item that went over it gets a
  reminder with the daily nudges and in the digest. Nothing is refused.
- **`kw install`** checks Node, git and the GitHub CLI (signed in, and able to read the Kworum
  releases), says how to put right anything missing, then installs or updates the `kw` CLI and
  the Claude Code plugin to the latest release. `--check` only says what it would change.
- **`kw demo`** makes a folder to try the whole lifecycle in, with no hosted repository: the
  memory backend, and six weeks of a small team's history made through the real gates. An item
  waits in every state, and you are in every role. `kw demo merge <number>` merges a pull
  request there once pr-validate passes. The memory backend's user can now be set in the
  config (`tracker.memory.user`; `KWORUM_USER` still overrides it).
- **[Your first ten minutes](docs/first-ten-minutes.md)**: a page for someone joining a team that
  uses Kworum, with the `claude plugin …` commands for editors where `/plugin` is not available.
- **`kw audit --from <date> [--to <date>]`**, a compliance export: each change released in the
  period, traced to its requirement and criteria, who accepted it, its pull requests and their
  approvals, its validation report, its test runs, its UAT sign-off, and regressions reported
  since. Exceptions are listed first: no merged pull request, a merge with no approval from
  someone other than its author, a missing or incomplete report, testing passed with no test
  run or after a failing one, an expedited change, and every warning in its audit trail.
  `--json` gives the same as data.
- **Regressions**: a bug can link to the released item whose behaviour it breaks
  (`regression-of`; the item shows `regressed-by`). Only a bug can be a regression, and only of
  released work: a problem found before release is a defect under its item. Set it when filing
  (`/kw:create-work-item`, `kw_create_work_item`'s `regressionOf`) or later with the new
  `kw link <ref> <kind> <ref>`. The dashboard counts the regressions among the bugs.
- **Design** (`/kw:design`): a designer or the product owner designs an item the product owner
  sent to `design`, as `docs/sdlc/work/<id>/design.md` (flow, screens, states and errors,
  accessibility, open questions) with its images in `design/` beside it, reviewed in a pull
  request. A pull request whose body has `Design: #<id>` is checked by pr-validate: the item is
  in `design`, the document is complete, and someone other than its author approved it. The
  build, review and UAT skills read the design, and check the change against it.
- **`context.design`** lists the design system (style guide, components, brand) for the design
  and build skills to follow. `kw adopt` finds such documents.
- **`design-complete` now needs the item's design merged** (`requires: document:design`). A
  repository with its own `.kworum/gates.yml` keeps its rule until it adds this.
- An item's single owner is now said plainly in the docs: pairing is not modelled, and one of
  the pair owns the item.
- A tester who filed a defect is no longer warned about separation of duties when they test its
  fix: the engineer fixed it, not them.
- A recorded test run now carries the service's time, like every other record (it took the
  computer's clock).
- The skills that write a document from a template of their own (the work plan, the validation
  report, the design, the backlog plan and the planning documents) now say the template is in
  the skill's folder. Claude looked for it in the repository first, then searched the whole disk.
- The quality-validator no longer asks to revise a sound criterion. It treated an outcome that
  something does not happen ("then no email is sent") as hard to observe. It also blamed a
  criterion for a term whose value is another criterion's open question.
- The quality-validator's rewrite of a criterion it has a question about puts a placeholder
  where the missing fact goes (`<N hours>`). It sometimes wrote a value and asked the product
  owner for it in the same rewrite.
- The test-planner's manual steps have the tester set a time or trigger a job ("run the job"),
  not wait for it ("let the scheduler run on its normal cycle").
- `/kw:dev-complete` now always runs the code-reviewer and the doc-writer. When a change looked
  small, or Claude had already spotted a problem in it, it sometimes reviewed the change, or
  wrote the documentation, itself.
- **A product in several code repositories**
  ([ADR-014](docs/decisions/ADR-014-several-repositories.md)): one repository, the product's
  home, holds the configuration they all share (tracker, roles, policy, workflow, document
  types), and lists the others under `repositories`. Each other repository extends it
  (`extends: github:my-org/shop`) and holds only its own settings (`repo`, `stack`, `context`,
  `exports`, and its own `environments`, `release` and `policy.prValidate` if they differ). A
  setting that is the home's is refused there, and the refusal says where it goes.
  - Every run reads the home's settings, so a change merged there applies to every repository.
  - A code repository's pull request closes the home's item by its full reference
    (`Closes my-org/shop#12`), and is shown with its repository (`my-org/shop-api#5`). An
    item's pull requests are found in every repository: in its views, the review queue, the
    merge sweep, the audit and the roadmap.
  - An item with changes in several repositories is released by the deployment or tag that
    ships the last of them. The repositories that ship first note it on the item.
  - `kw adopt --extends <home>` puts a repository on the SDLC as one of the product's code
    repositories. Its workflow runs only that repository's part; the home's runs the rest.
  - `kw doctor` in a code repository checks that it can read the home, that the home lists it,
    and that the product's other repositories are on the SDLC.
  - The other repositories are reached with a token stored in the `KWORUM_TOKEN` secret. The
    workflow passes it to the action's new `product-token` input.
- `kw review` and `kw_pull_request` take a pull request in another of the product's
  repositories as `<repo>#<number>`.
- With the work items in a different repository from the code (`repo.github` apart from
  `tracker.github`), a pull request's `Closes #12` was read as the code repository's issue 12,
  and an item's pull requests were not found. Pull requests there now close the item by its full
  reference (`Closes my-org/shop#12`), which `kw_open_pull_request` writes.

## 0.3.0

**Upgrading from 0.2:** update the CLI and the plugin
([getting started](docs/getting-started.md#upgrading)), then in each repository run
`kw adopt --force` and merge the pull request it opens: the workflow gains the triggers for
comment commands, triage and releasing by tag, and the issue forms. Then run `kw bootstrap`
to create the new labels (`severity:*`, `expedited`). Lanes are settings: until you set them,
work flows through testing and UAT as before.

- **One place to start**: `/kw:next` ends with the one thing to do next and offers to run its
  skill (or, for a step that is a transition, to check and make it). It also lists the
  initiatives whose next planning step is yours.
- **Guided planning**: `/kw:plan` shows where an initiative's planning stands (Initiative
  Summary, Architecture Proposal, backlog, foundation tasks, Infrastructure Request, closing
  it): done, in review on its branch, or to take now, by whom and with which skill. It runs the
  next step with you and comes back for the one after. `kw plan [<ref>]` and `kw_plan_status`
  give the same view.
- **Lanes as settings** ([ADR-013](docs/decisions/ADR-013-lanes.md)):
  `policy.testing.automated: [bug, …]` moves merged work of those types with a complete
  validation report straight to UAT; `policy.uat.skip: [bug, …]` marks those types `uat-passed`
  as they enter UAT, so they wait only for the release. Both are taken by automation with an
  audit comment naming the setting; `gates.yml` is unchanged. A new rule trigger, `entered`,
  does it.
- **Batched UAT**: `kw transition --all uat-pass` (and `kw_transition_queue`, offered by
  `/kw:uat`) signs off every item in the queue with one comment, listing any the gates refuse.
  `--all` works for any queue's step.
- **Expedite** ([ADR-013](docs/decisions/ADR-013-lanes.md)): a bug hurting production now can
  be expedited by an engineer or the product owner, with a reason: when filing it
  (`kw_create_work_item` with `expedite`, offered by `/kw:create-work-item`), or later with
  `/kw expedite <why>`. It goes straight to development, owned by whoever expedited it, and on
  merge skips testing and UAT, waiting only for the release. It stays flagged `expedited`, and
  the dashboard lists it for review afterwards.
- **Severity** on bugs and defects: `critical`, `major` or `minor`, beside priority (a
  `severity:` label on GitHub). Queues order by priority, then severity. `kw bootstrap` creates
  the new labels (`severity:*`, `expedited`) with their colours.
- **Releases without deployments** ([ADR-012](docs/decisions/ADR-012-releases.md)): the new
  `release.trigger` setting says what releases work that passed UAT. `deployment` (the default
  with a production environment, and the behaviour so far), `tag` (a pushed tag matching
  `release.tags`, default `v*`, releases what the tagged commit includes), or `manual`
  (`kw release <version>` by a role in `release.roles`, default the product owner; the default
  without a production environment). Each release records its version on the item.
- **Release notes**: a version's features, bug fixes and other changes, each linked to its item.
  `kw release` prints them and `kw release-notes <version>` gives them again; with
  `release.trigger: tag` they are written into the tag's GitHub release, keeping any text
  already there. `kw_release` and `kw_release_notes` in Claude Code, and `/kw:uat` offers to
  release by hand.
- **To release by tag, run `kw adopt --force`**: it adds the tag `push` trigger to the workflow.
  The `release` rule's trigger is now `released`; `deployed-to-production` is still read.
- **Triage of incoming work**: an issue opened on the issue page, not with the SDLC tools, is
  recorded in `intake` for the product owner. The workflow thanks its author, asks for what is
  missing (acceptance criteria, or criteria that cannot be tested) and flags it
  `needs-clarification`, and names open items it may duplicate. The daily sweep catches any it
  missed in the last 7 days. `kw triage [<ref>] [--dry-run] [--days n] [--all]` does the same
  from a terminal; `--all` brings in issues from before the SDLC was adopted.
- **Issue forms**: `kw adopt` writes a feature form and a bug form
  (`.github/ISSUE_TEMPLATE/`). Triage turns their answers into the summary and acceptance
  criteria, and the form used sets the type. Forms a repository already has are kept.
- `/kw type bug` or `/kw type feature` (and `kw retype <ref> <bug|feature>`) corrects an item's
  type before work starts.
- **To use triage and the forms, run `kw adopt --force`**: it adds the `opened` trigger to the
  workflow, and the forms.
- **Comment commands** ([ADR-011](docs/decisions/ADR-011-comment-commands.md)): a comment on an
  issue that starts with `/kw` moves it on as the person who wrote it, through the same gates.
  `/kw help` lists what they can do; `/kw <transition>`, `/kw assign`, `/kw commit`, `/kw block`
  and `/kw unblock` do it. A refusal is answered on the issue. **To use it, run `kw adopt
  --force`**: it adds the `issue_comment` trigger and the `command` job to the workflow.
- `kw block <ref> --comment <why>` and `kw unblock <ref>`: the `blocked` flag set by hand, recorded
  so the gate check expects it. Unblocking is refused while an open defect holds the flag.
- Changes an automation account makes for a person are credited to that person, so owner rules
  and separation of duties see who acted.

## 0.2.1

- **The CLI installs from the release's package**, `kworum-sdlc-<version>.tgz`, with
  `gh release download` and `npm install -g` (getting started, step 1). Installing from git no
  longer works: npm 12 refuses it by default (`EALLOWGIT`), and npm 10 leaves a broken link.

## 0.2.0

The first release. Versions before it were never released: everyone ran the default branch.

**Upgrading from the default branch:** run `kw adopt --force` with this `kw` to pin the workflow's
action to `v0.2.0`, and update the plugin (`/plugin marketplace update kworum-sdlc`): until this
release, its version never changed, so Claude Code kept the copy it first installed.

- **Releases.** The CLI, the MCP server, the plugin and the action carry one version. `kw adopt`
  pins the workflow's action to the release of the `kw` that wrote it, so a repository's checks
  change only in a pull request; `kw doctor` warns about a workflow that runs the action from a
  branch, or from a release other than its own. `kw version` (or `--version`).
- **Planning:** initiative planning skills and gates; backlog plans in `docs/sdlc/`, reviewed in a
  pull request; standards for architecture and DevOps, infrastructure requests and foundation
  tasks.
- **The daily loop:** queues and `next`; accept with a committed done-by date; `dev-work`,
  `dev-complete` and the review queue; the `pr-review` skill and review tools; merge sync.
- **Testing and UAT:** test runs against the manual test script, defects that block their parent,
  the testing, UAT and product-owner queues.
- **Enforcement and visibility:** the gate guard hook; the gate check, which finds state changes
  made without the SDLC tools (ADR-007); `pr-validate` as a required check (ADR-008); deployment
  triggers (ADR-009); the dashboard; the roadmap export; stale-item nudges (ADR-010).
- **Setup:** `kw init`, `kw adopt` and `kw adopt --force`, `kw doctor`, configuration versions,
  and the adopter docs.
- **Quality:** evals for the quality-validator and test-planner agents and the `test-queue` and
  `dev-complete` skills.
