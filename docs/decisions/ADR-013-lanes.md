# ADR-013: lanes as settings

**Status:** accepted (2026-12-07)

## Context

The gate model has one lane: every feature, bug and defect is tested by hand against its manual
test script, then signed off in UAT by the product owner, one item at a time. That suits a team
with a tester and a product owner who tries each change. Many teams work otherwise:

- their automated tests are the testing, and nobody runs a manual script for a bug fix;
- the product owner does not sign off bug fixes, or signs off a release's items together;
- a production problem cannot wait in `intake` and `ready`, or for testing and UAT;
- a bug's severity matters beside its priority.

Changing `gates.yml` for these is possible, but a team must then understand the rule format
and keep its copy up to date. The common lanes should be settings.

## Decision

1. **Testing automated for chosen types**: `policy.testing.automated: [bug, …]`. When a
   merged item of such a type enters `testing`, it goes straight on to `uat`. Its owner is
   whoever readied it, as after `test-pass`. The condition is that its validation report is on
   the default branch and complete: every section, as pr-validate checks before the merge. A
   merge without one leaves the item in `testing` for a person to test, with a comment saying
   why. Passing CI is the branch protection's to require. With pr-validate and the CI required
   for merging, a merged change has passed both.

2. **UAT off for chosen types**: `policy.uat.skip: [bug, …]`. When an item of such a type enters
   `uat`, by `test-pass` or by the automated lane, it is marked `uat-passed` at once, and is
   released however the repository releases (ADR-012). The product owner's queue does not show
   it.

3. **Batched UAT is a way of working, not a lane**: `kw transition --all uat-pass` signs off
   every item in the product owner's UAT queue in one go, with one comment. Each item still
   goes through the gates, separation of duties included, and any refused are listed.
   `/kw:uat` offers it.

4. **How the settings work**: both lanes are rules with a new trigger, `entered`. Such a system
   rule is applied as soon as an item enters one of its from-states, after the transition that
   brought it there (`tests-automated`: `testing → uat`; `uat-waived`: `uat → uat`, adding
   `uat-passed`). The settings add them to the gate rules at load (`withLanes`), so a
   repository's own `gates.yml` gets them too. Each leaves its own audit comment, so the trail
   shows the shortcut, and the gate check counts it as a move like any other.

5. **Expedite**, for a bug that is a production problem. It is a gate rule, `expedite`
   (`intake` or `ready` → `development`), taken by an engineer or the product owner with a
   reason. It can be taken when the bug is created, on a bug already filed, or by
   `/kw expedite <why>`. The item is owned by whoever expedited it and flagged `expedited`.
   - On merge, `merge-expedited` (`review` → `uat`, adding `uat-passed`) applies instead of
     `merge`: of the merge rules for an item, the first whose requirements pass applies.
   - It is then released the way the repository releases.
   - Because the flag is added by a rule, the gate check reports a flag added by hand.
     `reject` removes it.
   - The dashboard lists expedited items, open or done in the period, for the team to review
     afterwards.

6. **Severity**: bugs and defects can have a severity: `critical`, `major` or `minor`.
   - It is stored like priority: a `severity:` label on GitHub, one at most.
   - It is shown beside priority, and orders the queues after priority.
   - Other types refuse it: priority is how soon, severity is how bad.

## Consequences

- Teams change lanes in `.kworum/config.yml`, and `kw doctor` and the gate rules show the
  result. `gates.yml` stays the product's.
- An automated or waived step is a system transition: its audit comment says "by automation",
  and names the setting.
- The dashboard counts items done when `uat-passed`, as before, so a waived UAT counts at once.
  Testing time is near zero for automated types, which is true.
- The rules are per type, not per item. A team that wants one bug tested by hand while bugs are
  automated rejects it back, or moves the setting.
