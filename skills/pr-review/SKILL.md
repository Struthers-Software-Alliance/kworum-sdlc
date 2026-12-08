---
name: pr-review
description: Reviewer. Review someone else's pull request before it merges - its validation checks, the change against the work item's acceptance criteria, the validation report's evidence and manual test script, with the code-reviewer - then draft the review for the reviewer to approve, request changes or comment. It never merges. With no number, lists the pull requests waiting for the user's review. Use when someone asks to review a pull request, what is waiting for their review, or to approve or request changes.
---

# Review a pull request

A pull request delivers accepted work with its validation report. Before it merges, someone
other than its author checks that the change does what the work item asks, that the report's
evidence is true, and that the tester can run its manual test script. That review is the
independent approval the SDLC's pull request check (`pr-validate`) requires.

This skill prepares the review. **The reviewer decides the verdict**, and a person merges.

Use only the `kw_*` tools for work items and pull requests, and git to read the change. Obey the
repository's `CLAUDE.md`. Never commit or push to the author's branch, never merge, and never
claim a check you did not run.

## 0. Preconditions

1. `kw_whoami`. The user needs an SDLC role.
2. Pick the pull request:
   - a number was given: use it;
   - otherwise `kw_review_queue`: the open pull requests delivering work in `review` that wait for
     the user. Show them as a table (pull request, title, author, work item) and ask which one.
     If there are none, say so and stop.
3. `kw_pull_request` with the number. Stop if:
   - its author is the user: someone else reviews it;
   - it is not open: there is nothing to review.

## 1. What the pull request claims

1. Show `validation`, `kw_pull_request`'s run of pr-validate on the pull request's own files.
   Every failing check except the independent approval is a **blocker**: the review cannot
   approve until it passes.
2. For each work item it closes, `kw_get_work_item`: its acceptance criteria (or Definition of
   Done), and `kw_comments` for decisions taken since it was written.
3. If `validation.kind` is `stage-document` (a planning document, not delivered work), review
   the document instead: `kw_lint_document` with its type, then its content against what the
   planning skill and the standards require (`kw_standards` for an architecture proposal or an
   infrastructure request: "What the architect checks" or "What DevOps checks"). Then go to
   step 5.
4. If `validation.kind` is `design` (an item's design, `docs/sdlc/work/<id>/design.md`),
   review the design: every acceptance criterion is met by a screen or state, each screen has its
   wording and behaviour, the states and errors are covered, it follows the design system under
   `context.design`, and, for an engineer, it can be built. Then go to step 5.

## 2. Get the change, without touching the user's work

```sh
git fetch origin <base> <branch>
git merge-base origin/<base> origin/<branch>     # the base commit
```

The change is `git diff <base commit>...origin/<branch>`. Read files at the head with
`git show origin/<branch>:<path>`: do not check the branch out over the user's working tree.
Running the tests needs a separate worktree:

```sh
git worktree add --detach <a temporary folder> origin/<branch>
```

Remove it at the end (`git worktree remove`).

Read, from the head:

- the validation report: `docs/sdlc/work/<id>/validation-report.md`, or where the item's
  references point;
- the work plan: `docs/sdlc/work/<id>/plan.md`, if there is one.

## 3. Code review

Run the **code-reviewer** subagent with:

- the work item's ref and criteria (or Definition of Done);
- the work plan's path;
- the base commit;
- the head: `origin/<branch>`.

It returns how each criterion is covered, and findings ranked `blocker`, `should-fix` or `nit`
with their file and line.

## 4. Check the report against the change

The report is the author's claim; check it.

1. **Each criterion's evidence.** The tests it names exist in the change and assert what the
   criterion says. A test that would pass with the behaviour missing does not count. The
   functional evidence it cites (output, screenshots under `evidence/`) matches the criterion.
2. **The automated tests.** If the repository's CI ran on the pull request, its result stands.
   Otherwise run the suite in the worktree, with the command in `CLAUDE.md` or
   `.claude/testing.md`, and record the totals.
3. **The manual test script.** A tester runs it as written: every step has a concrete action,
   any setup data it needs, and an expected result they can see. Vague steps are a should-fix;
   a criterion no step and no test covers is a blocker.
4. **Discrepancies and Decisions.** Each one is acceptable, or the product owner must decide
   it: then it is a blocker, and say who decides.
5. **Documentation.** Behaviour users or callers see changed, and the documentation it affects
   changed with it.
6. **The design.** If the item has one (`docs/sdlc/work/<id>/design.md`), the screens, wording
   and states the change shows match it, or the report's Discrepancies and Decisions explain
   why not.

## 5. Draft the review

Propose a verdict:

- **request-changes** if there is any blocker, or a failing pr-validate check;
- **approve** if there are none. List the should-fix findings and nits for the author; they do
  not hold the work up unless the reviewer says so;
- **comment** when the reviewer wants to note something without deciding.

Then the body:

```markdown
### Checked
- Criteria: AC-1 … (how each was checked)
- Tests: <CI result, or the command and totals run here>
- Manual test script: <steps read; runnable or not>

### Findings
| # | Severity | File:line | Problem | Fix |
|---|---|---|---|---|

### Before approval
- … (the blockers, or "Nothing.")

Reviewed at `<short head commit>`.
```

Show the verdict and the body. **The reviewer approves, edits or changes the verdict.** Never
submit what they have not seen.

## 6. Submit

`kw_review_pull_request` with the number, the verdict and the body. Relay a refusal verbatim:
for example, approval is refused while pr-validate's other checks fail.

## 7. Report, and what happens next

Report the verdict, the findings by severity, and the pull request's link. Remove any worktree
you added.

- **Approved:** a person merges it; the SDLC does not. Once merged, the work item moves to
  `testing` and goes to the tester.
- **Changes requested:** the author fixes them on the same branch and updates the report
  (`/kw:dev-complete`). Review again with this skill. Start from the earlier review's commit
  (`git diff <reviewed commit>..origin/<branch>`) and its findings, then check the rest still
  holds.
