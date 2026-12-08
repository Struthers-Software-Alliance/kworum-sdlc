---
name: propose-architecture
description: Architect or engineer. Write the Architecture Proposal for an initiative whose Initiative Summary is complete. In an existing codebase it is an addendum with only the new decisions. Package versions are checked live. Opens it for the architect's review, and, run by the architect once it is merged, approves the architecture so work under the initiative can start. Use when the user wants to design, propose or approve the architecture for an initiative.
---

# Propose (or approve) an initiative's architecture

The Architecture Proposal says **how** the initiative's capabilities will be built. The
initiative is in `design` while it is written. The architect approves it by merging its pull
request and then running `approve-architecture`. Until then, no feature under the initiative can
be accepted for development.

Use only the `kw_*` tools for work items. Use git for files and branches. Obey the
repository's `CLAUDE.md`: its technical rules bind the proposal too.

## 0. Preconditions

1. `kw_whoami`. Writing needs the **architect** or **engineer** role. Approving needs
   **architect**.
2. Find the initiative: `kw_query_work_items` with `types: ["initiative"]`, then
   `kw_get_work_item`.
   - **`intake`:** the Initiative Summary is not complete. Stop and point to `/plan-initiative`.
   - **`development` or later:** the architecture is already approved. A significant change is a
     new decision record or a new initiative, not an edit to this proposal. Stop.
   - **`design`:** carry on.
3. The folder is the `docs/sdlc/<slug>/` reference on the item. Pull the default branch and read
   `initiative-summary.md` there: the merged version is the one that counts.

**Approving instead of writing?** If `architecture-proposal.md` exists, call
`kw_check_transition` with `approve-architecture`. If it is allowed and the user is the
architect, go to step 8. If it is refused only because the proposal is not on the default branch
yet, its pull request is still open: say so and stop.

## 1. Brownfield or greenfield

- **Brownfield:** the repository has code, or `.kworum/config.yml` lists architecture documents
  under `context:`. Write an **addendum**. State what exists by linking to it, then give **only
  new or changed decisions**. Never restate the existing architecture.
- **Greenfield:** no code yet. Write a full proposal, starting from the organization's
  architecture options (step 2). Infrastructure belongs in a separate infrastructure request
  (`/kw:request-infrastructure`), not here.

## 2. Read what exists

- the organization's architecture standards: `kw_standards` with `domain: "architecture"`.
  `options` lists the approved stacks and choices; `instructions` are the rules the proposal
  follows and what the architect checks; `template`, when there is one, replaces this skill's
  template. Say where they came from (`source`). Never take a version from them;
- the summary: Capabilities (C1…), Integrations, Business Constraints, Scope and Boundaries;
- the architecture documents and decision records listed in `.kworum/config.yml`, plus any `docs/adr/`
  or `docs/decisions/`;
- `stack:` in `.kworum/config.yml`, the package manifests, `CLAUDE.md` and `.claude/testing.md`;
- the code the capabilities will touch. Search for it; do not guess its shape.

If the summary cannot be designed from (a capability is ambiguous, or an integration has no
owner), do not invent an answer. Send it back: `kw_transition` with `revise-summary` and a
comment that asks the precise question. Then stop.

## 3. Interview the engineer

For each decision the capabilities force, such as data model changes, new components,
integration style, background work, authorisation, migration and rollout:

1. Give two or three real options, with their consequences in this codebase, and your
   recommendation. In a greenfield proposal, first settle the stack, then take each concern from
   the standards' options: recommend their default unless the summary gives a reason not to. A
   choice outside the options is a decision of its own, with why the listed ones do not fit.
2. Ask the user to choose, at most four decisions at a time.
3. Record each decision with its rationale and the options rejected.

## 4. Check versions live

Never take a library or tool version from memory. For each dependency you propose to add or
upgrade, look it up now:

- npm: `npm view <package> version` and `npm view <package> engines`;
- NuGet: `dotnet package search <package> --exact-match`, or the NuGet API;
- PyPI: `pip index versions <package>`.

Record the version and the date you checked it. Prefer what the repository already uses over
adding something new.

## 5. Write the proposal

Write `docs/sdlc/<slug>/architecture-proposal.md` from the standards' `template` if they have one,
otherwise from [template.md](template.md), in this skill's base directory, not the repository.
Follow the standards' `instructions`.

- All nine sections, as `##` headings. In an addendum, a section the initiative does not affect
  says `Unchanged: see <link>.`
- Decisions are numbered **D1, D2, …**. Each has its context, the decision, the alternatives and
  the consequences.
- Components map back to the capabilities they serve (C1…), so every capability has a home.
- Unknowns become `TBD` with the question in Open Questions. Never invent.

## 6. Check it

`kw_lint_document` with `type: "architecture-proposal"` and the `path`. Fix every error, and
list the TBD sections.

## 7. Open it for review

1. Create a branch `docs/<slug>-architecture` from the default branch, commit only the proposal,
   and push it.
2. `kw_open_pull_request` with:
   - title `Architecture Proposal: <title>`;
   - a body with the decisions (one line each), the open questions, and `Initiative: <ref>`;
   - `reviewerRoles: ["architect"]`.

   If the user is the only architect, say that someone else should also review it when
   possible.
3. Report the pull request and the next step: "Once it is merged, the architect runs
   `/propose-architecture` again to approve it." Stop.

## 8. Approve: approve-architecture

Only for the architect, and only once the proposal is merged:

1. `kw_check_transition` with `approve-architecture`. Relay any refusal reasons verbatim.
2. `kw_transition` with `approve-architecture`, and a comment linking the merged proposal.
3. Report that the initiative is in delivery. Engineers can now accept its ready features, and
   the item's owner (the product owner who completed the summary) leads it.
