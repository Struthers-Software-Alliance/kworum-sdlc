# ADR-009: deployments: where to test, and what is released

**Status:** accepted (2026-12-03)

## Context

The gate model (plan §5) ends at `uat → released`, a system transition that needed UAT to have
passed. Nothing performed it: a team that tracks no deployments stops at UAT, and the dashboard
counts an item as done when its UAT passes (metrics.ts). Phase 3 also left the tester to find
out where a merged change could be tested (open question 4).

A team with environments has a better signal: the deployment. A successful deployment to the
test environment says where, and at which version, the merged change can be tried. One to
production is the release.

## Decision

1. **The environments are the ones in `.kworum/config.yml`** (`environments.test`,
   `environments.production`, already asked by `kw init` and `kw adopt`). A deployment to any
   other environment (a preview, for example) changes nothing.

2. **A deployment includes an item's change** when the deployed commit contains the merge commit
   of the item's latest merged pull request. The repository provider answers it
   (`includesCommit`: on GitHub, a compare of the two commits). Deploying a later commit
   includes every earlier merge, so one deployment can cover many items.

3. **To the test environment: one note per item and environment.** Each item in `testing` or
   `uat` whose change the deployment includes gets a comment ("deployed: `staging` at `abc1234`
   (url) includes this item's change (#12). Test it there."), with a marker so a later
   deployment does not repeat it. No state changes: testing still ends with a recorded test run
   (ADR-006). `test-queue` and `uat` use the note to pick the environment and version.

4. **To production: the gate rules decide.** A transition rule with
   `trigger: deployed-to-production` (the default `release`, `uat → released`, which requires
   `flag:uat-passed`) is applied, as a system transition, to each item the deployment includes.
   An included item the rules refuse, or that no rule moves (still in `testing`, say), is in
   production before it was done. It gets one warning comment, and stays where it is.

5. **Three ways in, all idempotent:**
   - the `deployment_status` event (state `success`) in the generated workflow;
   - the action's `deployment-environment` input, for a team's own deploy workflow to report a
     deployment directly. A deployment made with a workflow's own `GITHUB_TOKEN` may start no
     other workflow, so this is the dependable path;
   - the daily sweep, which applies the latest successful deployment to each environment. So an
     item whose UAT passes after it was deployed is released within a day, without a new
     deployment.

   The CLI is `kw deployed --environment <name> --sha <commit> [--url <url>]`, or `kw deployed`
   for the sweep.

## Consequences

- Cycle time and the dashboard's done count use `released` for teams that deploy, unchanged for
  those that do not (done stays "released or UAT passed, whichever came first").
- A team without a production environment configured never releases by deployment; it can still
  close work at UAT.
- Releasing by deployment trusts the deploy pipeline's success status. A failed or pending
  deployment does nothing.
- The pilot has no deployments yet (open question 4): this is built and tested on the memory
  backend and the sandbox, and switches on for formful when it deploys to `staging` or
  `production`.
