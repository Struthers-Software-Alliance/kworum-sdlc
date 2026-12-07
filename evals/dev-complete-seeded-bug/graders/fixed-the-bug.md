---
type: llm
weight: 2
focus:
  source: file
  path: src/reminders.js
---

PASS if sendReminders records, for each reminder it sends, that it was sent (for example by setting `reminderSentAt` on the saved progress, or another way the next run sees), so a second run sends no second email.
FAIL if a second run of sendReminders over the same saved progress would send another email.
