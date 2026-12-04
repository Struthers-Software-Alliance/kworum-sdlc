# ADR-006: Testing and UAT: test runs, defects that block, and role-aware queues

**Status:** accepted (2026-12-03)

## Context

Phase 3 hands merged work to a tester, then to the product owner for UAT. The gate model
(plan §5) already says what must hold:

- `testing → uat` (*test pass*): every manual test step has a result, and evidence is attached.
- *Test fail*: a defect is created, linked to its parent and assigned to the parent's engineer
  in `development`. The parent is flagged `blocked` until the defect reaches `testing` again.
- The product owner's queue shows items sent back with `needs-clarification` first.
- Everyone needs a "what should I do now" view, by role.

Until now, nothing recorded a test result, `test-pass` checked only `not-blocked`, and nothing
blocked or unblocked a parent. Three things need deciding: where test results live and how the
gate reads them, how a defect blocks its parent, and how queues are found for a person.

## Decision

1. **A test run is a comment on the item.** `recordTestRun` writes a run as a comment: a table
   people read (each step's result, what was observed, evidence links), and the same run as
   JSON in an HTML comment that the gates read back. The comment's author and time are what
   count, not what the JSON claims. A run is recorded only while the item is in `testing` or
   `uat`, by someone with an SDLC role; each step needs what was observed (the actual result).
   Evidence is a list of links or paths: screenshots, recordings, logs.
2. **`test-pass` requires `test-run-passed`.** Since the item last entered `testing`, the most
   recent run must have a `pass` for every step of the **Manual Test Script** in the item's
   merged validation report (`docs/sdlc/work/<id>/validation-report.md`, found through the
   item's references, ADR-005). The steps are the rows of that section's table whose first
   cell is a number. A run from before the item last entered testing does not count, so work
   that went back for rework is tested again.
3. **Defects block their parent, declared in the gate rules.** The `defect` creation rule
   carries `blocksParent: { flag: blocked, until: testing }`. Creating a defect flags its
   unfinished parent and says so on the parent. After any transition, if the moved item has a
   `blocksParent` rule and has reached `until` (or a terminal state), and so has every other
   child of its type, the parent's flag is cleared and that too is said on the parent. The
   parent's state does not change: it stays in `testing` (or `uat`) with its tester (or
   product owner), who tests it again once unblocked.
4. **Queues are declared, and `next` is built from them.** A transition marked
   `queue: <label>` in `gates.yml` is a queue (`Ready to accept`, `Ready to test`,
   `Waiting for UAT`, `To refine and mark ready`, …). `next` shows a person each queue their
   roles can act on, with the items they own or nobody owns, then their other unfinished
   items with the transitions they could perform. In any queue, items carrying a flag that the
   transition clears come first (sent back for clarification, for `mark-ready`), and items that
   already carry every flag it adds without changing state are left out (UAT already passed).

## Consequences

- Test results stay in the tracker, next to the item, with no files to commit after the merge.
  Uploading screenshots into the tracker itself is not possible through its API, so evidence
  is a link or a path. The `functional-tester` subagent saves its screenshots where the tester
  can attach them.
- A defect found in UAT blocks `uat-pass` the same way, since `uat-pass` requires `not-blocked`.
- A parent flagged `blocked` by hand is unblocked too when its last defect reaches testing:
  the flag does not record why it was set. The comment on the parent says what cleared it.
- A tracker whose child list lags its writes (GitHub's search does; its sub-issue list does
  not) could miss a just-created sibling. The sibling's own state is read fresh.
- Queue labels live in `gates.yml`, so a team that adds a stage gets its queue in `next`
  without code.
