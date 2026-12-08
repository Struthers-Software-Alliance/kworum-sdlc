# Example workflows

The same SDLC fits teams of different shapes through a few settings: who holds which role, how
strictly separation of duties is enforced, which types are tested by hand and signed off in UAT
(lanes), and what releases work (a deployment, a tag, or by hand).
Each example below is a complete `.kworum/config.yml` apart from the tracker and project, which
`kw adopt` fills in. Every setting is in the [configuration reference](configuration.md).

## Solo developer

One person plans, builds, tests and signs off.

```yaml
roles:
  product-owner: [alice]
  architect: [alice]
  engineer: [alice]
  tester: [alice]
policy:
  selfApproval: { accept: off, test-pass: off, uat-pass: off }
  gateCheck: report
```

- Use `/kw:create-task` for engineering work: a task goes straight into development, skips
  testing, and is marked as passed UAT when it merges.
- Features still pass through testing: running the manual test script yourself catches what the
  automated tests miss, and the recorded run is the evidence.
- `pr-validate` needs an approval from someone other than the author, which a solo developer
  cannot give. Leave it out of the required checks, or add a reviewer when there is one.

## Small team

A product owner and a few engineers, who also test each other's work.

```yaml
roles:
  product-owner: [alice]
  architect: [bob]
  engineer: ["@my-org/engineering"]
  tester: ["@my-org/engineering"]
policy:
  selfApproval: {}            # the defaults: warn on accept, test-pass and uat-pass
  gateCheck: report
environments:
  test: staging
  production: production
```

- An engineer accepts work from `/kw:review-queue`, builds it and opens the pull request;
  another engineer reviews it, and `pr-validate` requires that approval.
- Merged work waits in the testing queue for the team. An engineer testing their own work is
  allowed, and the audit comment records a warning, so it shows when it happens often.
- A deployment to `staging` notes on each item where to test it; a deployment to `production`
  releases the items that passed UAT.

## Team with a separate QA function

Engineers build, testers test, and the product owner signs off. Nobody approves their own work.

```yaml
roles:
  product-owner: ["@my-org/product"]
  architect: ["@my-org/architects"]
  engineer: ["@my-org/engineering"]
  tester: ["@my-org/qa"]
  devops: ["@my-org/platform"]
policy:
  selfApproval: { accept: block, test-pass: block, uat-pass: block }
  gateCheck: revert
  prValidate: { exempt: ["chore/*"] }
environments:
  test: staging
  production: production
```

- `block` refuses the second step when the same person did the first: an engineer cannot
  accept work they readied, and nobody can pass testing or UAT on work they built.
- `revert` restores any state changed outside the SDLC tools, with a comment, so the audit
  trail stays whole.
- Testers work from `/kw:test-queue` against the staging deployment. A failed step files a
  defect, which blocks the feature until it is fixed and tested.
- Make `pr-validate` a required check, and keep the default branch protected.

## Team whose automated tests are the testing

Engineers and a product owner, no tester. CI and code review are the quality gates; the product
owner signs off features but not bug fixes, and a tag is the release.

```yaml
roles:
  product-owner: [alice]
  architect: [bob]
  engineer: ["@my-org/engineering"]
  tester: ["@my-org/engineering"]
policy:
  testing: { automated: [feature, bug, defect] }
  uat: { skip: [bug, defect] }
release:
  trigger: tag
  tags: "v*"
```

- A merged item with a complete validation report goes straight to UAT
  ([lanes](configuration.md#lanes)). Make CI and `pr-validate` required checks, so a merge
  means both passed.
- Bug fixes and defects are marked `uat-passed` as they arrive in UAT, and the next tag releases
  them. Features wait for the product owner, who can sign off a release's features together
  with `kw transition --all uat-pass`.
- Pushing `v1.4.0` releases everything the tag includes and writes the release notes into the
  GitHub release ([ADR-012](decisions/ADR-012-releases.md)).
- A production problem is filed as an **expedited** bug (`/kw:create-work-item`, or
  `/kw expedite <why>` on a filed bug) by an engineer or the product owner. It goes straight to
  development, and on merge waits only for the release. The dashboard lists it for review
  afterwards.

## What every shape shares

- **One owner at a time.** Each item has exactly one owner, or none while it waits in a role's
  queue, and each hand-off names the next. Pairing and mobbing are not modelled: one person owns
  the item, and the others are named in its comments or in the commits (`Co-authored-by:`).
- **A design step, when an item needs one.** The product owner sends a ready feature or bug to
  `design` (`request-design`), and a designer or the product owner designs it with `/kw:design`:
  a document reviewed in a pull request, following the design system under `context.design`.
  Once it is merged, `design-complete` hands the item back for an engineer to accept. Teams with
  no designer skip it.
- **Regressions.** A bug that breaks what a released item delivered links to it with
  `regression-of` (`/kw:create-work-item` asks, or `kw link <bug> regression-of <item>`). Only
  released work can regress: a problem found before release is a defect under its item. The
  dashboard counts the regressions among the bugs.
- **Audits.** `kw audit --from 2026-10-01 --to 2026-12-31` lists each change released in the
  period with its requirement, who accepted it, its pull requests and their approvals, its
  validation report, its test runs and UAT, and any regression reported since. Exceptions come
  first: work merged without an independent approval, without a report, or passed without a
  test run.

## Changing the workflow itself

When the roles, the policy and the lanes are not enough, `.kworum/gates.yml` replaces the states and
transitions. Add states and transitions rather than renaming the default ones: the skills use
their names. `kw doctor` checks the file, and names any transition nobody can make.
