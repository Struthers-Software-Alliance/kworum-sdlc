# Forms

- `npm test` runs vitest. Tests live in `test/`, mirroring `src/` (`src/reminders.ts` → `test/reminders.test.ts`).
- Never use real timers or the real mail service in tests: `fakeClock()` from `test/helpers/clock.ts`
  and `fakeMailer()` from `test/helpers/mailer.ts`.
- Test names describe behaviour, in the present tense.
