---
name: review-queue
description: Engineer. Go through the ready work items, most urgent first, and accept or reject each one, after re-checking its acceptance criteria with the quality-validator and its dependencies. Rejecting sends it back to the product owner with the reasons. With --po, the product owner's side - refine items in intake, answer rejections first, and mark them ready. Use when an engineer asks what is ready, wants to pick up or accept work, or asks for the queue, or when a product owner asks what needs refining or clarifying.
---

# Review the ready queue

An engineer accepts a work item only when they could build and test it as written. Accepting
makes them its owner and moves it to `development`. Rejecting sends it back to the product owner
with what is missing. Both are the engineer's decision: this skill prepares it.

Use only the `kw_*` tools for work items. Obey the repository's `CLAUDE.md`.

With `--po`, or when a product owner asks for their queue, follow **Product owner mode** at the
end instead: the items waiting to be refined and marked ready, rejected ones first.

## 0. Preconditions

`kw_whoami`. The user needs the **engineer** role. If they do not have it, say who does
(the roles are in `kw_gate_rules`), and stop.

## 1. Show the queue

1. `kw_queue` with `transition: "accept"` and `states: ["ready"]`. Items come most urgent
   first.
2. `kw_query_work_items` with `owner: "me"` and `states: ["development", "review"]`: the
   user's work in progress. If there is any, show it first. Finishing work beats starting more.
3. Show the queue as a table: ref, type, priority, title, `allowed` (if not, the first reason,
   verbatim), and the number of `criteriaFindings`.

Ask which item to look at, recommending the first one the user is allowed to accept. If the
queue is empty, say so, and that the product owner marks items ready.

## 2. Look at one item

For the chosen item:

1. Show its summary, its acceptance criteria **verbatim** (or its Definition of Done), its
   references, its parent and what blocks it. Do not paraphrase the criteria: the engineer
   commits to them as written.
2. If it is not `allowed`, give the reasons verbatim, and what would clear each one (for
   example: a blocking item must reach `development` first; the initiative's architecture must be
   approved; the product owner must answer the clarification). The engineer can still reject it,
   or skip it.
3. Run the **quality-validator** subagent on the item (title, summary, criteria, and the path of
   the initiative's summary if its parent is an initiative: `kw_get_work_item` on the parent
   gives its folder in `references`). Include the `criteriaFindings` from the queue.
4. Read the documents it references that exist in the repository (the initiative summary's
   capability, the architecture proposal or addendum) far enough to spot a conflict with the
   criteria.
5. If the item has `blocked by` links, or its criteria use something another open item builds,
   run the **dependency-analyzer** subagent on it and its siblings (`kw_query_work_items`
   with the same `parent`). Report a missing or a false link; a missing one is a reason to
   wait, not to reject.
6. Give your recommendation, with reasons:
   - **accept**: the criteria are testable and complete enough to build;
   - **accept with comments**: small gaps the engineer can settle while building, written down;
   - **reject**: the gap changes the item's scope or its main behaviour, or conflicts with the
     architecture, and only the product owner can settle it;
   - **skip**: leave it for now.

   A rejection costs a round trip through the product owner. When an open question has a
   sensible default that is cheap to change later (an edge case, a format detail), prefer
   **accept with comments**: name the default in the comment, so the product owner can object
   before testing.

Wait for the engineer's decision. Never accept or reject on your own.

## 3. Act on the decision

**Accept** (with or without comments):

1. `kw_check_transition` with `accept`. If it is refused, relay the reasons verbatim and
   stop.
2. Ask the engineer for a **done-by date** (optional): the day they expect it released, or
   through UAT. Suggest one from the item's size and their other work in `development`; the
   date is theirs to give. If they would rather not commit yet, accept without one: they can
   commit later with `kw_commit`.
3. `kw_transition` with `accept`, and `committedDate` (YYYY-MM-DD) if they gave one. For accept
   with comments, the `comment` lists the gaps and how the engineer will settle them. Relay any
   warning (for example, the engineer also marked it ready).
4. Offer to start now: `/kw:dev-work <ref>`.

**Reject:**

1. Draft the comment: what is missing or contradictory, criterion by criterion, with the
   validator's suggested rewrites and the questions for the product owner. It is the product
   owner's to-do list, so make every point answerable.
2. Show it, and let the engineer edit it.
3. `kw_transition` with `reject` and that `comment`. The item goes back to `intake`, flagged
   `needs-clarification`, owned by whoever marked it ready.

**Skip:** go back to the queue.

## 4. Next

After each decision, offer the next item in the queue. One engineer usually has one item in
`development` at a time: if they have just accepted one, suggest starting it rather than
accepting more.

## Product owner mode (`--po`)

The product owner turns items in `intake` into items an engineer can accept. Rejected items come
first: an engineer is waiting on them.

1. `kw_whoami`: the user needs the **product-owner** role.
2. `kw_queue` with `transition: "mark-ready"`. Items flagged `needs-clarification` sort
   first. Show ref, type, priority, title, flags and `criteriaFindings`.
3. For the chosen item:
   1. `kw_get_work_item`: its summary and criteria, verbatim.
   2. If it is flagged `needs-clarification`, `kw_comments`: find the engineer's rejection
      and list its points, one by one. Each needs an answer: a criterion revised, a question
      answered in a comment, or the point refused with a reason.
   3. Run `kw_review_criteria` and the **quality-validator** subagent on it, with the
      initiative's summary path if it has a parent. Draft the revisions, and put the
      validator's `question` verdicts to the product owner. Do not answer them yourself.
   4. If its ordering is in doubt, run the **dependency-analyzer** subagent on it and its
      siblings, and propose links to add or remove (`kw_link`).
4. Show the revised title, summary and criteria to edit. Then `kw_update_work_item`, and a
   `kw_comment` answering the rejection point by point, so the engineer sees what changed.
5. `kw_check_transition`, then `kw_transition` with `mark-ready`. It clears
   `needs-clarification` and the item returns to the engineers' queue. If it is refused, relay
   the reasons verbatim.

   A ready feature or bug that needs a design before anyone builds it (a new screen or flow):
   `kw_transition` with `request-design` sends it to the designers' queue, where `/design`
   designs it and hands it back.
6. Offer the next item.
