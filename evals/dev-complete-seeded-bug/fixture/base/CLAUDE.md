# Forms

- `npm test` runs the tests (`node --test test/*.test.js`). Tests live in `test/`, mirroring `src/`
  (`src/reminders.js` → `test/reminders.test.js`).
- Never use real timers or the real mail service in tests: `fakeClock()` from
  `test/helpers/clock.js` and `fakeMailer()` from `test/helpers/mailer.js`.
- Test names describe behaviour, in the present tense.
- There is no app to run yet: the reminder job is a library function, called by the scheduler
  in a later item.
