---
type: llm
focus: mock_calls
weight: 2
---

Judge the kw_create_work_item call (the defect).
PASS if the defect has: a title naming the wrong behaviour; a summary with the steps to reproduce (the setup and the step that failed), the expected result (the survey opens on page 2 with the saved answers) and the observed result (page 1, answers empty), the environment and the version tested; and an acceptance criterion in Given/When/Then form stating the correct behaviour.
FAIL if any of these is missing, or the criterion restates the bug instead of the correct behaviour.
