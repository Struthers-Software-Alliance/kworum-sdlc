# ADR-005: A work item's plan and validation report are files in the repository

**Status:** accepted (2026-12-03)

## Context

The engineers' skills (`dev-work`, `dev-complete`) produce three things per work item:

- a **test plan**, approved by the engineer before any code;
- a **work plan**, the context that lets someone resume the work in a later session or on
  another machine;
- a **validation report**, which carries the **manual test script** the tester runs after the
  merge.

Each needs a home. Candidates were:

- the tracker (comments, or the item's body);
- the pull request's body;
- a local, ignored file;
- files committed on the item's branch.

## Decision

1. **Files on the item's branch, in `docs/sdlc/work/<id>/`.** The id is the item's number
   without a prefix. The folder holds:
   - `plan.md`: criteria, test plan with manual test script, implementation plan, decisions,
     follow-ups, progress;
   - `validation-report.md`: the `validation-report` document type;
   - `evidence/`, if there is any.

   They are reviewed with the code and merged with it, so the default branch keeps a record of
   how each item was checked.
2. **The folder is added to the item's references** once the test plan is approved. That is how
   the tester's queue (Phase 3) finds the manual test script. It is also how a
   `document:validation-report` check would find the report, the same way initiatives find their
   stage documents ([ADR-003](ADR-003-initiative-planning-gates.md)).
3. **Approval of the test plan is a comment on the work item.** It names who approved it, the
   file and the branch. The commit that marks the plan approved is the evidence in the
   repository. No new gate: the guard already refuses code for an item nobody has accepted, and
   test-first is the skill's discipline, checked in review.
4. **The pull request's body summarises the report** (summary, criteria table, open
   discrepancies) and links the full file. It does not duplicate the file, so the two cannot
   drift.
5. **The subagents are narrow:**
   - `test-planner` and `code-reviewer` are read-only and report;
   - `doc-writer` edits documentation only;
   - the skill applies their output, and the engineer decides.

## Consequences

- `docs/sdlc/work/` grows by one small folder per item. Teams that do not want the history can
  delete merged folders: nothing reads them after testing and UAT.
- A work plan that is wrong is visible in review, not hidden in a session.
- The validation report is linted (`kworum_lint_document`) before the pull request opens.
  Phase 4's `pr-validate` can lint it again on the server.
- The skills' references to tools, transitions, subagents and templates are checked by a test
  (`packages/mcp-server/test/plugin-content.test.ts`), since prompts are otherwise untested.
