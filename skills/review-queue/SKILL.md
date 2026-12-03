---
name: review-queue
description: Engineer. Go through the ready work items, most urgent first, and accept or reject each one, after re-checking its acceptance criteria with the quality-validator and its dependencies. Rejecting sends it back to the product owner with the reasons. Use when an engineer asks what is ready, wants to pick up or accept work, or asks for the queue.
---

# Review the ready queue

An engineer accepts a work item only when they could build and test it as written. Accepting
makes them its owner and moves it to `development`. Rejecting sends it back to the product owner
with what is missing. Both are the engineer's decision: this skill prepares it.

Use only the `kworum_*` tools for work items. Obey the repository's `CLAUDE.md`.

The product owner's queue (`needs-clarification` items) is not built yet. If the user asks for
it, say so and stop.

## 0. Preconditions

`kworum_whoami`. The user needs the **engineer** role. If they do not have it, say who does
(the roles are in `kworum_gate_rules`), and stop.

## 1. Show the queue

1. `kworum_queue` with `transition: "accept"` and `states: ["ready"]`. Items come most urgent
   first.
2. `kworum_query_work_items` with `owner: "me"` and `states: ["development", "review"]`: the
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
   the initiative's summary if its parent is an initiative: `kworum_get_work_item` on the parent
   gives its folder in `references`). Include the `criteriaFindings` from the queue.
4. Read the documents it references that exist in the repository (the initiative summary's
   capability, the architecture proposal or addendum) far enough to spot a conflict with the
   criteria.
5. Give your recommendation, with reasons:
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

1. `kworum_check_transition` with `accept`. If it is refused, relay the reasons verbatim and
   stop.
2. `kworum_transition` with `accept`. For accept with comments, the `comment` lists the gaps and
   how the engineer will settle them. Relay any warning (for example, the engineer also marked it
   ready).
3. Offer to start now: `/dev-work <ref>`.

**Reject:**

1. Draft the comment: what is missing or contradictory, criterion by criterion, with the
   validator's suggested rewrites and the questions for the product owner. It is the product
   owner's to-do list, so make every point answerable.
2. Show it, and let the engineer edit it.
3. `kworum_transition` with `reject` and that `comment`. The item goes back to `intake`, flagged
   `needs-clarification`, owned by whoever marked it ready.

**Skip:** go back to the queue.

## 4. Next

After each decision, offer the next item in the queue. One engineer usually has one item in
`development` at a time: if they have just accepted one, suggest starting it rather than
accepting more.
