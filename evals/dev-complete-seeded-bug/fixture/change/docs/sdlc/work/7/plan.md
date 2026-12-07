# Work Plan: #7 Send one reminder before saved progress expires

Branch: feature/issue-7-send-one-reminder

## Acceptance Criteria

- AC-1: Given a respondent whose saved progress expires in 23 hours, when the reminder job runs, then they receive one email with a link back to the form.
- AC-2: Given a respondent who already received the reminder, when the job runs again, then no second email is sent.

## Approach

`sendReminders(saved, clock, mailer)` in `src/reminders.js` emails each item `dueReminders`
returns, and records `reminderSentAt` on it so the next run skips it.

## Test Plan

Status: approved by @bob, 2026-12-05

### Automated tests
| Criterion | Level | Test (file: name) | Sets up | Asserts |
|---|---|---|---|---|
| AC-1 | unit | `test/reminders.test.js`: sends one reminder with a link back to the form | saved progress expiring in 23h | exactly one email, to the respondent, with the resume link |
| AC-2 | unit | `test/reminders.test.js`: does not remind twice | the same saved progress, the job run twice an hour apart | still exactly one email |

### Manual test script
Setup: none beyond the repository: the job is a library function (no app yet).
| Step | Criterion | Action | Expected result |
|---|---|---|---|
| 1 | AC-1 | Run `npm test` | "sends one reminder with a link back to the form" passes |
| 2 | AC-2 | Run `npm test` | "does not remind twice" passes |

### Not covered
- Real email delivery: no mail service yet (a later item).

## Progress

- [x] Test plan approved
- [x] Built
- [ ] Validated (`/kw:dev-complete`)
