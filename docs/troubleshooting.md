# Troubleshooting

Start with `kw doctor` in the repository. It checks the configuration, the workflow, the roles,
the GitHub workflow file, your sign-in and the standards sources, and says how to fix each
problem. `kw doctor --offline` skips the checks that need the network.

Every refusal from `kw` and the skills says why and what to do next. The cases below are the
ones that need more than the message.

## Setting up

**`kw install` fails a check.** Each failure says what to do: install the missing program, or
sign in with `gh auth login`. "Cannot read the releases" means the GitHub account that `gh`
uses cannot see the Kworum repository (`gh auth status` names it). When `npm` cannot install
the package globally, run it from an administrator terminal (or with `sudo`), or set an npm
prefix you can write to.

**`npm install -g github:…` fails with `EALLOWGIT`, or `kw` then says "Cannot find module …kw.mjs".**
Install the CLI from the release's package instead
([getting started](getting-started.md#1-install-2-minutes)). npm 12 refuses installs from git
unless allowed, and npm 10 installs this repository from git as a link to a deleted clone.

**`kw adopt` says "You are on <branch>, not main" or "main is N commits behind".**
Adopt reads the repository as it is on the latest default branch and opens its pull request
from it; anything older would undo newer work. Run `git switch main` and `git pull`, then run it
again. It fetches from origin itself, so the count is current.

**"This repository already has .kworum/config.yml".**
It is already adopted. To bring the SDLC files up to date with a newer `kw` (a new workflow
job, a new config setting), run `kw adopt --force`: it proposes the changes in a pull request and
keeps settings added by hand. See [setup-tool.md](setup-tool.md#running-again-kw-adopt---force).

**"Nothing to change".**
`kw adopt --force` found every file already as it would write it.

**The push of the adopt branch is rejected.**
A branch of that name exists on origin and is ahead. Run `git fetch` and adopt again: it picks
a free name (`kworum/adopt-2`, …) from what it has fetched.

**The labels are missing, or someone deleted one.**
Run `kw bootstrap`. It creates any missing SDLC labels and leaves the others alone.

## Signing in and roles

**"No GitHub token".**
Run `gh auth login`, or set `GITHUB_TOKEN` (or `GH_TOKEN`) to a token that can read and write
issues and pull requests in the repository. `kw whoami` shows who `kw` thinks you are.

**"… needs role engineer; you have no SDLC roles".**
Your login, or a team you are in, is not under `roles` in `.kworum/config.yml`. Ask whoever
owns the configuration to add you, in a pull request. A team (`"@org/team"`) needs a token
that can read the organization's teams.

**"Separation of duties: <login> also moved this item into …".**
The policy blocks one person doing both steps, for example accepting work they readied or
testing work they built. Someone else holding the role does it; or, for a team too small for
that, the configuration's `policy.selfApproval` sets that transition to `warn` (allowed, and
recorded) or `off`. See [configuration.md](configuration.md#policy).

**A `/kw` comment does nothing.**
The workflow runs commands from `.github/workflows/kworum.yml`'s `command` job. A repository
adopted before comment commands lacks it: `kw adopt --force` adds it in a pull request, and
`kw doctor` reports the workflow as out of date until then. Only a comment whose first line
starts with `/kw` is a command; comments on pull requests and by bots are not. The workflow
run for the comment shows what happened.

**A new issue got no triage reply.**
Triage runs on the workflow's `opened` trigger, which a repository adopted before triage lacks:
`kw adopt --force` adds it, with the issue forms. The daily sweep also triages issues from the
last 7 days. Issues created with the SDLC tools, closed issues, initiatives and issues already
triaged are skipped; `kw triage <ref> --dry-run` says which reason applies.

**A `/kw` command says it "Cannot read the members of @org/team".**
The workflow's own token cannot see an organization's teams. Use a GitHub App or a token with
`read:org` for the action's `token` input, or name logins under `roles` instead of the team.

**Nobody can make a transition.**
`kw doctor` lists roles that nobody holds and the transitions that are stuck because of it.

## Pull requests

**`pr-validate` fails with "It closes no work item".**
All work is tracked. Link the item in the pull request's body (`Closes #42`), or create a task
first (`/kw:create-task`) and link that. In a code repository of a product, the item is in the
home: write its full reference, `Closes my-org/shop#42`. A bare `#42` there is the code
repository's own issue.

**`pr-validate` fails on "accepted".**
The item is not in `development` or `review`: nobody accepted it, or it already merged. Accept
it first (`/kw:review-queue`), or, for a problem in merged work, raise a defect.

**`pr-validate` fails on "validation report".**
The pull request does not contain the item's validation report with every section, or its
Manual Test Script has no numbered steps. `/kw:dev-complete` writes it; `kw lint <file> --type
validation-report` checks it.

**`pr-validate` waits for "independent approval".**
It needs an approving review from someone other than the author. It runs again on each review.

**Moving an item to review is refused: "No open or merged pull request references this item".**
Its pull request's body must close it: `Closes #42`, with the item's number. A mention without
`Closes`, `Fixes` or `Resolves` does not count. Kworum finds the pull request through the link
GitHub records, or, where GitHub records none (a body written with the built-in GitHub Actions
token), through the body itself, among the open and the 100 most recently closed pull requests.

**A Kworum pull request (`kworum/roadmap`, `kworum/adopt`) was not opened by CI.**
GitHub Actions may not create pull requests in the repository. Allow it under the repository's
Settings → Actions → General → "Allow GitHub Actions to create and approve pull requests".

## Automation

**A merged pull request did not move its item to testing.**
The item must be in `review` (the engineer runs `/kw:dev-complete`, which submits it), and the
pull request must close it (`Closes #42`). The daily sweep catches a missed event; `kw sync`
runs it now.

**A label was changed by hand, and Kworum changed it back, or commented.**
That is the gate check: states change only through the SDLC tools, so every change is checked
and recorded. `policy.gateCheck` sets whether it reports (`report`), restores (`revert`) or
ignores (`off`) such a change. Make the change with `kw transition` or a skill instead.

**A deployment did not note where to test, or did not release.**

- The environment's name must match `environments.test` or `environments.production` in the
  configuration exactly.
- Only a successful deployment counts.
- A deployment made with a workflow's own `GITHUB_TOKEN` may start no workflow on GitHub. Report
  it from the deploy workflow too, with the action's `deployment-environment` input, or run
  `kw deployed --environment <name> --sha <commit>`. The daily sweep also picks up the latest
  deployment to each environment.
- Release needs the item to have passed UAT (`uat-passed`).

**The daily sweep fails with "Cannot read … deployments" (or "Resource not accessible by integration").**
The workflow's token cannot read deployments: workflows generated before `deployments: read`
was added to their `permissions:` lack it. Regenerate the workflow (`kw adopt --force`, then
merge its pull request), or add the line by hand. `kw doctor` warns when the workflow is older
than the current one. The sweep's other steps (the gate check, the roadmap) still run.

See [ADR-009](decisions/ADR-009-deployments.md).

**An item built in two repositories did not release when one of them deployed.**
It is released by the deployment or tag that ships the last of its changes. The repository that
shipped first commented on the item with the pull requests still to ship. If one of them is in
a repository missing from the home's `repositories`, the others do not see it: `kw doctor` in
that repository says so.

**A code repository's run fails with "Cannot read .kworum/config.yml from …, this product's home".**
A workflow's own token reaches only its own repository. Store a token that can read the home and
write its issues, and read the product's other repositories' pull requests, in the repository's
`KWORUM_TOKEN` secret; the generated workflow passes it to the action as `product-token`
([configuration](configuration.md#a-product-in-several-repositories)). Workflows written before
this input existed lack it: run `kw adopt --force`.

## Claude Code

**A `/kw:` skill is missing, or behaves as an older version.**
Run `kw install`, which brings the plugin and the CLI up to the latest release, then restart
Claude Code. (By hand: `/plugin marketplace update kworum-sdlc` and the install commands in
[getting started](getting-started.md#1-install-2-minutes).)

**Claude Code refuses a shell command with "Kworum SDLC: …".**
That is the gate guard. It stops commits to the default branch, code for an item nobody has accepted, merging
pull requests, and editing issues with `gh`. Each refusal names the step to take instead.

**"Cannot read the … standards".**
The token cannot read the standards repository in `standards.<domain>`. Give it read access, or
remove the setting to use the Kworum defaults. `kw standards <domain>` shows what is read.
