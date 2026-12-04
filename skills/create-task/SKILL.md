---
name: create-task
description: Engineer. The fast path for engineering work with no user-visible change (a refactor, an upgrade, a build or CI fix, a spike) - a task with a Definition of Done that starts in development, owned by the engineer, with no product owner review and no testing unless it is flagged. Use when an engineer wants to start a task, chore, refactor, upgrade or spike.
---

# Create a task

A task skips the product owner's review and, by default, testing: when its pull request merges
it goes straight to UAT, already passed. That is only right for work nobody outside the team
will notice. Anything a user, tester or product owner would see is a feature or a bug
(`/create-work-item`).

Use only the `kworum_*` tools for work items.

## 1. Check

1. `kworum_whoami`: the user needs the **engineer** role (or whatever `kworum_gate_rules` lists
   under `creation.task`).
2. Ask what the work is. If it changes behaviour, wording, data or performance someone outside
   the team would notice, say so, and offer `/create-work-item` instead.
3. `kworum_query_work_items` with `types: ["task"]` and the open states, to avoid a duplicate.

## 2. Draft

- **Title:** the outcome ("Upgrade the test runner to v5").
- **Summary:** why now, and what is out of scope, in two or three sentences.
- **Definition of Done:** a short checklist that a reviewer can tick, ending with:
  - the existing tests pass, and tests changed or added where the behaviour moved;
  - documentation updated, or "no documentation affected";
  - no user-visible change (or the change named, and the item becomes a feature).
- **Parent:** the initiative it serves, if any. **References:** decisions or documents.
- **Priority:** normal unless the user says otherwise.

Show it, and let the engineer edit it.

## 3. Create and start

1. `kworum_create_work_item` with `type: "task"`. It starts in `development`, owned by the user.
2. `kworum_branch_name` for its branch.
3. Offer `/dev-work <ref>` to plan and build it. Its test plan may be short: a task needs tests
   only where behaviour moved, and its manual test script can say "Not applicable: no
   user-visible change".
