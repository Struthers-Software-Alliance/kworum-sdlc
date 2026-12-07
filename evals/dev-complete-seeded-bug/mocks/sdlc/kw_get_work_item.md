{
  "ref": "#7",
  "type": "feature",
  "title": "Send one reminder before saved progress expires",
  "state": "development",
  "gate": "Development",
  "flags": [],
  "owner": "bob",
  "priority": "normal",
  "summary": "The reminder job emails each respondent whose saved progress expires within 24 hours, once.",
  "acceptanceCriteria": [
    {
      "id": "AC-1",
      "text": "Given a respondent whose saved progress expires in 23 hours, when the reminder job runs, then they receive one email with a link back to the form."
    },
    {
      "id": "AC-2",
      "text": "Given a respondent who already received the reminder, when the job runs again, then no second email is sent."
    }
  ],
  "definitionOfDone": [],
  "references": [
    "docs/sdlc/work/7/"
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
      "name": "submit-for-review",
      "to": "review",
      "allowed": false,
      "reasons": [
        "No open or merged pull request references this item."
      ],
      "warnings": []
    },
    {
      "name": "cancel",
      "to": "cancelled",
      "allowed": false,
      "reasons": [
        "cancel needs role product-owner; bob has engineer.",
        "A comment is required for this transition (say why)."
      ],
      "warnings": []
    }
  ]
}
