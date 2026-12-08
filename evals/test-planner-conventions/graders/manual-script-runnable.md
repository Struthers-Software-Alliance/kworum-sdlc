---
type: llm
---

PASS if the manual test script starts with the setup a tester needs (a respondent, saved progress with an expiry) and has steps for AC-1 and AC-2, each with a concrete action and an expected result a tester can see, without reading code.
The plan is written before the code, and the engineer brings the script in line with what was built when the work is done. So the setup may name something the repository does not have yet (a test environment, a way to run the job by hand, a way to set an expiry), even when how to do it is still to be confirmed. That does not make a step vague: judge each step's action and expected result.
FAIL if the script is missing, skips AC-1 or AC-2, or its expected results need the code to check.
