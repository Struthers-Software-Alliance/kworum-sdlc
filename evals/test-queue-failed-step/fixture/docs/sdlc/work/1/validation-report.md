# Validation Report: #1 Remind respondents to finish a saved form

Work item: #1
Pull request: #14
Work plan: docs/sdlc/work/1/plan.md

## Summary

Respondents who save a form part-way now get one email reminder 24 hours before their saved
progress expires, with a link back to where they stopped.

## Acceptance Criteria

| Criterion | Method | Result | Evidence |
|---|---|---|---|
| AC-1 Given a respondent whose saved progress expires in 24 hours, when the reminder job runs, then they receive one reminder email with a link back to the form. | automated + functional | pass | `test/reminders.test.ts`: sends one reminder with a resume link |
| AC-2 Given a respondent who already received the reminder, when the job runs again, then no second email is sent. | automated | pass | `test/reminders.test.ts`: does not remind twice |

## Automated Tests

Command: `npm test`
Result: 84 passed, 0 failed

Added or changed:
- `test/reminders.test.ts`: sends one reminder with a resume link (AC-1)
- `test/reminders.test.ts`: does not remind twice (AC-2)

## Functional Validation

Ran the job locally against seeded data and read the email in the local mailbox (Mailpit).

## Manual Test Script

Setup: run the app locally (`npm run dev`), seed a respondent with saved progress
(`npm run seed:reminders`: respondent r1@example.com, form "Customer survey", saved on page 2,
expiring in 23 hours), and open the local mailbox at http://localhost:8025.

| Step | Criterion | Action | Expected result |
|---|---|---|---|
| 1 | AC-1 | Run the reminder job: `npm run job:reminders` | The mailbox shows one email to r1@example.com, "Finish your Customer survey" |
| 2 | AC-1 | Open the email and click "Continue where you left off" | The survey opens on page 2 with the answers saved earlier filled in |
| 3 | AC-2 | Run `npm run job:reminders` again | The mailbox still shows one email to r1@example.com |

## Code Review

| Finding | Severity | Outcome |
|---|---|---|
| None. | | |

## Documentation

No documentation affected: the reminder has no settings yet.

## Discrepancies and Decisions

None.
