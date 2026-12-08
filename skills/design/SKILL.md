---
name: design
description: Designer or product owner. Design one feature or bug in the design state before it is built - its user flow, each screen with its content, states and errors, and accessibility - following the repository's design system, as a design document with its images beside it, opened for review. Once it is merged, hands the item back for an engineer to accept. Use when the user asks to design a work item, wants a flow, wireframe, mockup or screen for one, or asks what is waiting for design.
---

# Design a work item

An item goes to `design` when the product owner decides it needs one before it is built
(`request-design`, from `ready`). Its design is a document in the repository,
`docs/sdlc/work/<id>/design.md`, with its images in `docs/sdlc/work/<id>/design/`. It is
reviewed in a pull request like code. Once it is merged, `design-complete` puts the item back in
`ready` for an engineer to accept. The engineer builds from it, the tester tests against it, and
the product owner accepts against it.

Use only the `kw_*` tools for work items. Use git for files and branches. Never write the
product's code here, and never change the item's acceptance criteria yourself: the product owner
does that (`kw_update_work_item`).

## 0. Which item, and may the user design it?

1. `kw_whoami`. Designing needs the **designer** or **product-owner** role.
2. Find the item: the one the user names; otherwise `kw_queue` with `design-complete` (the
   designs waiting). If none waits, say so. A product owner sends a ready item to design with
   `request-design`.
3. `kw_get_work_item`. By state:
   - **ready:** a product owner can send it to design: `kw_check_transition`, then
     `kw_transition` with `request-design`. Anyone else stops here and names the product owner.
   - **design:** carry on.
   - **anything else:** say what state it is in and who owns it, and stop. A design changed
     after the work is accepted goes into the engineer's pull request, agreed with them.
4. `<id>` is the item's number without a prefix (`#12` → `12`). If
   `docs/sdlc/work/<id>/design.md` is on the default branch already, go to step 6. If it is on a
   branch `design/<id>-…` with an open pull request, the design is in review: say so and stop.

## 1. Read

- the item: summary, criteria, notes and comments (`kw_comments`);
- its parent initiative's summary (`docs/sdlc/<slug>/initiative-summary.md`): the user roles and
  workflows, and the capability the item serves;
- the **design system**: the documents under `context.design` in `.kworum/config.yml` (style
  guide, components, brand). Follow them. Where the item needs something they do not have, say
  so in the design and in Open Questions; do not invent a new style silently;
- the screens and components the item changes, in the code, so the design fits what exists;
- the designs of related items (`docs/sdlc/work/*/design.md`).

If a criterion cannot be designed (two flows fit, or it contradicts another), do not choose for
the product owner. Ask the question with `kw_comment` on the item, and wait.

## 2. Settle the flow with the user

For each real choice (the steps of the flow, where a control goes, what happens on an error),
give two or three options with what each costs the user, and your recommendation. Ask at most
four at a time.

## 3. Write the design

Write `docs/sdlc/work/<id>/design.md` from [template.md](template.md) (in this skill's base
directory, not the repository):

- **Summary:** what the design solves, and which screens or states satisfy each acceptance
  criterion (AC-1 → …), so every criterion is covered.
- **User Flow:** the steps, numbered, from where the user starts to where they finish.
- **Screens:** one `###` per screen or dialog: its purpose, its layout, its exact wording, and
  what each control does. Put images (PNG or SVG: sketches, wireframes, exported frames) in
  `docs/sdlc/work/<id>/design/` and link them relatively. A link to a design tool may be added,
  but the document must stand on its own: say in words what each image shows.
- **States and Errors:** empty, loading, partial, error and edge cases, and the message for each.
- **Accessibility:** keyboard order and shortcuts, focus, labels and alternative text, contrast,
  and what a screen reader announces.
- **Open Questions:** unknowns as `TBD`, each with the person who can answer it. Never invent.

Then `kw_lint_document` with `type: "design"` and the path. Fix every error, and list the open
questions to the user.

## 4. Link it to the item

`kw_update_work_item` with `references`: the item's references plus `docs/sdlc/work/<id>/`.
Keep the ones it has. The build and test skills find the design there, and the validation report
goes in the same folder later.

## 5. Open it for review

1. Create a branch `design/<id>-<slug>` from the default branch (not the item's own branch, which
   is for accepted work). Commit only the design and its `design/` folder, and push it.
2. `kw_open_pull_request` with:
   - title `Design: <ref> <title>`;
   - a body with the flow in a few lines, the criteria mapping, the open questions, and a line
     `Design: <ref>`. With it, pr-validate checks that the item is in design, the document is
     complete, and someone other than its author approved it;
   - `reviewerRoles: ["product-owner", "engineer"]`: the product owner checks it meets the need,
     an engineer that it can be built.
3. Report the pull request and the next step: "Once it is merged, run `/kw:design <ref>` again to
   hand the item to the engineers." Stop.

## 6. Hand it back: design-complete

Once the design is merged:

1. `kw_check_transition` with `design-complete`. Relay any refusal reasons verbatim.
2. `kw_transition` with `design-complete`, and a comment linking the merged design.
3. Report that the item is back in `ready`, unowned, in the engineers' queue (`/kw:review-queue`).
