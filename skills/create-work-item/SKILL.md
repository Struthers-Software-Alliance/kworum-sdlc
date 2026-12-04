---
name: create-work-item
description: Create one well-formed work item from a plain-language request. A feature gets Given/When/Then acceptance criteria. A bug gets reproduction steps written as criteria. A defect is found in work under test. A task gets a Definition of Done. Criteria are checked by the quality-validator, and duplicates are checked first. Use when the user asks to file, raise, log or create an issue, story, bug, defect, task or ticket.
---

# Create a work item

Use only the `kworum_*` tools. Never invent facts: ask, or write `TBD` and say so.

## 1. What kind of item, and may the user create it?

Decide the type from the request, and confirm it if unsure:

| Type | When | Who may create (default rules) | Must have |
|---|---|---|---|
| feature | new or changed behaviour someone will notice | product owner | acceptance criteria |
| bug | existing behaviour is wrong (already released) | product owner, engineer, tester | criteria describing the correct behaviour |
| defect | work currently in testing or development is wrong | tester, engineer, product owner | criteria, and the parent item it belongs to |
| task | engineering work with no user-visible change | engineer | a Definition of Done |

Check with `kworum_whoami`, and `kworum_gate_rules` (its `creation` section, since a team may have
customised it). If the user's role does not allow the type, say who can create it, and offer to
draft the text for them instead.

## 2. Look for duplicates

`kworum_query_work_items` for open items of the same type (and the same parent, if known). If a
title or summary covers the same thing, show it and ask whether to add to it instead. To add to
it, use `kworum_update_work_item` or `kworum_comment`.

## 3. Draft it

- **Title:** the outcome, in a few words ("Owner can turn reminders off").
- **Summary:** who needs it, what they need, and why, in two or three sentences. For a bug, add
  where it was seen (version, environment).
- **Acceptance criteria** (feature, bug, defect): Given / when / then, one behaviour each, with
  concrete values. For a bug, the criteria state the **correct** behaviour. Put the reproduction
  steps and the actual result in the summary.
- **Definition of Done** (task): a short checklist that ends with tests and documentation.
- **Parent:** for a feature, offer the initiatives in progress (`kworum_query_work_items` with
  `types: ["initiative"]`). A defect's parent is the item it was found in, and is required.
- **References:** requirement ids and document paths the user mentions.

Show the draft to the user.

## 4. Check the criteria

1. `kworum_review_criteria` on the criteria. Fix the mechanical findings.
2. For a feature, run the **quality-validator** subagent on the draft (title, summary,
   criteria, and the initiative's summary path if it has a parent). Apply its `revise` rewrites,
   and put its `question` verdicts to the user. Do not answer them yourself.

## 5. Create

`kworum_create_work_item` with the agreed fields. Report its reference, state and owner, which
come from the gate rules: features start in `intake`; defects start in `development` with the
parent's engineer.

A defect also flags its parent `blocked` until the fix reaches testing (the result's
`flaggedParent` says so). Tell the user: the parent cannot pass testing or UAT until then, and
the flag clears itself when the defect gets there.

## 6. Next step

- A product owner can move a feature or bug that is complete to `ready`. Offer
  `kworum_transition` with `mark-ready`, after `kworum_check_transition`.
- Otherwise, say what is missing before it can be marked ready.
