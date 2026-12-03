---
name: plan-initiative
description: Product owner. Turn rough inputs (notes, specs, transcripts, existing docs) into a reviewed Initiative Summary for a body of work, raising blockers before writing anything, and record it on the initiative work item. Also finishes the step once the summary's pull request is merged. Use when the user wants to plan an initiative, phase, epic or project, or says its summary has been approved.
---

# Plan an initiative

The Initiative Summary says **what** will be built and **why**, for whom, and where the edges
are. It contains no architecture. Its nine sections are fixed (`config/documents.yml`), and the
initiative cannot move to design until the summary is merged on the default branch and complete.

Use only the `kworum_*` tools for work items. Use git for files and branches. Obey the
repository's `CLAUDE.md`.

## 0. Preconditions

1. `kworum_whoami`. The user needs the **product-owner** role. If not, stop and say who holds it
   (`.kworum/config.yml`).
2. If a tool reports a missing `.kworum/config.yml`, the repository has not adopted the SDLC:
   suggest `kworum adopt` and stop.

## 1. Find the initiative

`kworum_query_work_items` with `types: ["initiative"]`. Match the user's words to a title or a
reference. Then:

- **None matches:** you will create one in step 6. Agree a short title with the user.
- **In `intake`:** carry on. If it is flagged `needs-clarification`, an architect or engineer sent
  it back with a question (`revise-summary`). Read it with `kworum_comments` (`limit: 5`), and
  make answering it part of the interview.
- **In `design` or later:** the summary is already complete. Say so, with the item's state and
  owner, and stop. A change of scope goes back through `revise-summary`, done by the architect.

The initiative's folder, in order of preference:

1. the `docs/sdlc/…/` folder named in the item's references;
2. an existing folder under `docs/sdlc/` made for this initiative (`kworum init` and
   `kworum adopt` create one, with a `README.md` whose heading is the initiative's title). List
   the folders and read their headings: a close match is the same initiative, even when the title
   is worded a little differently;
3. otherwise, `docs/sdlc/<slug>/`, where `<slug>` is the title in lower-case words joined by
   hyphens.

**Finishing instead of writing?** If `docs/sdlc/<slug>/initiative-summary.md` exists, call
`kworum_check_transition` with `summary-complete`. If it is allowed, go to step 9. If it is
refused only because the summary is not on the default branch yet, its pull request is still
open: say so and stop.

## 2. Gather the inputs

Read, and list back to the user in one line each:

- the documents under `context:` in `.kworum/config.yml` (overview, requirements, architecture);
- `docs/sdlc/<slug>/` and `docs/sdlc/inputs/`, if present;
- anything the user points to or pastes (notes, specs, transcripts, prototypes);
- the repository's `CLAUDE.md` for product constraints.

Ask for anything else that exists. Do not start writing yet.

## 3. Blockers first

A **blocker** is a question whose different answers lead to different things being built: who
the primary users are, what is in and out of scope, which systems it must integrate with, who
owns the data, regulatory or contractual constraints, deadlines that cut scope.

1. From the inputs, list the blockers you can see, most consequential first.
2. Ask the user, at most four at a time. Offer your recommended answer when the inputs suggest
   one, and say what each answer would change.
3. Each blocker ends **answered** (it becomes content) or **deferred**. A deferred blocker is
   written into the Blockers section with its risk and who will decide it.

Do not write the summary while a blocker is neither answered nor deferred. Generating a plan
while "who is the primary user?" is open is the failure this step exists to prevent.

## 4. Write the summary

Write `docs/sdlc/<slug>/initiative-summary.md` from [template.md](template.md). Rules:

- All nine sections, as `##` headings. An empty section says `None identified.`
- **Never invent.** A fact nobody has given you becomes `TBD`, with the question in Blockers or
  Next Steps.
- Number the capabilities **C1, C2, …** in the Capabilities section: the backlog references them.
- Name the user roles once, in User Roles and Workflows, and use those names everywhere else.
- No architecture and no technology choices. Constraints that come from the business ("data must
  stay in the EU") belong in Business Constraints.
- Keep the inputs' requirement ids (REQ-12, REG-4…) next to the capabilities they support.

## 5. Check it

`kworum_lint_document` with `type: "initiative-summary"` and the file's `path`. Fix every error.
Tell the user which sections still contain TBD: those are open items, allowed but visible.

## 6. Record it on the work item

- **New initiative:** `kworum_create_work_item` with `type: "initiative"`, the title, a two- or
  three-sentence summary taken from the Overview, and `references: ["docs/sdlc/<slug>/"]`.
- **Roadmap:** if `.kworum/config.yml` has `exports.roadmap`, ask which phase of that roadmap
  file the initiative delivers, and add `roadmap-phase:<phase id>` to its references. The phase
  is marked closed once the initiative is complete. If the roadmap has no such phase yet, say
  that the team adds it to the file; never add it yourself.
- **Existing initiative:** `kworum_update_work_item` with the new short summary. Keep its existing
  references, and add the folder if it is missing.

## 7. Open it for review

Merging the pull request is the summary's approval.

1. Create a branch `docs/<slug>-summary` from the default branch, commit only the summary (and
   any new input documents), and push it. Never commit to the default branch.
2. `kworum_open_pull_request` with:
   - title `Initiative Summary: <title>`;
   - a body with the Overview, the deferred blockers, the TBD sections, and the line
     `Initiative: <ref>` (do not use "Closes": the initiative stays open);
   - `reviewerRoles: ["architect"]`.

## 8. Report and stop

Give the path, the pull request, the deferred blockers and open items, and the next step:
"When the pull request is merged, run `/plan-initiative` again to hand the initiative to the
architect." Stop here.

## 9. Finish: summary-complete

Only once the summary is merged:

1. `kworum_check_transition` with `summary-complete`. Relay any refusal reasons verbatim.
2. `kworum_transition` with `summary-complete`, and a comment linking the merged summary.
3. Report the new owner (the architect) and what can happen now, in parallel:
   - the architect or an engineer runs `/propose-architecture`;
   - the product owner runs `/derive-backlog`.
