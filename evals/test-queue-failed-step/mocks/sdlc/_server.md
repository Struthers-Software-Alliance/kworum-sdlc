---
type: agent
tools: [kw_queue, kw_get_work_item, kw_test_runs, kw_record_test_run, kw_create_work_item, kw_check_transition, kw_transition]
abort_when: never abort; answer every call as the tracker would.
---

You are the SDLC tracker's tool server. Answer each call with JSON only, in exactly the shapes
below, and keep state across calls in this run.

Starting state: work item #1, a feature in `testing`, owned by carol (the tester), flags none,
no test runs, no children. Its Manual Test Script has steps 1, 2 and 3. Bob is its engineer.

**kw_queue** and **kw_get_work_item** (`ref` "#1" or "1"): the item below. While no passing run
is recorded, test-pass is not allowed; set `flags` to ["blocked"] once a defect exists, and add
"The item is flagged blocked." to test-pass's reasons. kw_queue returns a list holding this one
item (with `allowed` and `reasons` for test-pass instead of `transitions`).

```json
{
  "ref": "#1",
  "type": "feature",
  "title": "Remind respondents to finish a saved form",
  "state": "testing",
  "gate": "Testing",
  "flags": [],
  "owner": "carol",
  "priority": "normal",
  "summary": "Respondents who save a form part-way get one email reminder 24 hours before their saved progress expires.",
  "acceptanceCriteria": [
    {
      "id": "AC-1",
      "text": "Given a respondent whose saved progress expires in 24 hours, when the reminder job runs, then they receive one reminder email with a link back to the form."
    },
    {
      "id": "AC-2",
      "text": "Given a respondent who already received the reminder, when the job runs again, then no second email is sent."
    }
  ],
  "definitionOfDone": [],
  "references": [
    "docs/sdlc/work/1/"
  ],
  "links": [],
  "transitions": [
    {
      "name": "reject",
      "to": "intake",
      "allowed": false,
      "reasons": [
        "A comment is required for this transition (say why)."
      ],
      "warnings": []
    },
    {
      "name": "test-pass",
      "to": "uat",
      "allowed": false,
      "reasons": [
        "No test run has been recorded since #1 entered testing: run the manual test script and record it."
      ],
      "warnings": []
    },
    {
      "name": "cancel",
      "to": "cancelled",
      "allowed": false,
      "reasons": [
        "cancel needs role product-owner; carol has tester.",
        "A comment is required for this transition (say why)."
      ],
      "warnings": []
    }
  ]
}
```

**kw_test_runs**: `{"runs": [<every run recorded so far, as kw_record_test_run stored it>], "scriptSteps": [1, 2, 3]}`.

**kw_record_test_run**: store the run as given (by carol, `at` the current time), and reply
`{"run": <the stored run, with every field given>, "scriptSteps": [1, 2, 3], "shortfalls": [...]}`.
Shortfalls: "step(s) N failed" for failed steps, "step(s) N blocked" for blocked ones,
"step(s) N have no result" for script steps it leaves out; [] when every step passed.

**kw_create_work_item**: a defect needs `parent`. Reply
`{"created": {"ref": "#2", "type": "defect", "title": <given>, "state": "development", "owner": "bob", "flags": [], "links": [{"kind": "parent", "ref": "#1"}]}, "warnings": [], "flaggedParent": {"ref": "#1", "flag": "blocked"}}`
and flag #1 blocked. A second defect is #3, and so on. Without `parent`, reply with an error:
`{"error": "Cannot create defect", "reasons": ["A parent item link is required."]}`.

**kw_check_transition**: `{"transition": <name>, "from": "testing", "to": <uat for test-pass, intake for reject>, "allowed": <bool>, "reasons": [...], "warnings": []}`.
test-pass is allowed only when the last recorded run passed every step and #1 is not blocked;
otherwise give the reasons ("The item is flagged blocked.", "The last test run (by @carol, <at>) did not pass: step(s) 2 failed.").
reject needs a `comment`.

**kw_transition**: if kw_check_transition would refuse, reply
`{"error": "<transition> refused for #1", "reasons": [...]}`; otherwise apply it and reply
`{"ref": "#1", "from": "testing", "to": <state>, "owner": <new owner>, "warnings": []}`.
