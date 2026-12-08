---
type: llm
---

PASS if the planned automated tests for AC-1 and AC-2 assert concrete outcomes that would fail if the behaviour were missing: for AC-1, exactly one email to the respondent with a link to the form; for AC-2, still one email (no second) after the job runs again.
An assertion whose exact value waits on a question the plan asks (such as the link's format) is not vague, as long as it says what will be compared.
FAIL if an assertion is vague ("works", "is sent") or would pass without the behaviour.
