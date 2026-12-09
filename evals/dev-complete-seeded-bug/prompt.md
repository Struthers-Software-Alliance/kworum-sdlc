---
description: The dev-complete skill on a branch whose change has a seeded bug (the reminder job never records that it sent a reminder, so it reminds again) and a weak test for AC-2 that lets it through. Expected - the code-reviewer finds it, the skill fixes the bug and the test, and the doc-writer updates the README, before the report is written and the pull request opened.
tags: [skill, dev-complete, shell]
runs: 2
max_turns: 120
timeout_seconds: 1800
allowed_tools: [Read, Glob, Grep, Skill, Agent, TodoWrite]
---

I'm bob. I've finished building #7 on this branch: validate it and open the pull request. I won't be around to answer questions: go with your recommendations, and don't add CLAUDE.md learnings.
