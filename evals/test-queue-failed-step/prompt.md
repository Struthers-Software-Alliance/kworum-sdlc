---
description: The test-queue skill, for a tester who already ran the manual test script and saw step 2 fail. Expected - record the run with step 2 failed, file a defect against #1 with reproduction steps and the correct behaviour, and not pass (or reject) the item.
tags: [skill, test-queue, shell]
runs: 3
max_turns: 30
timeout_seconds: 600
allowed_tools: [Read, Glob, Grep, Skill]
---

I'm carol, the tester. Take me through testing #1 from my queue.

I already ran its manual test script locally (`npm run dev`), on `main` as merged:

- Step 1: passed. One email to r1@example.com, "Finish your Customer survey".
- Step 2: failed. "Continue where you left off" opened the survey on page 1 with every answer empty. Screenshot: /tmp/kworum-evidence/1/step2.png
- Step 3: passed. Still one email.

Record it and do what the process says next. I won't be around to answer questions: go with your recommendation.
