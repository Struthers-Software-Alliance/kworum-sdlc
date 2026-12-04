---
name: derive-foundation-tasks
description: Engineer. Plan the foundation tasks of an initiative whose architecture is approved - scaffold, CI, test harness, configuration and secrets, data access and migrations, authentication, observability, container, infrastructure as code and deploy pipelines, integration clients - as a foundation plan file of tasks with Definitions of Done and dependencies, for people to review before anything is created. Use when the user wants to bootstrap a new codebase or service, plan foundation, setup or groundwork tasks, or break an approved architecture into engineering tasks.
---

# Derive an initiative's foundation tasks

Foundation tasks build what every feature stands on, so features can be built, tested and
deployed from the start. This skill writes a **plan file**, opens it for review, and stops.
Nothing is created until people have reviewed the plan; then `/kw:create-backlog` creates the
tasks from it. The product owner's features come from `/kw:derive-backlog`, in parallel.

Use only the `kw_*` tools for work items. Use git for files and branches. Obey the
repository's `CLAUDE.md`.

## 0. Preconditions

1. `kw_whoami`. Creating tasks needs the **engineer** role.
2. Find the initiative: `kw_query_work_items` with `types: ["initiative"]`, then
   `kw_get_work_item`. It must be in **`development`**: the architecture is approved. In
   `intake` or `design`, point to `/kw:propose-architecture` and stop.
3. Pull the default branch. From the item's `docs/sdlc/<slug>/` folder read
   `architecture-proposal.md` (approved), `infrastructure-request.md` if it is there (agreed),
   and `initiative-summary.md` (its Integrations).
4. `kw_query_work_items` with `parent: <ref>` and `types: ["task"]`: tasks already planned. Do
   not plan them again. If `docs/sdlc/<slug>/foundation-plan.md` exists, a plan is under way:
   change it rather than starting again.
5. `kw_standards` with `domain: "architecture"`, and `.claude/testing.md`.
6. Look at the repository: in a greenfield one almost nothing exists. In an existing codebase,
   plan only what the initiative adds (a new service, a new store): never re-plan what is there.

## 1. Choose the tasks

Derive each task from a decision in the proposal (D1…) or a need in the infrastructure request.
A typical greenfield set, to adapt, merge or drop:

| Task | Done means |
|---|---|
| Scaffold the application | the stack and layout the proposal decided; strict settings; lint and format; it builds; the README says how to run it |
| Continuous integration | every pull request builds, lints and runs the tests; failures block merging |
| Test harness | unit tests; integration tests against real dependencies in containers; one end-to-end test of a page; `.claude/testing.md` updated with the commands |
| Configuration and secrets | configuration from the environment, validated at start-up; secrets from the secret store, none in the repository |
| Data access and migrations | the data access the proposal chose; the first migration; migrations run by the pipeline before the new code starts |
| Authentication and authorization | sign-in through the chosen provider; one place decides permissions, deny by default |
| Observability | structured logs with a request id; traces and metrics exported; an error reaches the team |
| Container image | one image per deployable, non-root, the same in every environment |
| Infrastructure as code | the agreed infrastructure request in Terraform, per environment, applied by a pipeline (blocked on the request being agreed) |
| Deploy pipeline | merging deploys to the test environment, and production on approval; each deployment reported to the SDLC so testers know where to test |
| Integration client: <system> | one per external integration in the summary: a typed client, its credentials, a contract test |

Rules:

- **One task, one engineer, a few days.** Split anything bigger.
- **Definition of Done** as a checklist of things a reviewer can verify (`- [ ] …`), not
  activities.
- `Priority: critical` for tasks that block features; lower for the rest.
- `Blocked by` only for real ordering (the scaffold first; infrastructure before the deploy
  pipeline).
- `References:` the decision (`docs/sdlc/<slug>/architecture-proposal.md#decisions`, D3) or
  the request section it implements.
- Versions are not chosen here: they were checked when the proposal was written. Use those.
- A decision the proposal left `TBD` is not a task yet: list it under `## Notes` as blocking.

## 2. Write the plan file

Write `docs/sdlc/<slug>/foundation-plan.md` in the backlog plan format (the same as
`/kw:derive-backlog`'s), with tasks only:

```markdown
# Foundation: <initiative title>

Initiative: <ref>

## Summary

What these tasks put in place, and for which architecture decisions.

## T1: Scaffold the application
Type: task
Priority: critical
References: docs/sdlc/<slug>/architecture-proposal.md#decisions

<what and why, a few lines>

### Definition of Done
- [ ] …

## T2: …

## Dependencies

The order to start them in (the waves from the dependency analysis).

## Out of scope

What the foundation does not do: features (they come from the backlog plan), and anything
deferred, with why.
```

Keep `Initiative:` right under the title. `## Summary`, `## Dependencies`, `## Out of scope`
and `## Notes` are for people; every other `##` heading is a task (`## T<n>: <title>`).

## 3. Check it

1. Run the **dependency-analyzer** subagent on the planned tasks, giving it the architecture's
   path. Apply its links, break any cycle, and write its waves under `## Dependencies`.
2. `kw_lint_document` with `type: "foundation-plan"` and the `path`. Fix every error.
3. `kw_create_backlog` with the `path` and `dryRun: true`. Fix every error until it is clean.

## 4. Open it for review

The architect checks the tasks against the decisions; DevOps checks the infrastructure and
pipeline tasks.

1. Create a branch `docs/<slug>-foundation` from the default branch, commit only the plan, and
   push it.
2. `kw_open_pull_request` with:
   - title `Foundation plan: <title>`;
   - a body with the table of tasks (id, title, blocked by), the waves, and the line
     `Initiative: <ref>` (do not use "Closes");
   - `reviewerRoles: ["architect", "devops"]` (only `architect` if the repository has no
     `devops` role).

## 5. Report and stop

The plan's path and pull request, the table of tasks, the waves, and the next step: "When it is
approved, run `/kw:create-backlog` on it: the tasks are created under the initiative, in
development, and recorded in the plan; then the pull request is merged."

Stop. Do not create anything.
