# ADR-010: stale-item nudges

**Status:** accepted (2026-12-06)

## Context

The dashboard lists what needs attention: items blocked or waiting for clarification, the items
longest in their state, and items past their committed date. Someone has to open the dashboard
to see that list. Work that stalls quietly, such as a pull request nobody reviews or a ready
item nobody accepts, stays stalled until someone looks.

The plan's Phase 6 lists headless agents for triage and stale-item nudges. Triage needs a model.
Nudges do not: whether an item has waited too long is a fact in its history.

## Decision

1. **Opt-in, per repository.** `policy.nudges` in `.kworum/config.yml` turns reminders on;
   without it nothing is posted. Reminders mention people, and a team should choose that.
   `nudges: {}` uses the defaults.

2. **Three reasons**, from the same history the dashboard reads:
   - **Waiting:** an item has been in a state at least `after[state]` days. The defaults are
     ready 14, development 10, review 3, testing 5 and uat 7. A state with no limit is never
     nudged for waiting.
   - **Flagged:** an item has been `blocked` or `needs-clarification` for at least `flagged`
     days (default 7).
   - **Overdue:** an item is past its committed date (`overdue`, default on).

   Initiatives are never nudged: they are long-lived by design.

3. **For the person who can act.** The reminder mentions the item's owner. An item with no
   owner waits in a queue, so the reminder mentions the members of the roles of the
   transitions that have a queue from its state. For example, the engineers for a ready item
   waiting to be accepted. A state with no queue falls back to the transitions that move the
   item on without needing a comment, which leaves out rejections and cancellations: an unowned
   item in development goes to the engineers, through `submit-for-review`. The reminder names
   those transitions, but only the ones the item's flags let through: `submit-for-review` and
   `test-pass` refuse a blocked item, so its reminder names the open items that block it (its
   defects) and the state that unblocks it instead, or, flagged by hand with nothing open
   blocking it, says to remove the flag once the cause is resolved. An item waiting for clarification is asked
   for the answer first. An item in `review` also gets a pointer to `/kw:pr-review`.

4. **One comment per item, not repeated.** The comment lists every reason and carries a marker.
   An item is reminded again after `every` days (default 7). After a change to its state or
   flags, it is reminded as soon as it is due again.

5. **Run by the daily sweep.** The action's `nudges` step (input `nudges`, default on) runs
   `kw nudge` on the schedule and on manual runs. `kw nudge --dry-run` lists what it would do
   and writes nothing.

## Consequences

- Stalled work surfaces without anyone opening the dashboard. The thresholds are the team's.
- Mentions notify people. A team that finds them noisy raises the limits or removes
  `policy.nudges`.
- Triage, the other headless agent in the plan, still needs a model. It stays open.
