---
name: dashboard
description: The SDLC dashboard - how work is flowing and how good it is, over the last 30 days or a period the user names - work in progress by state and owner, what needs attention, time in each stage, cycle time, test pass rate and escape rate, and when each initiative will be done, with what to act on first. Use when the user asks for the dashboard, metrics, how the team or the work is doing, cycle time, where work is stuck, the bottleneck, or when an initiative or the work will be finished.
---

# Dashboard

Report only, with the `kw_*` tools. Change nothing here.

## 1. Read

`kw_dashboard`, with `days` if the user named a period ("this week": 7; "this quarter": 90).
If the user only asked when an initiative or the work will be done, call `kw_forecast` instead,
with the initiative's `ref` if they named one, and show its `markdown`.
If it fails because the repository has no `.kworum/config.yml`, say the repository is not on
the SDLC yet, and stop.

## 2. Show

Show the `markdown` it returns as it is. Do not recompute or round the numbers differently.

## 3. Read it for the user

Then, in at most five bullets, say what stands out and who can act on it, most urgent first:

- **Blocked or waiting for clarification**, longest first: who owns the next step (the open
  defect's engineer for `blocked`, the product owner for `needs clarification`).
- **Past its committed date**: the owner can finish it, or move the date with the reason
  (`kw_commit`) so the team plans with the real one.
- **The bottleneck**: the stage with the longest median, or the most items waiting. Name the
  queue that drains it and its skill (`/kw:review-queue`, `/kw:test-queue`, `/kw:uat`).
- **Over a work-in-progress limit**: name the state or the person. Finishing work there comes
  before starting more: for a full `review`, reviewing pull requests; for a person, handing
  something on or finishing it.
- **Work piling up on one person** (`By owner`): suggest finishing before starting more.
- **Quality**: a first-time pass rate under about two in three, or any escape (problems found
  in UAT or after release). Say what that usually means: criteria too vague to test, or a
  manual test script that misses the change.
- **Commitment reliability** under about four in five: dates are set before the work is
  understood, or work is interrupted. Suggest committing after reading the criteria and the
  code, with room for review and testing.
- **Forecasts**: give each initiative's 85% date, the one to plan with. The dates assume the
  team's whole throughput goes to that initiative, so other open work moves them out. An
  initiative without work items needs its backlog (`/kw:plan`).
- **Too little data**: with fewer than five items done or tested in the period, say the numbers
  are not yet a trend.

Name items by reference. Do not blame people: the measures describe the flow, not anyone's
performance.
