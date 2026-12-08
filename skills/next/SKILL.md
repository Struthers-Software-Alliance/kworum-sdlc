---
name: next
description: The one place to start. What should I do now? A role-aware view for engineers, testers, the product owner and the architect - the queues the user's roles act on, most urgent first, then their own unfinished work and what they can do with each item - ending with the one thing to do next, which it offers to run. Use when the user asks what to do next, what is waiting for them, for their queue, or how to get started.
---

# What next

Read with the `kw_*` tools and change nothing yourself: the work is done by the skill for
it, which this one offers to run at the end.

## 1. Read

`kw_next`. It returns the user's login and roles, each **queue** their roles act on (with the
items they own or nobody owns, most urgent first, and whether they may act on each now), and
their other unfinished items (`mine`), with what they can do on each (`canDo`) and why not
(`blocked`).

If it fails because the repository has no `.kworum/config.yml`, say the repository is not on the
SDLC yet, and stop.

Then `kw_review_queue`: other people's pull requests waiting for the user's review.

## 2. Show

Start with **finishing**: the user's own items in `development` or `review` come before anything
new. Reviews come next: a pull request waiting for review holds up a teammate's work. Then each queue, under its label, as a short table: ref, priority, type, title, and, if the
user cannot act on it yet, the first reason verbatim.

For each queue, name the skill that works it:

| Queue (transition) | Skill |
|---|---|
| Ready to accept (`accept`) | `/review-queue` |
| Ready to test (`test-pass`) | `/test-queue` |
| Waiting for UAT (`uat-pass`) | `/uat` |
| To refine and mark ready (`mark-ready`) | `/review-queue --po` |
| Designs to finish (`design-complete`) | `/design` |
| Initiative Summaries to finish (`summary-complete`) | `/plan` |
| Architecture proposals to approve (`approve-architecture`) | `/plan` (review and merge the proposal's pull request, then `kw_transition` with `approve-architecture`) |
| Initiatives to close (`complete`) | `/plan` (`kw_transition` with `complete`) |
| Pull requests to review (`kw_review_queue`) | `/pr-review <number>` |

For the user's own items, map what they can do:

- in `development`: `/dev-work <ref>` to continue, or `/dev-complete <ref>` when it is built;
- in `review`: their pull request is waiting for review and merge; `rework` if review sent it
  back;
- flagged `blocked`: the defect it waits for (`kw_query_work_items` with `parent: <ref>` and
  `types: ["defect"]`), and its owner.

For a product owner or architect, also `kw_plan_status` with no `ref`: each open initiative
whose `next` step the user can take (`canDo`) is a line, "<ref> <title>: <next step>", worked
with `/plan`.

## 3. Recommend, and offer to run it

End with **one** next action and the skill for it: the user's most urgent unfinished item,
else the first item they may act on in the most urgent queue, else an initiative's next planning
step. If there is nothing, say so, and who has the work in front of them (for example, items
waiting in testing for the tester), and stop.

Then ask "Run it now?". On yes, run that skill with the Skill tool as `kw:<skill>` (for example
`kw:dev-work` with the item's ref), and let it do the work. Where the action is a transition
rather than a skill, call `kw_check_transition` first, show the result, and make it with
`kw_transition` only when the user agrees. On no, stop: the user has the list.

Nothing on the SDLC yet, or the user asks how to begin? Planning starts with `/plan`; one piece
of work starts with `/create-work-item`.
