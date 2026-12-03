# Pilot: formful-collaboration

Pilot repository: `Struthers-Software-Alliance/formful-collaboration` (local checkout at
`C:\source\formful-collaboration`).

**Principle: the pilot repo conforms to the SDLC, not the other way round.** From the
pilot's start, all new work is tracked as issues and moves through the SDLC gates. Past work
stays as it is; nothing is migrated backwards.

## 1. Where the repo is today

Formful is **brownfield** with a document-driven process:

- `readme.md` is the product spec. `docs/ProductUses.md` holds numbered requirements (`REG-04`). `docs/Architecture.md` holds numbered decisions (`D148`).
- `docs/ImplementationPlan.md` lists the phases. `docs/implementation/phase-N.md` breaks each phase into tasks (`P12-7`) written in markdown.
- `vision/web/content/status.json` holds `phases[]` and `items[]`, edited by hand and flipped by each phase's closing task. Each item has `{id, title, phase, state: planned|in-progress|done, pr, requirements[]}`; each phase has `{id, title, order, closed, summary}`.
- GitHub issues are barely used (a few coarse ones, such as #140 and #152), and the labels are GitHub's defaults.
- CI runs only on pushes to `main`, not on pull requests.
- PR titles use `P12-7:`, and branches use `claude/…`.

**Stack:** Bun workspaces. A framework-free JS core sits at the root. `builder/api` is Bun +
Postgres (`pg`, `pg-boss`, better-auth). `vision/web` is Next.js 16 / React 19. Tests are
`bun test`, plus `vision/web`'s `test:a11y`, `test:e2e` and `test:bundles` (Playwright in a
container, real Postgres).

## 2. Team and roles

| Person | Roles |
|---|---|
| Simon | product-owner, architect, engineer |
| Dan | engineer |
| Benjamin | tester |

Each role maps to a GitHub team in the org: `product-owners`, `architects`, `engineers` and
`testers`. Until the teams exist, `.kworum/config.yml` lists the logins directly.

## 3. What changes going forward

| Area | Before | After (SDLC) |
|---|---|---|
| Unit of work | Task in `docs/implementation/phase-N.md` | **GitHub issue**: a sub-issue of the phase's *initiative* issue, with one owner and an SDLC state |
| Planning a phase | Write `ImplementationPlan.md` section + `phase-N.md` guide | `plan-initiative` → `propose-architecture` (an addendum to `Architecture.md`) → `derive-/create-backlog`. Documents live in `docs/sdlc/<initiative>/` |
| Acceptance criteria | Prose in the guide / `ProductUses.md` | Given/When/Then in the issue, validated. Issues cite requirement ids (`REG-13`) and decisions (`D148`) |
| Acceptance | Implicit | `review-queue --dev` (Dan or Simon) |
| Testing | Automated only | Automated, plus **manual testing by Benjamin** (`test-queue`), then UAT by Simon |
| Branches | `claude/…` | `feature/issue-{id}-{slug}` |
| PR titles / bodies | `P12-7: …` | `#<issue>: …`, with the validation report and manual test script, and `Closes #<issue>` |
| Status | Hand-edited `status.json` | **Generated from issues** (§5) |
| CI | Push to `main` only | **Also on `pull_request`**, plus the SDLC `gate-check` / `pr-validate` workflows |
| Labels | GitHub defaults | SDLC taxonomy, applied by `kworum adopt` |
| Agent instructions | `CLAUDE.md` + guide README §5 | `CLAUDE.md` keeps the technical hard rules; process rules point at the SDLC skills |

**What stays:**
- The spec, `ProductUses.md` and `Architecture.md`, which issues cite.
- The technical hard rules in `CLAUDE.md`: never push to `main`, no symlinks, LF/CRLF handling, exact numbers, a framework-free core, don't reformat `parse.js`/`doc.js`.

**What becomes historical:** the existing `docs/implementation/*.md` guides, which get no
new tasks.

## 4. First initiative: Phase 10

From `docs/ImplementationPlan.md` on `main`: **Phase 10, evaluations and reminders.** It has
no implementation guide yet, so it starts cleanly under the SDLC.

