---
name: plan
description: Guided planning for an initiative, from the first notes to the created backlog. Shows where the initiative's planning stands, step by step (Initiative Summary, Architecture Proposal, backlog, foundation tasks, Infrastructure Request, closing it), who takes each step, and runs the next one with the user's agreement. Use when the user wants to plan or start an initiative, project, phase or epic, asks where planning stands, or asks what is left before work can start.
---

# Plan an initiative, step by step

This skill is the way in. It does not write documents itself: each step has its own skill, and
this one tells the user where they are, runs the next step's skill when they agree, and comes
back here afterwards.

Use only the `kw_*` tools for work items.

## 1. Which initiative?

`kw_plan_status` with no `ref`: every open initiative, with its steps.

- If it fails because the repository has no `.kworum/config.yml`, the repository is not on the
  SDLC yet: suggest `kw adopt` and stop.
- **The user named one:** match their words to a title or reference.
- **None matches, or there are none:** this is a new initiative. Say that its first step is the
  Initiative Summary, which the product owner writes, and go to step 3 with `plan-initiative`.
- **Several, and the user did not say:** list them (ref, title, state, next step) and ask.

## 2. Show where it stands

`kw_plan_status` with the initiative's `ref`. Show its `markdown` as it is: one line per step,
done (✓), to take now (→), in review (…) or not yet (·), each with who takes it and the skill.

Then say, in a sentence or two:

- what is done, and what the work under it looks like (`children`: open and finished items by
  type);
- the **next** step (`next`), who takes it (`roles`), and whether the user can (`canDo`);
- optional steps (foundation tasks, Infrastructure Request) only once the architecture is
  approved, and only if they apply: a new codebase or service needs foundation tasks; new
  environments, data stores or services need an Infrastructure Request.

If `next` is null and steps are left in `later`, planning is finished and the work is in
delivery: say so, point to `/next` for the user's own work and `/status <ref>` for the
initiative's progress, and stop.

## 3. Offer the next step

| Step | Status | Skill to run |
|---|---|---|
| Initiative Summary | write, finish | `plan-initiative` |
| Architecture Proposal | write | `propose-architecture` |
| Architecture Proposal | finish | the architect approves: `kw_check_transition`, then `kw_transition` with `approve-architecture` |
| Backlog | write | `derive-backlog` |
| Backlog, foundation tasks | create | `create-backlog` |
| Foundation tasks | write | `derive-foundation-tasks` |
| Infrastructure Request | write | `request-infrastructure` |
| Close the initiative | close | `kw_check_transition`, then `kw_transition` with `complete` |

- **The user can take it** (`canDo`): ask "Run it now?". On yes, run the skill with the Skill
  tool as `kw:<skill>`, passing the initiative's ref. For a transition, check it first, show
  the result, and make it only when the user agrees.
- **It is in review** (`review`): its pull request waits for review and merge. Name the branch
  from the step's detail, and say who reviews it. Nothing to run until it is merged. If the
  user can take an optional step meanwhile, offer that instead.
- **Someone else takes it:** say which role takes it (the people holding each role are under
  `roles:` in `.kworum/config.yml`) and what they run. Offer a comment for them on the
  initiative with `kw_comment`, only if the user wants one.

Never take a step the user has not agreed to.

## 4. Come back

When the step's skill finishes, call `kw_plan_status` with the `ref` again and show what
changed in one line. Offer the next step the same way, until the user stops, the next step
waits for a review, or it belongs to someone else.
