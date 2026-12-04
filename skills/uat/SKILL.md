---
name: uat
description: Product owner. User acceptance testing of work that passed testing - review what was built against the need, try it (with the functional-tester subagent where useful), then pass UAT or file defects that send it back to its engineer. Use when the product owner asks what is waiting for UAT, wants to accept delivered work, or asks for the UAT queue.
---

# User acceptance testing

Testing proved the work does what its criteria say. UAT is the product owner's judgement that
it does what people **need**: the right behaviour, wording and flow, in context. Passing UAT
marks the item `uat-passed`; it is released when it reaches production (or counts as done
now, if the team tracks no production deploys).

Use only the `kw_*` tools for work items. Obey the repository's `CLAUDE.md`.

## 0. Preconditions

`kw_whoami`. The user needs the **product-owner** role. If they do not have it, say who does,
and stop.

## 1. Show the queue

`kw_queue` with `transition: "uat-pass"`. Show ref, type, priority, title and flags. An item
flagged `blocked` has an open defect: show it, but recommend the first item that is not blocked.
If the queue is empty, say so: items arrive here when a tester passes them.

## 2. Review one item

1. `kw_get_work_item`: show the summary and the acceptance criteria verbatim.
2. Read its validation report from the default branch (the work record folder in its
   references: `docs/sdlc/work/<id>/validation-report.md`). Show the Summary, how each criterion
   was proven, and the Discrepancies and Decisions: where the build differs from the item as
   written. Those are the product owner's to accept or refuse.
3. `kw_test_runs`: show the last run (who, where, the version, and each step's result) and
   any evidence links. Note anything the tester flagged in the run's notes.
4. If the item is under an initiative, read the initiative summary's capability it delivers, and
   check the build against it, not just against the criteria.

## 3. Try it

Offer to walk through it: in the same environment the tester used (or the one a "deployed" note
on the item names), or the product owner's own.
The **functional-tester** subagent can drive the main flow and capture screenshots (give it the
address, the setup and the steps, and an evidence folder outside the repository). The product
owner judges what it shows. A UAT run can be recorded with `kw_record_test_run` (the item is
in `uat`), so the trail shows what was tried.

## 4. Decide

Recommend, but let the product owner decide:

**Accept:** `kw_check_transition` then `kw_transition` with `uat-pass`, with a short
comment on what was checked. Relay any separation-of-duties warning (for example, the product
owner also built it).

**Not right, within what was asked** (a criterion is met in letter but not in spirit, a message
is wrong, a step is confusing): file a defect.

1. Draft it: what is wrong, where (steps and evidence), and acceptance criteria for the
   **right** behaviour, Given/When/Then.
2. Show it to edit, then `kw_create_work_item` with `type: "defect"` and `parent: <the item>`.
   It goes to the item's engineer in development, and the item is flagged `blocked` until the
   fix reaches testing (`flaggedParent`). The tester tests the fix; the item comes back here
   unblocked.

**Not what is needed at all** (the requirement was wrong): accept the item if it does what was
asked and is harmless, and file a new feature for the change (`/create-work-item`); or cancel it
(`kw_transition` with `cancel` and a comment) if it must not ship. Say which, and why.

## 5. Next

Offer the next item. At the end, summarise: items passed, defects filed (with owners), items
still blocked.
