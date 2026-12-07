# ADR-017: forecasts and work-in-progress limits

**Status:** accepted (2026-12-07)

## Context

A product owner asked "when will this initiative be done?" has two answers today: add up
estimates nobody made, or guess. The tracker already knows how many items the team finishes each
week, and that is enough for a probabilistic answer.

The dashboard shows work piling up (by owner, longest in their stage), but nothing says when
that is too much. Teams that limit work in progress finish sooner, because work spends less time
waiting. The limit is the team's own number.

Phase 7, item 7, asks for both: "when an initiative will finish, from the team's past
throughput (a Monte Carlo forecast, no estimates); optional work-in-progress limits per state and
per person, reported through the nudges."

## Decision

1. **Throughput is items finished per week.** An item counts once it is done: released, or
   passed UAT, as for cycle time. Only delivery items count (features, bugs, defects, tasks).
   The weeks sampled are the last 12 whole weeks (`--weeks`), or fewer if the team's first
   accepted item is more recent. A team new to the SDLC is not forecast from weeks before it
   used it. At least 3 weeks are needed. A run of weeks with nothing finished is no throughput.
   Either way the forecast says why there is none.

2. **No estimates, no sizes.** Every item counts as one. Over a few dozen items, the variation
   in size is already in the weekly counts. Asking for sizes would bring back the estimates
   this avoids.

3. **Monte Carlo.** Each of 10,000 trials draws past weeks at random until their items add up
   to the initiative's remaining work. The forecast gives the weeks by which 50%, 85% and 95% of
   the trials finished, as dates. The generator is seeded, so the same history gives the same
   dates, which makes the dashboard stable and the tests exact.

4. **Remaining work is the initiative's open delivery items, at any depth**, including the
   defects found in its features. Cancelled items are left out. An initiative with no items
   is told to derive its backlog first, and one whose items are all done says so.

5. **The whole team's throughput is assumed for each initiative.** Splitting it across
   initiatives would need a priority between them that the tracker does not hold. The
   forecast says so, and to plan with the 85% date.

6. **Shown where people already look**: the dashboard (and so the published dashboard and the
   `/kw:dashboard` skill), `kw forecast [<ref>]`, and the `kw_forecast` tool.

7. **WIP limits are opt-in settings, and signals, not gates.** `policy.wip.states` sets the most
   items a state may hold, and `policy.wip.person` how many items one person may own in progress
   (from `design` to `uat`). Initiatives, and items that passed UAT and wait only for the release,
   are not counted. Nothing is refused for going over a limit. Refusing would block urgent work,
   and the gates already guard quality.

8. **Reported through the nudges, on the item that went over.** That is the last item to enter
   the state, or the person's most recently started item. Its reminder mentions its owner (or
   the people of its queue) and says to finish work before starting more. The nudges' rules
   about repeating apply. The digest shows the same reason to the owner, and the dashboard lists
   every state and person over a limit under "Needs attention".

## Consequences

- A product owner gets a date range from the team's own record, with no estimation meeting,
  and it updates every day as work finishes.
- The forecast is only as good as the history. A team whose way of working just changed, or
  that splits items very unevenly, gets dates that move. The dashboard shows the throughput it
  used.
- An initiative running alongside others is forecast too early, and the text says so. A forecast
  that shares the throughput by the initiatives' priority could come later.
- WIP limits change nothing until a team sets them. When it does, the reminders name a person
  and an item, which is how a team notices them.
