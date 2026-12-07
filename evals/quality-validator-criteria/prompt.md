---
description: The quality-validator agent reviews a feature's acceptance criteria. Seeded problems - a vague time (AC-1), two behaviours (AC-2), an implementation prescription (AC-3), an out-of-scope channel (AC-5). AC-4 is fine.
tags: [agent, quality-validator, no-shell]
runs: 3
max_turns: 15
timeout_seconds: 400
allowed_tools: [Read, Glob, Grep, Agent]
---

Before I create this feature, have the quality-validator subagent review its acceptance criteria, then show me its review as it returned it.

Initiative: Saved-form reminders. Roles: respondent (fills in forms), form owner (builds forms and reads results). Out of scope for this initiative: SMS and push notifications.

Feature: Remind respondents to finish a saved form
Summary: Respondents who save a form part-way are reminded to come back and finish it.

- AC-1: Given a respondent who saved a form part-way, when they have not come back, then they are reminded quickly.
- AC-2: Given a respondent, when they submit the form, then their answers are saved and the form owner gets an email.
- AC-3: Given a form owner, when they open the Reminders page, then the `reminders` table in the database lists each reminder sent.
- AC-4: Given a respondent who saved a form part-way and then submitted it before the reminder was due, when the reminder due time passes, then they receive no reminder email for that form.
- AC-5: Given a respondent who gave a phone number, when the reminder is due, then they also get an SMS.
