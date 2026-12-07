# Changelog

What changed in each release of Kworum SDLC: the `kw` CLI, the `sdlc` MCP server, the Claude
Code plugin and the GitHub Action, released together as the tag `v<version>`. How to upgrade is in
[getting started](docs/getting-started.md#upgrading); how a release is made, in
[releasing](docs/releasing.md).

## Unreleased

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
