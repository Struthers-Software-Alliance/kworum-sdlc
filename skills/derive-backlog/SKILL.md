---
name: derive-backlog
description: Product owner. Break an initiative's merged Initiative Summary into a backlog plan of features (and known bugs) with Given/When/Then acceptance criteria, checked by the quality-validator, as a file for people to review before anything is created. Use when the user wants to break an initiative or phase down into work items, stories or a backlog.
---

# Derive an initiative's backlog

This skill writes a **plan file**, opens it for review, and stops. Nothing is created in the
tracker until people have reviewed and edited the plan, and then `/create-backlog` runs. The plan's format is in
[format.md](format.md), in this skill's base directory, not the repository.

Use only the `kw_*` tools for work items. Use git for files and branches. Obey the
repository's `CLAUDE.md`.

## 0. Preconditions

1. `kw_whoami`. The user needs the **product-owner** role.
2. Find the initiative (`kw_query_work_items` with `types: ["initiative"]`, then
   `kw_get_work_item`). It must be in **`design`** or **`development`**. In `intake`, the
   summary is not complete: point to `/plan-initiative` and stop.
3. Pull the default branch. Read `initiative-summary.md` from the item's `docs/sdlc/<slug>/`
   folder, and `architecture-proposal.md` there if it exists.
4. `kw_query_work_items` with `parent: <ref>`: the items already under the initiative. Do not
   plan them again.
5. If `.kworum/config.yml` has `exports.roadmap`, read the roadmap file it names: its items are
   the entries the team publishes progress against.

## 1. Slice the capabilities

For each capability (C1…) in the summary:

- Plan **features** as vertical slices: something a tester can verify on its own and a user would
  notice, small enough to build in a few days. Split by workflow step, role, or rule, not by
  technical layer.
- Title each item as the outcome ("Respondent gets a reminder before progress expires"), not the
  work ("Reminder service").
- Add a **bug** only for a known defect in existing behaviour the initiative touches.
- Leave engineering **tasks** to the engineers. They need the engineer role to create and a
  Definition of Done; mention any you foresee in the plan's notes instead.
- Use `Blocked by` only for real ordering, where B cannot be built or tested before A exists.
- Set `Priority` when the summary or the user gives a reason; otherwise leave it out (normal).

## 2. Write acceptance criteria

For each feature, write criteria in **Given / when / then** form, one behaviour each, with
concrete values. Cover the main path, then the error, permission and empty or boundary paths that
matter. Never invent a rule: unknown values become a question for the product owner, listed under
`## Questions for the product owner` at the end of the plan.

`References:` on each item names the capability anchor in the summary
(`docs/sdlc/<slug>/initiative-summary.md#capabilities`), plus the requirement ids it satisfies.

With a roadmap file, also add `roadmap:<entry id>` for the roadmap entry the item advances. Its
progress then follows the item. Several items can share an entry. An item that advances none gets
no link. Never add entries to the roadmap: one the plan needs but that does not exist becomes a
question for the product owner.

## 3. Write the plan file

Write `docs/sdlc/<slug>/backlog-plan.md`, in the initiative's folder (the one that holds the
summary), in the [format](format.md), with `Initiative: <ref>` at the top. If the file already
exists, a plan is under way: read it, and change it rather than starting again.

## 4. Check it

1. `kw_review_criteria` for each item's criteria. Fix every mechanical finding (shape, vague
   words, ambiguity, duplicates).
2. Run the **quality-validator** subagent on the plan file, giving it the summary's path. Apply
   its `revise` rewrites. Keep its `question` verdicts and coverage gaps for the product owner.
3. Run the **dependency-analyzer** subagent on the planned items and any already under the
   initiative, giving it the summary's and the architecture's paths. Apply its links and
   removals to the `Blocked by` lines, break any cycle it finds, and add its waves and
   bottlenecks to the plan's notes, so the engineers know what to start first.
4. `kw_create_backlog` with the file's `path` and `dryRun: true`. Fix every error until it is
   clean. Warnings may stay if you can say why.

## 5. Open it for review

The architect checks the slicing and ordering; the tester checks that every criterion can be
tested.

1. Create a branch `docs/<slug>-backlog` from the default branch, commit only the plan, and push
   it. Never commit to the default branch.
2. `kw_open_pull_request` with:
   - title `Backlog plan: <title>`;
   - a body with the table of items, the coverage, the questions for the product owner, and the
     line `Initiative: <ref>` (do not use "Closes");
   - `reviewerRoles: ["architect", "tester"]`.

## 6. Report and stop

- the plan's path and pull request, with a table of items (id, type, title, criteria count,
  blocked by);
- coverage: each capability and the items that serve it, with uncovered capabilities in bold;
- the questions only the product owner can answer;
- the next step: "Answer the questions and make the reviewers' changes on the pull request's
  branch. When it is approved, run `/create-backlog`: it creates the items and records them in
  the plan, and then the pull request is merged."

Stop. Do not create anything.
