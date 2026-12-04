---
name: test-queue
description: Tester. Go through the merged work waiting in testing, most urgent first. For each item, run its manual test script step by step (with the functional-tester subagent driving the browser where it can), record the results and evidence as a test run, then pass it to UAT or file defects that send it back to its engineer. Use when a tester asks what is ready to test, wants to test an item, or asks for the testing queue.
---

# Test merged work

A tester proves that merged work does what its acceptance criteria say, by running the manual
test script the engineer wrote, in an environment like the one people will use. The results are
recorded on the item as a **test run**. `test-pass` is allowed only when the last run since the
item entered testing passed every step. A failure becomes a **defect**, which goes back to the
item's engineer and blocks the item until the fix is merged.

Use only the `kw_*` tools for work items. Obey the repository's `CLAUDE.md`. Never change the
product's code here: a tester reports what they see.

## 0. Preconditions

`kw_whoami`. The user needs the **tester** role. If they do not have it, say who does (the
roles are in `kw_gate_rules`), and stop.

## 1. Show the queue

1. `kw_queue` with `transition: "test-pass"` and `states: ["testing"]`, most urgent first.
2. Show it as a table: ref, type, priority, title, owner, flags. An item flagged `blocked` is
   waiting for a defect fix: show it, but recommend the first item that is not blocked.
3. Items owned by someone else are another tester's. Recommend the user's own, then unowned.

Ask which item to test. If the queue is empty, say so: items arrive here when their pull
requests merge.

## 2. Prepare

For the chosen item:

1. `kw_get_work_item`. Show the summary and the acceptance criteria **verbatim**.
2. Find its validation report: the item's references hold its work record folder
   (`docs/sdlc/work/<id>/`). Read `validation-report.md` from the default branch, as merged:
   `git fetch` then `git show origin/<default branch>:docs/sdlc/work/<id>/validation-report.md`.
   If there is none, the item cannot pass testing: say so, and offer to **reject** it (step 5)
   so the engineer adds one.
3. From the report, show:
   - **what changed** (its Summary, and the pull request it links);
   - the **Manual Test Script**: its setup, then each step's number, action and expected result;
   - anything under Discrepancies and Decisions that changes what to expect.
4. `kw_test_runs` for earlier runs (a re-test after a defect fix starts from what failed).
5. Agree the **environment** with the tester. If the item has a note that a deployment includes
   its change ("deployed: `<environment>` at `<commit>`"), use that environment, at that commit.
   Otherwise the test environment if the team has one (a deployment there may not include the
   change yet: say so), or the application run locally as the repository's README or `CLAUDE.md`
   describes. Note the version under test (the deployed commit, or the merged one:
   `git rev-parse --short origin/<default branch>`).

## 3. Run the script

Go step by step, in order. For each step:

1. Show the action and the expected result.
2. Offer the **functional-tester** subagent for steps it can drive (a browser, a command, an
   HTTP request): give it the environment's address, the setup, the step(s), the expected
   results and an evidence folder outside the repository (for example
   `<system temp>/kworum-evidence/<id>/<date-time>/`). It reports what it observed, with the
   screenshots and logs it saved.
3. For steps a person must judge (wording, layout, accessibility with a screen reader, an email
   arriving), ask the tester what they saw.
4. Record the step's **result** (`pass`, `fail`, or `blocked` when it could not be run) and what
   was **observed**: the actual result, in a sentence. Attach the evidence paths or links.

Do not mark a step `pass` on the subagent's word alone when its expected result is a matter of
judgement: show the tester the evidence and let them decide.

If a step fails, finish the steps that do not depend on it, so the defect report is complete.

## 4. Record the run

`kw_record_test_run` with the item, the environment, the version, every step's result,
observed text and evidence, and any notes. Relay its `shortfalls` (steps with no result, failed
or blocked).

Evidence saved to a local folder is a path on the tester's machine. To share it, the tester
attaches the files to the item in the tracker. Say so, and list the files.

## 5. Decide

Show the result, and recommend, but let the tester decide:

**Every step passed:**

1. `kw_check_transition` with `test-pass`. Relay any refusal verbatim (for example, the item
   is blocked by a defect, or the run is missing a step).
2. `kw_transition` with `test-pass`, with a one-line comment (environment and version). The
   item goes to UAT, owned by the product owner who marked it ready. Relay any separation-of-duties
   warning.

**A step failed (the work is wrong):** file a defect for each distinct problem.

1. Draft it: title (the wrong behaviour, in a few words); summary with the reproduction steps
   (the script's setup and steps), the expected and the observed results, the environment and
   version, and the evidence; acceptance criteria stating the **correct** behaviour, Given/When/
   Then, from the criterion the step tests.
2. Show it to the tester to edit.
3. `kw_create_work_item` with `type: "defect"` and `parent: <the item>`. The defect starts in
   `development` with the item's engineer, and the item is flagged `blocked` until every defect
   reaches testing (`flaggedParent` in the reply). Report the defect's reference and owner.
4. The item stays in testing, with its tester. When the fix is merged it comes back unblocked:
   test it again from step 2.

**The requirement itself is wrong or unclear** (the script is right, but the criterion does not
say what people need): this is the product owner's call, not a defect. `kw_transition` with
`reject` and a comment naming the criterion and the question. The item goes back to intake,
flagged `needs-clarification`.

**A problem outside this item** (something else is broken): offer `/create-work-item` for a bug.
It does not block this item.

## 6. Next

Offer the next item in the queue. At the end, summarise: items passed, defects filed (with
owners), items rejected, and items still blocked.
