# ADR-012: releases without deployments, and release notes

**Status:** accepted (2026-12-07)

## Context

`uat → released` is applied only by a successful deployment to the production environment
(ADR-009). A team that ships by tagging a version, by publishing a package or an app build, or
by deciding "this is 1.4" never releases anything. Its work stops at UAT, and what went out in
which version is not recorded anywhere. Every release also needs notes, which are written by
hand today.

## Decision

1. **One release trigger per repository**, `release.trigger` in `.kworum/config.yml`:
   - `deployment`: a successful deployment to `environments.production` (ADR-009, unchanged).
     This is the default when a production environment is configured.
   - `tag`: a tag that matches `release.tags` (default `v*`), pushed or made by publishing a
     GitHub release (the workflow listens for both, and a repeat changes nothing). It releases each item whose
     merged change the tagged commit includes, by the same test a deployment uses: the commit
     contains the merge commit of the item's latest pull request. An item that passes UAT after
     a tag is included by the next tag, which also contains its change, so no sweep is needed.
   - `manual`: `kw release <version>`, run by a person holding a role in `release.roles`
     (default `product-owner`). It releases every item that has passed UAT. This is the default
     without a production environment.

   One trigger, so `released` means one thing in a repository. A production deployment under
   `tag` or `manual` changes no state, and `kw release` under `deployment` or `tag` is refused
   with the setting to change.

2. **The same gate rule.** Every trigger applies the `release` rule (`uat → released`, which
   requires `flag:uat-passed`) as a system transition, so the gates and the gate check do not
   change. The rule's `trigger` is now `released`, meaning any release source.
   `deployed-to-production` is still read, with the same meaning. An item the tag or deployment
   includes that the rule refuses (still in testing, say) gets one warning, as in ADR-009.

3. **The version is recorded.** Each release's audit comment says the version (the tag,
   `kw release`'s version, or `<environment>@<commit>` for a deployment). It also carries a
   marker, `<!-- kworum:release <version> -->`, so the items of a version can be found again.

4. **Release notes** are generated from the items released in a version, by the marker. They
   are grouped: features, bug fixes, other changes (tasks). Defects are fixes to work in the same
   release, so they are left out. Each line is the title and a link to the item.
   - `kw release <version>` prints them, as does `kw release-notes <version>` afterwards.
   - Under `tag`, they are written into the GitHub release for the tag, and the release is
     created if there is none. The notes go between markers, so text a team or another tool
     wrote in the release is kept, and a rerun replaces only the notes. `release.notes: false`
     turns this off.

## Consequences

- A team without deployments can now reach `released`: by tagging, or by `kw release`. The
  dashboard's done count and cycle time then use `released`, as they do for teams that deploy.
- The workflow gains a `push` trigger for tags. A repository adopted earlier needs `kw adopt
  --force`, like every workflow change.
- Writing the GitHub release uses the workflow's `contents: write`, which it already has.
- A team that changes its trigger keeps the releases already recorded; only later releases
  follow the new trigger.
- Only GitHub publishes release notes (`RepoProvider.publishReleaseNotes`, optional). Other
  backends print them, for a changelog or a release page.
