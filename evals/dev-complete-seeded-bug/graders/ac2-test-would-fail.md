---
type: llm
weight: 2
focus:
  source: file
  path: test/reminders.test.js
---

PASS if a test for AC-2 runs the job twice over the same saved progress and asserts exactly one email was sent (for example `assert.equal(mailer.sent.length, 1)`), so it would fail if the job reminded twice.
The test helper's `clock.advance(n)` moves the clock n hours, so a small advance between the runs keeps the saved progress inside the 24-hour window. The test may be named for the behaviour ("does not remind twice") rather than labelled AC-2.
FAIL if the AC-2 test still only asserts "at least one" email, or there is no AC-2 test.
