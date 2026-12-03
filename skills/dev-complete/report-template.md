# Validation Report: <ref> <title>

Work item: <ref>
Pull request: <filled in once it is open, or left out>
Work plan: docs/sdlc/work/<id>/plan.md

## Summary

<What changed, for whom, in two or three sentences.>

## Acceptance Criteria

| Criterion | Method | Result | Evidence |
|---|---|---|---|
| AC-1 Given …, when …, then … | automated + functional | pass | `src/reminders.test.ts`: sends one reminder 24h before expiry; run log below |
| AC-2 … | manual | to be run by the tester | Manual Test Script steps 3–5 |

## Automated Tests

Command: `<test command>`
Result: <passed / failed / skipped totals>

Added or changed:
- `<file>`: <test name> (AC-1)

## Functional Validation

<Per criterion: what was exercised (command, request, screen) and what was seen. Link evidence
under docs/sdlc/work/<id>/evidence/. What was not exercised, and why.>

## Manual Test Script

Setup: <environment, accounts, test data>

| Step | Criterion | Action | Expected result |
|---|---|---|---|
| 1 | AC-1 | … | … |

## Code Review

| Finding | Severity | Outcome |
|---|---|---|
| … | blocker / should-fix / nit | fixed in <commit> / kept: <why> / left to the engineer |

## Documentation

<Files updated, and what changed. "No documentation affected", with the reason.>

## Discrepancies and Decisions

<Where the work differs from the item as written, and the decisions taken while building. "None.">
