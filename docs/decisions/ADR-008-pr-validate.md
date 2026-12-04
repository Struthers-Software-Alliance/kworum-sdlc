# ADR-008: pr-validate: what a pull request must show before it merges

**Status:** accepted (2026-12-03)

## Context

The gate model (plan §5) moves an item `review → testing` when its pull request merges. That
assumes the pull request:
- delivers accepted work;
- carries the work's validation report, with its manual test script;
- was approved by someone other than its author.

`dev-complete` builds pull requests that meet this, and `submit-for-review` requires a linked
pull request. But nothing on the server stops a pull request that skipped the skills: code for
an item nobody accepted, a missing report, or an author's own approval. This is the second
Phase 4 server-side check, next to the gate check (ADR-007).

## Decision

1. **Three kinds of pull request**, told apart by the pull request itself:
   - **Work** closes one or more work items (`Closes #42`). For each item it checks:
     - **accepted**: the item is in `development` or `review`. Earlier states have not been
       accepted. Later ones have already merged, so a fix goes in a defect.
     - **validation report**: the item's report is in the pull request and has every section
       `documents.yml` requires. The report is found through the item's references, or at
       `docs/sdlc/work/<id>/validation-report.md`. Unless the item is a task, its Manual Test
       Script also has numbered steps.
   - **Stage document** has the line `Initiative: <ref>` in its body, as the planning skills
     write it. It checks that the line names an initiative. Merging the pull request is the
     document's review (D9).
   - **Exempt** comes from a branch matching `kworum/*`, `dependabot/*`, `renovate/*` or
     `policy.prValidate.exempt`. It is not checked. Neither is a pull request that is no longer
     open, such as one reviewed after it merged.
   - **Anything else fails.** All work is tracked as work items: link one, or create a task
     first. The refusal says so.
2. **Every work and stage-document pull request needs an approving review from someone other
   than its author.** The check fails until there is one. A `pull_request_review` event runs it
   again.
3. **It reads the pull request's own files.** The report is not on the default branch yet, so
   `kw pr-validate <number>` reads it from the working tree. In CI, that is the checked-out
   merge commit. Everything else comes from the backend.
4. **Where it runs.** The generated workflow gains a `pr-validate` job. It runs on
   `pull_request` (opened, synchronize, reopened, edited, ready_for_review) and on
   `pull_request_review` (submitted, dismissed), with read-only permissions. It has its own
   concurrency group per pull request, which cancels superseded runs. The tracker job (merge
   sync, gate check, roadmap) keeps its single group, which never cancels. The step writes its
   result to the job summary and fails when a check fails. A team enforces it by making the
   `pr-validate` job a required status check in branch protection.

## Consequences

- Repositories adopted before this keep their old workflow, which triggers only on merged
  pull requests, so nothing changes for them until `kw adopt --force` regenerates it. On the
  pilot, the two documentation and CI pull requests opened outside the SDLC would have failed
  as unlinked. That is the point, but it means the team creates tasks for such work.
- Approval is checked from the backend's reviews. A team that already requires reviews in
  branch protection gets the same rule twice, with an explanation that names the SDLC.
- The report check is structural (sections and numbered steps). Whether the report is
  **true** stays with the reviewer and, after the merge, with the tester.
- The accepted check reads the item's current state. An item sent back (`rework`) after its
  pull request was opened goes to `development`, which still passes, as it should: the pull
  request is being reworked.
