{
  "states": {
    "intake": {
      "gate": "Intake",
      "terminal": false
    },
    "ready": {
      "gate": "Requirements",
      "terminal": false
    },
    "design": {
      "gate": "Design",
      "terminal": false
    },
    "development": {
      "gate": "Development",
      "terminal": false
    },
    "review": {
      "gate": "Development",
      "terminal": false
    },
    "testing": {
      "gate": "Testing",
      "terminal": false
    },
    "uat": {
      "gate": "UAT",
      "terminal": false
    },
    "released": {
      "gate": "Released",
      "terminal": true
    },
    "cancelled": {
      "gate": "Cancelled",
      "terminal": true
    }
  },
  "transitions": [
    {
      "name": "summary-complete",
      "from": [
        "intake"
      ],
      "to": "design",
      "by": [
        "product-owner"
      ],
      "types": [
        "initiative"
      ],
      "requires": [
        "document:initiative-summary"
      ]
    },
    {
      "name": "revise-summary",
      "from": [
        "design"
      ],
      "to": "intake",
      "by": [
        "architect",
        "engineer"
      ],
      "types": [
        "initiative"
      ],
      "requires": [
        "comment-required"
      ]
    },
    {
      "name": "approve-architecture",
      "from": [
        "design"
      ],
      "to": "development",
      "by": [
        "architect"
      ],
      "types": [
        "initiative"
      ],
      "requires": [
        "document:architecture-proposal"
      ]
    },
    {
      "name": "complete",
      "from": [
        "development"
      ],
      "to": "released",
      "by": [
        "product-owner"
      ],
      "types": [
        "initiative"
      ],
      "requires": [
        "children-done"
      ]
    },
    {
      "name": "mark-ready",
      "from": [
        "intake"
      ],
      "to": "ready",
      "by": [
        "product-owner"
      ],
      "types": [
        "feature",
        "bug"
      ],
      "requires": [
        "criteria-or-dod"
      ]
    },
    {
      "name": "request-design",
      "from": [
        "ready"
      ],
      "to": "design",
      "by": [
        "product-owner"
      ],
      "types": [
        "feature",
        "bug"
      ],
      "requires": []
    },
    {
      "name": "design-complete",
      "from": [
        "design"
      ],
      "to": "ready",
      "by": [
        "designer",
        "product-owner"
      ],
      "types": [
        "feature",
        "bug"
      ],
      "requires": []
    },
    {
      "name": "accept",
      "from": [
        "ready",
        "design"
      ],
      "to": "development",
      "by": [
        "engineer"
      ],
      "types": [
        "feature",
        "bug"
      ],
      "requires": [
        "criteria-or-dod",
        "no-needs-clarification",
        "dependencies-ready",
        "parent-started"
      ],
      "selfApproval": {
        "against": "ready",
        "policy": "warn"
      }
    },
    {
      "name": "reject",
      "from": [
        "ready",
        "design",
        "development",
        "testing"
      ],
      "to": "intake",
      "by": [
        "engineer",
        "tester"
      ],
      "types": [
        "feature",
        "bug",
        "defect",
        "task"
      ],
      "requires": [
        "comment-required"
      ]
    },
    {
      "name": "submit-for-review",
      "from": [
        "development"
      ],
      "to": "review",
      "by": [
        "engineer"
      ],
      "types": [
        "feature",
        "bug",
        "defect",
        "task"
      ],
      "requires": [
        "has-linked-pr",
        "not-blocked"
      ]
    },
    {
      "name": "rework",
      "from": [
        "review"
      ],
      "to": "development",
      "by": [
        "engineer"
      ],
      "types": [
        "feature",
        "bug",
        "defect",
        "task"
      ],
      "requires": []
    },
    {
      "name": "merge",
      "from": [
        "review"
      ],
      "to": "testing",
      "by": "automation",
      "types": [
        "feature",
        "bug",
        "defect"
      ],
      "requires": []
    },
    {
      "name": "merge-task",
      "from": [
        "review"
      ],
      "to": "uat",
      "by": "automation",
      "types": [
        "task"
      ],
      "requires": []
    },
    {
      "name": "test-pass",
      "from": [
        "testing"
      ],
      "to": "uat",
      "by": [
        "tester"
      ],
      "types": [
        "feature",
        "bug",
        "defect"
      ],
      "requires": [
        "not-blocked",
        "test-run-passed"
      ],
      "selfApproval": {
        "against": "development",
        "policy": "warn"
      }
    },
    {
      "name": "uat-pass",
      "from": [
        "uat"
      ],
      "to": "uat",
      "by": [
        "product-owner"
      ],
      "types": [
        "feature",
        "bug",
        "defect",
        "task"
      ],
      "requires": [
        "not-blocked"
      ],
      "selfApproval": {
        "against": "development",
        "policy": "warn"
      }
    },
    {
      "name": "release",
      "from": [
        "uat"
      ],
      "to": "released",
      "by": "automation",
      "requires": [
        "flag:uat-passed"
      ]
    },
    {
      "name": "cancel",
      "from": [
        "intake",
        "ready",
        "design",
        "development",
        "review",
        "testing",
        "uat"
      ],
      "to": "cancelled",
      "by": [
        "product-owner"
      ],
      "requires": [
        "comment-required"
      ]
    }
  ],
  "creation": {
    "initiative": {
      "initial": "intake",
      "roles": [
        "product-owner"
      ],
      "requires": [],
      "owner": "none"
    },
    "feature": {
      "initial": "intake",
      "roles": [
        "product-owner"
      ],
      "requires": [],
      "owner": "none"
    },
    "bug": {
      "initial": "intake",
      "roles": [
        "product-owner",
        "engineer",
        "tester"
      ],
      "requires": [],
      "owner": "none"
    },
    "defect": {
      "initial": "development",
      "roles": [
        "product-owner",
        "tester",
        "engineer"
      ],
      "requires": [
        "criteria-or-dod",
        "has-parent"
      ],
      "owner": "actorOf:development@parent",
      "blocksParent": {
        "flag": "blocked",
        "until": "testing"
      }
    },
    "task": {
      "initial": "development",
      "roles": [
        "engineer"
      ],
      "requires": [
        "criteria-or-dod"
      ],
      "owner": "actor"
    }
  }
}
