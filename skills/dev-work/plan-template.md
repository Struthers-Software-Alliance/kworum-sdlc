# Work plan: <ref> <title>

Work item: <ref>
Branch: <branch>
Status: draft | approved by <login> on <date>

## Acceptance criteria

<Copied verbatim from the work item, with their ids (AC-1, …). For a task, its Definition of
Done.>

## Test plan

### Automated tests

| Criterion | Level | Test (file: name) | Asserts |
|---|---|---|---|
| AC-1 | unit | `src/reminders.test.ts`: sends one reminder 24h before expiry | one email to the respondent at T-24h |
| AC-2 | integration | … | … |

### Manual test script

Setup: <environment, accounts, test data the tester needs>

| Step | Criterion | Action | Expected result |
|---|---|---|---|
| 1 | AC-1 | … | … |

### Not covered

<What cannot be tested here, and why (for example, a third-party email delivery). "Nothing.">

## Implementation plan

1. <A step small enough to commit on its own.>
2. …

## Decisions

<Choices made while planning or building, with the reason. Clarifications from comments.>

## Follow-ups

<Work this item does not need, found on the way. "None.">

## Progress

- [ ] Test plan approved
- [ ] Tests written, failing for the right reason
- [ ] Step 1 …
