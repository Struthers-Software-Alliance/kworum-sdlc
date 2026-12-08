---
name: dev-work
description: Engineer. Start or resume building one accepted work item. It sets up the item's branch, has the test-planner write the test plan (automated tests per criterion and a manual test script) for the engineer to approve before any code, then writes the tests first and builds the item, keeping a work plan file in the repository so the work can be resumed. Use when an engineer asks to start, build, implement, work on or continue a work item.
---

# Build a work item, tests first

The engineer approves the **test plan before any code is written**. The plan lives in a file
committed on the item's branch, so anyone (or a later session) can pick the work up where it
stopped. When the item is built, `/dev-complete` validates it and opens the pull request.

Use only the `kw_*` tools for work items. Use git for branches and commits. Obey the
repository's `CLAUDE.md`. Its rules on tests, style and commits win over this skill's defaults.

## 0. Which item, and may the user build it?

1. `kw_whoami`. The user needs the **engineer** role.
2. Find the item: the one the user names; otherwise `kw_query_work_items` with
   `owner: "me"` and `states: ["development"]`. If there are several, ask. If there are none,
   point to `/review-queue` and stop.
3. `kw_get_work_item`. By state:
   - **ready:** it is not accepted yet. Run the accept steps of `/review-queue` for this item
     (validator, recommendation, the engineer's decision). Continue only once it is accepted.
   - **development:** it must be owned by the user. If someone else owns it, say who, and stop.
   - **review:** the pull request is open. Changes the reviewers asked for go on the same branch.
     If the work needs replanning, `kw_transition` with `rework` first.
   - **anything else:** say what state it is in and who owns it, and stop.
4. If it is flagged `blocked`, say what blocks it and ask whether to continue.

Defects and tasks start in `development` with an owner, so they are already accepted.

## 1. The branch

1. `kw_branch_name` for the item. Use exactly that name: the gate guard reads the item from
   it.
2. Update the default branch. If the item's branch exists (locally or on the remote), check it
   out and pull it. Otherwise create it from the default branch.
3. Never commit to the default branch.

## 2. Resume, or understand the item

The work plan is `docs/sdlc/work/<id>/plan.md`, where `<id>` is the item's number without any
prefix (`#12` → `docs/sdlc/work/12/plan.md`).

**If the plan exists on the branch**, read it and its `Progress` section, run the tests, and
tell the engineer where the work stands and what comes next. Then continue at the step the plan
is in (5 if the test plan is not approved yet, 6 or 7 otherwise).

**Otherwise**, read:

- the item: summary, criteria (or Definition of Done), notes, references, parent, comments
  (`kw_comments`: acceptance comments often settle gaps);
- the documents it references: requirement documents, the initiative summary and the
  architecture proposal or addendum in the parent's folder;
- its design, if it went through design: `docs/sdlc/work/<id>/design.md` and the images in
  `design/` beside it (screens, wording, states and errors, accessibility), and the design
  system under `context.design` in `.kworum/config.yml`. Build what the design shows; a
  difference you need is a decision to record, not a silent change;
- the code the item touches, and how the repository tests (`CLAUDE.md`, the README, the test
  configuration, and two or three existing tests near the change).

If a criterion is ambiguous or contradicts the code or the architecture, stop and ask the
engineer before planning. If only the product owner can settle it, `kw_comment` on the item
with the question, and either wait or `kw_transition` with `reject` and the reasons.

## 3. Test plan

Run the **test-planner** subagent with the item's ref, title, criteria (or Definition of Done),
the paths of the documents you read, and what you learned about the repository's tests. It
returns, for each criterion, the automated tests (level, file, name, what they assert) and the
manual test steps, plus what cannot be tested and why.

Check it: every criterion has at least one automated test, or a stated reason why only the
manual script covers it. A test must be able to fail: it asserts the behaviour the criterion
names, not that code runs.

## 4. Write the work plan

Write `docs/sdlc/work/<id>/plan.md` from [plan-template.md](plan-template.md) (in this skill's
base directory, not the repository): the test plan,
then a short implementation plan (the steps, in order, each small enough to commit on its own),
the decisions taken so far, and `Progress`.

## 5. Approval, before any code

Show the engineer the test plan and the implementation plan. Ask them to approve it, or to
change it. Change it until they approve. **Write no test and no product code until then.**

Once approved:

1. Mark the plan approved (its `Status` line: approved by whom, and the date).
2. Commit the plan alone (`<ref>: work plan`) and push the branch.
3. `kw_comment` on the item: "Test plan approved by <login>: `docs/sdlc/work/<id>/plan.md`
   on `<branch>`", with the number of automated tests and manual steps.
4. Add `docs/sdlc/work/<id>/` to the item's references with `kw_update_work_item` (keep the
   existing ones). The tester finds the manual test script there.

## 6. Tests first

1. Write the automated tests from the plan, following the repository's conventions.
2. Run them. Each new test must fail, and fail because the behaviour is missing (not because of
   a typo or a missing import). Fix any test that fails for the wrong reason.
3. Commit them (`<ref>: tests for <title>`), and update `Progress`.

A test that cannot be written before the code exists (for example, the code's shape decides the
seam to test at) is written in the step that creates that shape, and the plan says so.

## 7. Build it

For each implementation step:

1. Make the change. Keep to the plan's scope. Work the item does not need goes in the plan's
   `Follow-ups`, not in this branch.
2. Run the tests for the area you changed, and the full suite before you push.
3. Commit with a message starting `<ref>: `, update `Progress`, and push.

If the plan turns out wrong, change it, record why under `Decisions`, and tell the engineer. If a
change alters what a criterion means or what the tester will check, update the manual test
script and get the engineer's agreement. If the item has a committed date the work will now
miss, say so, and offer to move it with `kw_commit` and the reason.

## 8. Report

When every step is done and the tests pass: the commits, the tests added and their results,
decisions and follow-ups. The next step: `/dev-complete` reviews, validates and opens the pull
request.

If the session ends earlier, the plan's `Progress` says where to pick up. Make sure it is
committed and pushed.