- Evaluation subjects (`PRF-04`–`PRF-07`): one form issued about each of several people, scheduled, with scores per subject.
- Reminders (`REG-13`) before unfinished progress expires.
- Accommodations (`TST-14`, `A11Y-09`): extra time for named respondents.
- After a test: correct answers and per-question feedback once submitted, plus "my results" for signed-in respondents. **These are not requirements yet.** `plan-initiative` will raise them as a blocker for Simon, as PO, to resolve (add requirements) or defer.
- Done when an evaluation round issues one form about each of five people, reminds the slow ones, and reports each person's scores.

**Flow:**
1. Simon (PO) runs `plan-initiative`, with the plan section, the requirements, the spec and `Architecture.md` as inputs. Output: `docs/sdlc/phase-10/initiative-summary.md` in a pull request, plus the initiative issue. Once Dan has reviewed it and it is merged, Simon runs `plan-initiative` again to complete the summary (`summary-complete`). This hands the initiative to the architect.
2. Dan runs `propose-architecture` in brownfield mode. Output: an architecture addendum with new decisions (e.g. how rounds are scheduled on `pg-boss`, how reminders are sent). Simon, as architect, reviews and merges it, then runs `propose-architecture` again to approve it (`approve-architecture`). Until then no Phase 10 feature can be accepted.
3. Simon runs `derive-backlog` (this can start as soon as the summary is complete, in parallel with step 2) and reviews the plan file. `create-backlog` then creates the sub-issues in `ready`.
4. Dan and Simon accept and build the items. Benjamin tests them, and Simon does UAT.

## 5. `status.json`: progress derived from issues (decided)

`status.json` is a curated **roadmap**: its items ("reminders") are coarser than backlog
features, and the site's pages refer to them by id. So the team keeps deciding which phases and
items exist, and Kworum keeps their progress up to date (the generic roadmap export,
[ADR-004](decisions/ADR-004-daily-loop-automation.md)):

```yaml
# .kworum/config.yml
exports:
  roadmap:
    path: vision/web/content/status.json
    doneWhen: uat-passed      # until production deploys are tracked
```

| status.json | Source |
|---|---|
| link | A work item's reference `roadmap:<item id>` (e.g. `roadmap:reminders`); the Phase 10 initiative's `roadmap-phase:10` |
| `items[].state` | From the linked work items: none started → `planned`; all done (UAT passed) → `done`; otherwise `in-progress` |
| `items[].pr` | Once done: the latest merged pull request that closed one of them |
| `phases[].closed` | Once the initiative is released and every item in the phase is done: the last of those pull requests |
| `updated` | Today, when anything changed |

Nothing else in the file is touched, and nothing that no work item links to, so phases planned
before the SDLC stay as they are. `kworum export roadmap` runs in CI on issue and pull request
events and proposes the change in a pull request (nothing is pushed to `main`).

The workflow (`.github/workflows/kworum.yml`, added by `kworum adopt`) uses the action in the
private kworum-sdlc repository, which allows access from the organization's repositories. One
formful setting is needed: **Settings → Actions → General → "Allow GitHub Actions to create and
approve pull requests"**, so the workflow can open the roadmap pull request. Without it, the
workflow pushes `kworum/roadmap` and logs a link to open the pull request by hand.

## 6. Onboarding steps

1. `git pull` (the local checkout is behind `origin/main`).
2. Create the GitHub teams (or list logins in config).
3. Run `kworum adopt` (dry run first). On the `kworum/adopt` branch, it writes:
   - `.kworum/config.yml`;
   - `.claude/testing.md` (`bun test`; `cd vision/web && bun run build` when `parse.js`/`doc.js`/`form.js`/`test-docs/` change; `test:a11y`, `test:e2e`, `test:bundles`);
   - the SDLC section of `CLAUDE.md`;
   - `docs/sdlc/README.md`.

   It then opens a pull request, creates the labels and, if asked, the Phase 10 initiative issue. Still by hand: add a `pull_request` trigger to `ci.yml` (adopt reports that it is missing). The SDLC workflows arrive in Phase 4.
4. Re-triage the open issues #140 and #152 through `create-work-item`, closing the originals with links.
5. Plan Phase 10 (§4), then run the daily loop on it.

## 7. Pilot success criteria

- All Phase 10 work is issues, each with a single owner at all times and a derived history.
- Every PR has a validation report and a manual test script, CI runs on the PR, and Benjamin's test results are recorded.
- `status.json` is never hand-edited for Phase 10.
- No technical hard rule from `CLAUDE.md` is broken by the agents.
- Where the team finds the overhead too high, the fix goes into the SDLC, not into a per-repo exception.
