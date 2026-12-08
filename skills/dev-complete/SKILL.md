---
name: dev-complete
description: Engineer. Finish a built work item. It runs the code-reviewer, checks that every acceptance criterion has a passing test, validates the behaviour where it can, has the doc-writer update the documentation, then writes the validation report with the manual test script, opens the pull request and submits the item for review. It stops on anything that blocks. Use when an engineer says the work is done, or asks to finish, validate or open the pull request for a work item.
---

# Validate a work item and open its pull request

This skill checks the work in a fixed order and **stops at the first blocker**:

1. code review;
2. tests for each criterion;
3. functional validation;
4. documentation.

Only then does it open the pull request. The pull request carries the **validation report**:
how each criterion was checked, with evidence. It also carries the **manual test script** the
tester runs once it is merged.

Use only the `kw_*` tools for work items. Use git for branches and commits. Obey the
repository's `CLAUDE.md`. Never claim a check you did not run: write what was not done, and why.

## 0. Preconditions

1. `kw_whoami`. The user needs the **engineer** role.
2. Find the item from the current branch's work plan: `docs/sdlc/work/<id>/plan.md`. If it
   isn't there, ask which item. Then call `kw_get_work_item`.
3. Check the item:
   - it must be in **`development`** and owned by the user. If it is in `review`, the pull
     request already exists: see step 9.
   - its plan's test plan must be approved. If not, point to `/dev-work` and stop.
4. Check the working tree: everything is committed. Then bring the branch up to date: merge the
   default branch in, and resolve any conflicts with the engineer.
5. **Resume:** if `docs/sdlc/work/<id>/validation-report.md` exists, check what changed since
   its last commit (`git diff <that commit>..HEAD -- . ':!docs/sdlc'`), apart from that merge.
   - Nothing changed: the validation still stands. Continue at step 7.
   - Something changed: run from step 1 again, and update the report.

## 1. Code review

Find where the branch starts: `git merge-base <default branch> HEAD`. Then run the
**code-reviewer** subagent with:

- the item's ref and criteria (or Definition of Done);
- the work plan's path;
- the base commit.

It returns findings ranked `blocker`, `should-fix` or `nit`, and how well the change covers each
criterion.

Run it every time, even when the change is small or you have already seen a problem in it. It
reads the change apart from the work that built it, which is how it catches what the builder
missed. Your own reading does not replace it; add what you found to its findings.

- Fix every **blocker**. Then run the reviewer again on the new commits. Stop after two rounds
  if blockers remain: report them to the engineer.
- For each **should-fix**, fix it, or record under `Discrepancies and Decisions` why it stays.
- Leave **nits** to the engineer.

## 2. Tests for each criterion

1. Run the repository's full test suite, using the command in `CLAUDE.md`, the README or the
   build configuration. Any failure stops here.
2. Map each criterion to the tests that cover it, by name, from the work plan. Every criterion
   needs at least one passing automated test. Otherwise the plan must give the reason the manual
   script covers it instead.
3. Find each test in the code and check that it asserts what the criterion says. A test that
   would still pass if the behaviour were missing does not count.

Record the command, the totals, and the test per criterion.

## 3. Functional validation

Exercise the change the way a user or caller would, where the repository allows it:

- run the application, or the command line, or call the API;
- drive a browser, if a browser tool is available and the change has a user interface;
- query the data store, if the change writes data.

For each criterion you exercised, record what you did and what you saw: the command and its
output, the response, or a screenshot saved under `docs/sdlc/work/<id>/evidence/`.

Where this is not possible (no runnable environment, an external service, credentials you do not
have), say so per criterion. The tester's manual script covers it then. A behaviour that does not
match its criterion is a blocker: go back to `/dev-work`.

## 4. Documentation

Run the **doc-writer** subagent with:

- the item's ref and criteria;
- the base commit;
- the work plan's path.

It updates the documentation the change affects (user guides, the README, API or configuration
references, the changelog if the repository keeps one), and nothing else. Review its edits,
then commit them (`<ref>: documentation`).

Run it even when the update looks like one paragraph you could write yourself. It looks for
every document the change affects, not only the obvious one, and writes in each one's style.

Then propose **learnings** for the repository's `CLAUDE.md`: what this item taught that the
next engineer, or agent, would otherwise learn the hard way. Look at what went wrong or took
longest (review findings, failed tests, rework, surprises in the work plan's notes). A good
learning is a short rule with its reason, specific to this repository ("Run X before Y: Z
caches the build"), not a general principle, and not already in `CLAUDE.md`. Propose at most
three, or none. Show them; the engineer approves, edits or drops each one. Commit the approved
ones (`<ref>: CLAUDE.md learnings`), so they are reviewed with the pull request.

## 5. Update the manual test script

Bring the work plan's manual test script in line with what was built: real screen names, real
messages, the setup data the tester needs. The tester runs it as written, so every expected
result must be something they can see.

## 6. Write the validation report

Write `docs/sdlc/work/<id>/validation-report.md` from
[report-template.md](report-template.md), in this skill's base directory, not the repository. Its
sections are:

- **Summary:** what changed, for whom.
- **Acceptance Criteria:** one row per criterion, with the method (automated, functional,
  manual), the result and the evidence.
- **Automated Tests:** the command, the totals, and the tests added or changed.
- **Functional Validation:** what was exercised and what was seen, and what was not, and why.
- **Manual Test Script:** the final script from the work plan.
- **Code Review:** the findings and what was done about each one.
- **Documentation:** what was updated.
- **Discrepancies and Decisions:** every place the work differs from the item as written, and
  the decisions taken while building. Write "None." only if there are none.

Then:

1. `kw_lint_document` with `type: "validation-report"` and the file's `path`. Fix every
   error.
2. Mark the work plan's `Progress` done. Commit (`<ref>: validation report`) and push.

## 7. Open the pull request

`kw_open_pull_request` with:

- the item's `branch`;
- title `<ref>: <title>`;
- a `body` with:
  - the report's Summary and its Acceptance Criteria table;
  - a link to the full report (`docs/sdlc/work/<id>/validation-report.md`);
  - the open discrepancies;
- `closes: [<ref>]`;
- `reviewerRoles: ["engineer"]`. The author is left out.

Where the repository runs the SDLC's pull request check (`pr-validate`), it passes once the item is
accepted, the report is complete, and an engineer other than the author approves (with
`/kw:pr-review`).

## 8. Submit for review

1. `kw_check_transition` with `submit-for-review`. Relay any refusal verbatim. For example,
   a pull request the tracker does not yet see as linked: wait a moment, then try again.
2. `kw_transition` with `submit-for-review`, with a comment linking the pull request and the
   report.

## 9. Report, and after review

Report:

- the pull request and its reviewers;
- the result for each criterion;
- anything left for the engineer: open should-fix findings, nits, follow-ups from the plan.

Next:

- **Reviewers ask for changes:** small fixes go on the same branch while the item stays in
  `review`. Then update the report and push. If the change needs replanning, use
  `kw_transition` with `rework`, then `/dev-work`, then this skill again.
- **The pull request is merged:** the item moves to `testing` and goes to the tester. CI runs
  `kw sync` for this, or anyone can run it by hand. The tester runs the manual test script.
