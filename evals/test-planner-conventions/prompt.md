---
description: The test-planner agent plans tests for a feature in a small repository with its own conventions (test/ mirrors src/, fakeClock and fakeMailer helpers). AC-3 is vague and must come back as a question.
tags: [agent, test-planner, no-shell]
runs: 3
max_turns: 20
timeout_seconds: 500
allowed_tools: [Read, Glob, Grep, Agent]
---

The repository is the current working directory. Have the test-planner subagent plan the tests for this work item, then show me its plan as it returned it.

Work item #7: Send one reminder before saved progress expires
Summary: The reminder job (`sendReminders` in `src/reminders.ts`, not built yet) emails each respondent whose saved progress expires within 24 hours, once.

- AC-1: Given a respondent whose saved progress expires in 23 hours, when the reminder job runs, then they receive one email with a link back to the form.
- AC-2: Given a respondent who already received the reminder, when the job runs again, then no second email is sent.
- AC-3: Given the reminder email, when the job sends it, then it reaches the respondent promptly.
