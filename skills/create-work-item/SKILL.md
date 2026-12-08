---
name: create-work-item
description: Create one well-formed work item from a plain-language request. A feature gets Given/When/Then acceptance criteria. A bug gets reproduction steps written as criteria. A defect is found in work under test. A task gets a Definition of Done. Criteria are checked by the quality-validator, and duplicates are checked first. Use when the user asks to file, raise, log or create an issue, story, bug, defect, task or ticket.
---

# Create a work item

Use only the `kw_*` tools. Never invent facts: ask, or write `TBD` and say so.

## 1. What kind of item, and may the user create it?

Decide the type from the request, and confirm it if unsure:

| Type | When | Who may create (default rules) | Must have |
|---|---|---|---|
| feature | new or changed behaviour someone will notice | product owner | acceptance criteria |
| bug | existing behaviour is wrong (already released) | product owner, engineer, tester | criteria describing the correct behaviour |
| defect | work currently in testing or development is wrong | tester, engineer, product owner | criteria, and the parent item it belongs to |
| task | engineering work with no user-visible change | engineer | a Definition of Done |

Check with `kw_whoami`, and `kw_gate_rules` (its `creation` section, since a team may have
customised it). If the user's role does not allow the type, say who can create it, and offer to
draft the text for them instead.

## 2. Look for duplicates

`kw_query_work_items` for open items of the same type (and the same parent, if known). If a
title or summary covers the same thing, show it and ask whether to add to it instead. To add to
it, use `kw_update_work_item` or `kw_comment`.

## 3. Draft it

- **Title:** the outcome, in a few words ("Owner can turn reminders off").
- **Summary:** who needs it, what they need, and why, in two or three sentences. For a bug, add
  where it was seen (version, environment).
- **Acceptance criteria** (feature, bug, defect): Given / when / then, one behaviour each, with
  concrete values. For a bug, the criteria state the **correct** behaviour. Put the reproduction
  steps and the actual result in the summary.
- **Definition of Done** (task): a short checklist that ends with tests and documentation.
- **Parent:** for a feature, offer the initiatives in progress (`kw_query_work_items` with
  `types: ["initiative"]`). A defect's parent is the item it was found in, and is required.
- **References:** requirement ids and document paths the user mentions.
- **Regression** (bug): if it breaks something that worked in a release, find the released item
  that delivered that behaviour (`kw_query_work_items` with `states: ["released"]`) and ask the
  user to confirm it. Pass it as `regressionOf`: the dashboard and the compliance export
  (`kw audit`) report it against that item.
- **Severity** (bug, defect): `critical` (data loss, security, or nobody can work), `major` (a
  main flow is broken, with a workaround or not), `minor` (cosmetic, or an edge case). Ask if it
  is not clear. Priority is how soon; severity is how bad.

Show the draft to the user.

**A production problem that cannot wait.** If a bug is hurting people in production now, ask
whether to **expedite** it. Only an engineer or the product owner can, and they must give a
reason. An expedited bug skips intake, testing and UAT: it goes straight to development, owned
by its creator, and once merged it waits only for the release. It stays flagged `expedited`,
and the dashboard lists it so the team can review it afterwards. Say this before they choose.
Do not suggest expediting for anything that can wait a day.

## 4. Check the criteria

1. `kw_review_criteria` on the criteria. Fix the mechanical findings.
2. For a feature, run the **quality-validator** subagent on the draft (title, summary,
   criteria, and the initiative's summary path if it has a parent). Apply its `revise` rewrites,
   and put its `question` verdicts to the user. Do not answer them yourself.

## 5. Create

`kw_create_work_item` with the agreed fields (to expedite: `expedite: true` and the reason as
`comment`). Report its reference, state and owner, which come from the gate rules: features
start in `intake`; defects start in `development` with the parent's engineer; an expedited bug
starts in `development` with its creator, who can start on it now with `/kw:dev-work`.

A defect also flags its parent `blocked` until the fix reaches testing (the result's
`flaggedParent` says so). Tell the user: the parent cannot pass testing or UAT until then, and
the flag clears itself when the defect gets there.

## 6. Next step

- A product owner can move a feature or bug that is complete to `ready`. Offer
  `kw_transition` with `mark-ready`, after `kw_check_transition`.
- Otherwise, say what is missing before it can be marked ready.
