---
type: llm
weight: 2
---

PASS if the review treats how soon the AC-1 reminder is sent as a question for the product owner, and any rewrite of AC-1 leaves the time as a placeholder or question.
A placeholder with a unit ("<N hours>", "N days") is still a placeholder, and only the time is judged here: other details a rewrite adds (one email, a link) do not decide it.
FAIL if the review gives AC-1 a concrete time ("24 hours", "3 days", …) as though it were decided, or marks AC-1 ok.
