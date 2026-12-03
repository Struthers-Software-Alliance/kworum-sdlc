---
name: create-backlog
description: Product owner. Create the work items of a reviewed backlog plan (written by derive-backlog) under its initiative, after a dry run the user confirms, and optionally mark them ready. Safe to repeat after a failure. Use when the user says the backlog plan is reviewed, or asks to create the backlog, stories or issues for an initiative.
---

# Create an initiative's backlog

This is the "create" half of generate → review → create. The plan was written by
`/derive-backlog` and reviewed by a person. This skill writes nothing until the user confirms a
dry run.

Use only the `kworum_*` tools.

## 1. Find the plan

List `.kworum/plans/*-backlog.md`. If there is more than one, ask which. If there is none, point
to `/derive-backlog` and stop.

Ask once: "Has this plan been reviewed?" If not, stop. Reviewing it is the point of the step.

## 2. Dry run

`kworum_create_backlog` with the `path` and `dryRun: true`. Show:

- the initiative;
- a table of items: id, type, title, and what will happen (create, or already exists as `#n`);
- every **error**, verbatim. If there are any, nothing can be created. Say how to fix each
  (usually an edit to the plan), offer to make the edits, and stop;
- every **warning**, such as vague criteria. Warnings do not block, but give the product owner
  the chance to fix them first.

## 3. Confirm

Ask the user to confirm creation, and whether to **mark the features and bugs ready** as they are
created (`markReady: true`). Marking them ready needs the product-owner role. It is the right
choice when the plan's criteria have been reviewed, because engineers can then pick the items up
as soon as the architecture is approved.

## 4. Create

`kworum_create_backlog` with the `path`, and `markReady` as agreed.

- Each created item's reference is written into the plan file (`Work item: #n`).
- If it stops part-way, report what was created and the error. Once the cause is fixed, running
  this skill again skips the items already created.

## 5. Report

- a table: id, reference, type, title, state;
- the warnings;
- the next steps:
  - "Items under this initiative can be accepted by engineers once its architecture is approved
    (`approve-architecture`)." Use `kworum_get_work_item` on the initiative to say whether it
    already is.
  - Items not yet ready need their criteria finished, then `mark-ready`.

The plan file stays in `.kworum/plans/`, which is not committed. The work items are the record
now.
