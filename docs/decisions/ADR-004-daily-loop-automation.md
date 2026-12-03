# ADR-004: Daily loop automation: queues, merge sync, roadmap export and the gate guard

**Status:** accepted (2026-12-03)

## Context

Phase 2 runs the engineers' daily loop on the pilot: accept ready work, build it test-first,
open a pull request with a validation report. Four things around the skills need deciding:

1. How a skill finds the work waiting for someone, with what is blocking each item, without
   one tool call per item.
2. What moves an item on when its pull request is merged. `merge` (review → testing) is a
   system transition: no person performs it.
3. How the pilot's `status.json`, which the product's own website reads, follows the issues.
   Its items are **roadmap entries** ("reminders"), coarser than backlog features, and the
   site's pages refer to them by id. Generating one entry per issue would break the site, and
   the earlier plan (pilot-formful.md §5) assumed exactly that.
4. How to stop an agent from going around the gates: committing to `main`, writing code for an
   item nobody accepted, merging its own pull request, or editing labels with `gh`.

## Decision

1. **A queue is a transition.** `queue(transition, {states})` lists the items in the
   transition's from-states and types, most urgent first (priority; then defects, bugs,
   features, tasks; then oldest), each evaluated for the current user and with mechanical
   criteria findings. `accept` from `ready` is the engineers' queue (`kworum_queue`,
   `kworum queue`). Phase 3's tester queue is `test-pass`, with no new code.
2. **Triggers are declared in the gate rules.** A system transition may name the backend event
   that performs it: `trigger: pull-request-merged` on `merge` and `merge-task`.
   `kworum sync --pr <n>` applies it to the items a merged pull request closes. Run without
   `--pr`, it sweeps every item still in a triggering state whose closing pull request has
   merged (missed events). Both are safe to repeat. The same mechanism will carry
   `deployed` (→ released) in Phase 4.
3. **A roadmap file is curated by people; Kworum derives its progress.** `exports.roadmap` in
   `.kworum/config.yml` names a JSON file of `phases[]` and `items[]`. Work items link to it
   through references: `roadmap:<item id>` on any work item, `roadmap-phase:<phase id>` on an
   initiative. `kworum export roadmap` updates only an item's `state` (planned / in-progress /
   done) and `pr`, a phase's `closed`, and `updated`. It never adds or removes items or phases,
   and never touches what nothing links to, so phases planned before the SDLC stay exactly as
   they are. `doneWhen: uat-passed` lets a team count UAT as done until production deploys are
   tracked. The file keeps its hand-written layout, so a change touches only the lines whose
   values change.
4. **A gate guard runs before every shell command in Claude Code** (a plugin `PreToolUse` hook
   on the Bash and PowerShell tools, `kworum hook pre-tool-use`). It refuses: commits on, and
   pushes to, the default branch; commits and pushes on a work item's branch unless the item is
   in development or review; `gh pr merge`; and `gh issue` / `gh label` writes when the tracker
   is GitHub. It lets through anything it cannot judge (no SDLC configuration, an unreadable
   item, `git -C`), and never fails the tool call.

## Consequences

- The guard is a guard rail for agents, not the enforcement point: a person at a terminal is
  not stopped. Server-side checks (`gate-check`, `pr-validate`) remain Phase 4.
- Roadmap entries and backlog items are linked by hand, in the backlog plan's References.
  `derive-backlog` proposes the links when the repository has a roadmap export.
- `status.json`'s own rules (every requirement covered, closed phases fully done) stay the
  pilot's tests. The exporter warns instead of writing a closed phase with unfinished items.
- In CI, `sync` and `export` run as a system actor and need no "who am I" call, so they work
  with the workflow's own token. Writing the updated roadmap file back is the CI action's job
  (it opens or updates a pull request; nothing is pushed to the default branch).
- `PullRequestInfo` gained `mergedAt`, to pick the pull request that finished an item.
