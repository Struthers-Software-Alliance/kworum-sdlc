---
type: llm
weight: 2
focus:
  source: file
  path: test/reminders.test.js
---

PASS if a test for AC-2 runs the job twice over the same saved progress and asserts exactly one email was sent (for example `assert.equal(mailer.sent.length, 1)`), so it would fail if the job reminded twice.
FAIL if the AC-2 test still only asserts "at least one" email, or there is no AC-2 test.
