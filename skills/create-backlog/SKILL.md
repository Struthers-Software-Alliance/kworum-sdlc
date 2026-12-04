---
name: create-backlog
description: Product owner. Create the work items of a reviewed backlog plan (written by derive-backlog) under its initiative, after a dry run the user confirms, and optionally mark them ready. Safe to repeat after a failure. Use when the user says the backlog plan is reviewed, or asks to create the backlog, stories or issues for an initiative.
---

# Create an initiative's backlog

This is the "create" half of generate → review → create. The plan was written by
`/derive-backlog` and reviewed by a person. This skill writes nothing until the user confirms a
dry run.

Use only the `kw_*` tools for work items. Use git for files and branches.

## 1. Find the plan

Plans are `docs/sdlc/<slug>/backlog-plan.md`. Look on the default branch and on the review
branches `docs/*-backlog` (`git fetch`, then `git branch -a`). If there is more than one plan
with items still to create (no `Work item:` line), ask which. If there is none, point to
`/derive-backlog` and stop.

Check out the plan's branch and pull it: the review branch while its pull request is open, or
the default branch once it is merged.

Ask once: "Has this plan's pull request been approved?" If not, stop. Reviewing it is the point
of the step.

## 2. Dry run

`kw_create_backlog` with the `path` and `dryRun: true`. Show:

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

`kw_create_backlog` with the `path`, and `markReady` as agreed.

- Each created item's reference is written into the plan file (`Work item: #n`).
- If it stops part-way, report what was created and the error. Once the cause is fixed, running
  this skill again skips the items already created.

## 5. Report

- a table: id, reference, type, title, state;
- the warnings;
- the next steps:
  - "Items under this initiative can be accepted by engineers once its architecture is approved
    (`approve-architecture`)." Use `kw_get_work_item` on the initiative to say whether it
    already is.
  - Items not yet ready need their criteria finished, then `mark-ready`.

## 6. Record it

Commit the plan file, which now holds each item's `Work item: #n`, with the message `Record the
backlog's work items`, and push.

- **On the review branch:** say that the pull request can now be merged. The merge records the
  reviewed plan and its work items together.
- **On the default branch** (the pull request was merged first): never commit there. Move the
  change to a new branch `docs/<slug>-backlog-items`, push it, and open a pull request with
  `kw_open_pull_request` (title `Backlog plan: <title>: work items`, and the line `Initiative: <ref>`
  in the body; do not use "Closes").
