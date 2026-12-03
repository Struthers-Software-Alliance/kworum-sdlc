# ADR-003: Initiative planning is gated by merged stage documents

- **Status:** Accepted
- **Date:** 2026-12-03

## Context

The reference SDLC plans a body of work in stages: an Initiative Summary (what and why), then an
architecture proposal (how), then the backlog. Each stage is approved before the next relies on
it. Its key failure mode is generating dozens of work items while "who is the primary user?" is
still open.

Approval needs a record that tools can check, so that a skill, the CLI or a CI job all reach the
same answer (ADR-001). Two places could hold that record:

- **the pull request** that adds the document: reviewers, approvals, merge;
- **the initiative work item:** its state and audit trail.

Reading pull-request reviews well is backend-specific, and depends on branch protection that teams
configure differently. Recording approval only as a work-item transition would let someone
"approve" a document that nobody reviewed, or that is not in the repository at all.

## Decision

1. **Initiatives get their own transitions** in `config/gates.yml`. Feature transitions no longer
   apply to them:

   | Transition | From → to | Who | Requires | Next owner |
   |---|---|---|---|---|
   | `summary-complete` | intake → design | product owner | `document:initiative-summary` | the architect |
   | `revise-summary` | design → intake | architect, engineer | a comment; adds `needs-clarification` | whoever completed the summary |
   | `approve-architecture` | design → development | architect | `document:architecture-proposal` | whoever completed the summary |
   | `complete` | development → released | product owner | `children-done` | none |

2. **`document:<type>` means "merged and complete".** The document is found through the item's
   references: a path ending in `<type>.md`, or a folder that holds it, by convention
   `docs/sdlc/<initiative>/`. It is read from the **default branch** through
   `RepoProvider.readFile`, and must pass the document linter. Merging its pull request is
   therefore the review. Who must approve a merge stays with the team's branch protection, where
   it already lives.
3. **Work waits for the architecture.** `accept` requires `parent-started`: a feature whose parent
   is an initiative cannot enter development until the initiative's architecture is approved.
4. **The backlog waits for the summary.** `createBacklog` refuses while the parent initiative is in
   `intake`. It runs in `design` (in parallel with the architecture) or in `development`.
5. **Backlog creation is deterministic.** A skill writes a plan file
   (`docs/sdlc/<initiative>/backlog-plan.md`) and opens a pull request, where the architect and
   the tester review it. Then
   one tool call parses the file and validates everything: format, roles, blockers and cycles.
   It creates nothing if anything is wrong. It then creates the items in dependency order and
   writes each reference back into the file, so a failed run can be repeated. The references are
   committed to the review branch, so merging records the plan and its work items together.

## Consequences

- One rule set serves the agent, the CLI and future CI checks. The check reads the repository,
  not a label someone could add by hand.
- In local use (the memory backend), the working tree stands in for the default branch, since
  there is no review server.
- A team that does not want architecture review for small initiatives can drop
  `document:architecture-proposal` from `approve-architecture`, or `parent-started` from `accept`,
  in its `.kworum/gates.yml`.
- `RepoProvider` gained `readFile`, and `TrackerProvider` gained `comments` (so skills can read
  the question behind `revise-summary` or `reject`). Azure DevOps will need both (plan Phase 7).
