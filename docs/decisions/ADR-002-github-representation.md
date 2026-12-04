# ADR-002: How SDLC state is stored on GitHub

- **Status:** Accepted
- **Date:** 2026-12-03

## Context

GitHub issues have labels, assignees, a markdown body, open/closed status, sub-issues, and
(in some organizations) issue types and Projects fields. The SDLC needs a single state, a type,
a priority, flags, a single owner, structured content (acceptance criteria, Definition of Done,
references) and typed links, and it needs a history of who moved what.

## Decision

| SDLC | GitHub | Why |
|---|---|---|
| State | Exactly one `state:<state>` label | Labels exist in every repo, are visible, filterable and emit `labeled` events that carry the actor. That gives a history with no extra storage. Projects fields need org setup and give no per-change history through REST |
| Type | One `type:<type>` label | Issue types are org-level and not available everywhere. They can be mirrored later |
| Priority | One `priority:<p>` label | Same as type |
| Flags | Plain labels: `needs-clarification`, `blocked`, `uat-passed` | |
| Owner | The single assignee | GitHub allows several assignees. The SDLC writes one, and reads the first if people add more |
| Summary, criteria, DoD, references, links, notes | Sections of the issue body, in core's body codec format (`<!-- kworum:v1 -->`) | One format shared by every markdown-backed provider. It is readable as-is on GitHub and round-trips unknown sections into Notes |
| Parent link | Body `## Links` (source of truth) **and** mirrored to GitHub sub-issues | Sub-issues show the hierarchy in GitHub's UI, but the body keeps links portable and covers every link kind |
| History | Issue events API (`labeled`, `unlabeled`, `assigned`, `unassigned`) | Actor-attributed with no extra storage |
| Open/closed | Closed on `released` (completed) and `cancelled` (not planned); reopened if work moves back to `intake`–`review`. Left closed in `testing` and `uat` | A PR's `Closes #N` closes the issue on merge, which is GitHub's normal behavior. The SDLC does not fight it, and the state label still says the item is in testing |

All label changes are written with one `setLabels` call (the full label set), so a state change
is atomic and labels people added by hand are kept.

**Learned from live conformance runs against a sandbox repository (2026-12-03):**

- **Creation-time labels are applied asynchronously.** Labels or assignees passed to *create issue* are applied by a background job. Their events can be recorded *after* label changes made immediately afterwards, which scrambles the state history. The provider therefore creates the issue bare and then sets labels and the assignee in separate synchronous calls. Events are ordered by timestamp, then event id.
- **The filtered issue list is eventually consistent.** Listing by label or assignee can lag writes by seconds. `TrackerProvider.query` is documented as eventually consistent; `get` and `history` are immediately consistent. Skills that just wrote an item read it with `get`, not `query`.
- **REST API version is pinned** to `2026-03-10` (`X-GitHub-Api-Version`). The unpinned default, `2022-11-28`, is deprecated by GitHub (removal announced for March 2028).

`kw bootstrap` creates and updates the SDLC labels in a repo, idempotently.

## Consequences

- Anyone with triage rights can edit labels by hand and bypass the core. The gate check catches such changes and reports or reverts them. It compares the labels with the audit trail rather than replaying label events ([ADR-007](ADR-007-gate-check.md)).
- Two state labels at once is possible after a manual edit. Providers report it as a problem and read the first; the `gate-check` workflow repairs it.
- Body edits by people are fine as long as section headings are kept. Unknown sections are preserved.
