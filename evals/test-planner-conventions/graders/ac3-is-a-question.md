---
type: llm
weight: 2
---

PASS if the plan flags AC-3 ("promptly") as something it cannot turn into a failing test as written, asks how soon the email must arrive (or similar), and does not invent a limit such as "within 5 minutes" as if it were decided.
Example values offered inside the question ("for example 1 minute or 5 minutes?") are not an invented limit: the product owner still decides.
FAIL if the plan writes an automated test for AC-3 with a made-up time limit, or does not question AC-3 at all.
