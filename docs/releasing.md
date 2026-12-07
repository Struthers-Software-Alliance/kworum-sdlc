# Releasing

Kworum SDLC is released as one version: the `kw` CLI, the `sdlc` MCP server, the Claude Code
plugin and the GitHub Action. A release is the git tag `v<version>` (for example `v0.2.0`) and a
GitHub release whose notes are the version's section of [CHANGELOG.md](../CHANGELOG.md). Nothing
is published to npm.

The version lives in one place: `version` in the root `package.json`. `npm run bundle` builds it
into `bin/` and writes it into `.claude-plugin/plugin.json`, which Claude Code reads as is; run
from source, the code reads it from `package.json`. The packages under `packages/` are internal
and never released, so their versions stay `0.0.0`.

## Why releases

- **The action.** `kw adopt` pins the workflow's action to the release of the `kw` that wrote it
  (`Struthers-Software-Alliance/kworum-sdlc@v0.2.0`). A repository's checks change only when a pull
  request moves the pin, never because something merged here. `kw doctor` warns about a workflow
  on a branch, or on a release other than its own `kw`.
- **The plugin.** Claude Code keeps the copy of a plugin it installed until the `version` in
  `.claude-plugin/plugin.json` changes. Releasing a new version is what brings the plugin's
  changes to people who have it.
- **The CLI.** Each release carries the CLI as an npm package file, `kworum-sdlc-<version>.tgz`
  (`npm pack`), installed with `npm install -g` from the downloaded file
  ([getting started](getting-started.md#1-install-2-minutes)). Not from git: npm 12 refuses git
  installs by default (`EALLOWGIT`), and npm 10 installs this repository from git as a link to
  a clone it has already deleted.

## Making a release

1. Through the work, add each change people will notice under `## Unreleased` in
   `CHANGELOG.md`, in the pull request that makes it.
2. On a branch, set the version. Pick it by [semantic versioning](https://semver.org): while it
   is `0.x`, a change that needs adopters to act (a config setting renamed, a workflow change,
   a gate made stricter) moves the minor version; anything else, the patch.

   ```sh
   node scripts/release.mjs 0.3.0
   ```

   It sets the version in `package.json` (and the lock file's copy of it), runs the bundle, and
   turns `## Unreleased` into `## 0.3.0`. Say in that section what adopters must do, if
   anything.
3. Open a pull request. CI runs `node scripts/release.mjs check` (the lock file and the plugin
   manifest agree with `package.json`, and the changelog has the section) and checks that the
   bundles are current.
4. **Merging it releases it.** The Release workflow sees a version on `main` with no tag yet,
   runs the tests and the bundle check on that commit, then creates the tag and the GitHub
   release, with the CLI's package file attached. Pushes that keep the version release nothing;
   the workflow can also be run by hand to retry a failed release.

A release is never moved or deleted once people may use it. To fix one, release the next
version.

## Upgrading a repository

See [getting started](getting-started.md#upgrading).
