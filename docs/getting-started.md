# Getting started

Put a repository on Kworum SDLC in about fifteen minutes. (Joining a team that already uses it?
See [your first ten minutes](first-ten-minutes.md).) You need:

- [Claude Code](https://claude.com/claude-code) and Node 22 or later;
- git, and GitHub access: the [GitHub CLI](https://cli.github.com) signed in (`gh auth login`);
- permission to open pull requests in the repository, and to create labels in it;
- read access to `Struthers-Software-Alliance/kworum-sdlc` (private for now).

## 1. Install (2 minutes)

In a terminal, the CLI from the latest release's package, then the rest with `kw install`:

```sh
gh release download -R Struthers-Software-Alliance/kworum-sdlc -p "*.tgz" -O kworum-sdlc.tgz --clobber
npm install -g ./kworum-sdlc.tgz
kw install
```

`kw install` checks Node, git and the GitHub CLI, says how to put right anything missing, and
installs the Claude Code plugin. Then delete `kworum-sdlc.tgz` and restart Claude Code. For a
particular release, name its tag after `download` (`gh release download v0.3.0 …`).

The plugin by hand instead: in Claude Code, `/plugin marketplace add
Struthers-Software-Alliance/kworum-sdlc` and `/plugin install kw@kworum-sdlc`; where `/plugin`
is not available (some editor extensions), `claude plugin marketplace add …` and `claude plugin
install kw@kworum-sdlc` from a terminal.

To see the whole lifecycle before choosing a repository, `kw demo` makes a folder to try it in,
on a local tracker, with a small team's history in it ([your first ten minutes](first-ten-minutes.md#2-try-it-where-nothing-is-at-stake-3-minutes-optional)).

## 2. Set up the repository (5 minutes)

For an existing repository, from an up-to-date default branch:

```sh
cd my-repo
git switch main && git pull
kw adopt
```

For a new one, `kw init my-app` creates the folder, the hosted repository (if you want) and
the first commit.

Most answers are suggested from the repository: the stack, the documents the skills should
read, and people for each role from its contributors. You choose:

| Question | Pick |
|---|---|
| Roles | Who is product owner, architect, engineer, tester, devops. Logins or GitHub teams (`@org/team`). At least one engineer |
| Separation of duties | **Solo**: one person may do everything. **Small team**: allowed, recorded with a warning. **Strict**: someone else must accept, test and approve. See [example workflows](workflows.md) |
| Environments | The names of your test and production deployment environments, if you deploy with GitHub environments. Leave them empty if not |
| First initiative | Optional: a folder for the first initiative's planning documents |

It shows every file and step before it changes anything (`--dry-run` stops there). `adopt`
writes on a `kworum/adopt` branch, opens a pull request and creates the SDLC labels; `init`
commits and pushes. The files are described in [setup-tool.md](setup-tool.md); every setting is
in the [configuration reference](configuration.md).

## 3. Merge and check (3 minutes)

1. Review and merge the adopt pull request. From then on, every change arrives through the SDLC.
2. Back on the default branch, `git pull`, then:

   ```sh
   kw doctor
   ```

   It checks the configuration, the roles, the GitHub workflow and your sign-in, and says how to
   fix anything wrong. See [troubleshooting](troubleshooting.md).
3. In the repository's Settings:
   - **Actions → General**: allow GitHub Actions to create pull requests, if you use a roadmap
     export;
   - **Branches** (or Rulesets): make the `pr-validate` check required on the default branch,
     so only accepted, validated and independently approved work merges;
   - **Secrets and variables → Actions**: the secret `KWORUM_DIGEST_WEBHOOK`, if you post a
     daily digest to Slack or Teams (`policy.digest`), and `KWORUM_PROJECT_TOKEN`, if you keep a
     project board in step (`tracker.github.project`).

## 4. Start working (5 minutes)

Open Claude Code in the repository.

| To | Run |
|---|---|
| See what you can do now, and do it | `/kw:next` |
| Plan something new from an idea | `/kw:plan` (product owner), which takes you through each planning step |
| Add one feature, bug or task | `/kw:create-work-item` |
| Accept ready work and build it | `/kw:review-queue`, then `/kw:dev-work` |
| Finish it and open the pull request | `/kw:dev-complete` |
| Review a teammate's pull request | `/kw:pr-review` |
| Test merged work | `/kw:test-queue` (tester) |
| Sign off | `/kw:uat` (product owner) |

`/kw:next` is the one to remember: it ends with the next thing to do and offers to run it.

From a terminal, `kw next` shows the same queue, `kw plan` shows where each initiative's
planning stands, and `kw get 42` shows where an item stands and
what can happen to it next. The [README](../README.md#use-it) lists every skill and command.

**From the issue page**, for people who don't use Claude Code: a comment that starts with `/kw`
moves the item on, as its writer, through the same gates
([ADR-011](decisions/ADR-011-comment-commands.md)).

| Comment | Does |
|---|---|
| `/kw help` | What you can do with this item now, and how to write it |
| `/kw mark-ready`, `/kw accept 2026-12-31`, `/kw test-pass`, `/kw uat-pass` … | The step, named after its transition; text after it is the comment, and a date when accepting is the date you commit to |
| `/kw reject <why>`, `/kw cancel <why>` | Steps that need a reason |
| `/kw assign @login` (or `none`), `/kw commit 2026-12-31 <why>` | Hand it over, or move the committed date |
| `/kw block <why>`, `/kw unblock` | Flag it blocked by hand, and clear that flag |
| `/kw type bug`, `/kw type feature` | Correct the type, before work starts |
| `/kw expedite <why>` | A bug hurting production now: straight to development, then past testing and UAT once merged (engineer or product owner) |

A change leaves the usual **SDLC** audit comment; a refusal is answered with what to do instead.

**Asking for something**, from inside the team or outside it: open an issue with the feature or
bug form that `kw adopt` adds (a blank issue works too). The workflow records it in `intake` for
the product owner and replies: thanks, what it still needs before it can be worked on (it is
flagged `needs-clarification` until the product owner marks it ready), and any open items it
may duplicate. Issues opened before the SDLC was adopted are left alone;
`kw triage --all --dry-run` lists them and `kw triage --all` brings them in.

## What happens on its own

The workflow added in `.github/workflows/kworum.yml`:

- moves an item to testing when its pull request merges, assigned to the tester (or, with
  several, waiting in the testers' queue). A team whose automated tests are the testing, or that
  signs off some types without UAT, says so in `policy.testing` and `policy.uat`
  ([lanes](configuration.md#lanes)), and those steps are taken for it;
- checks every pull request (`pr-validate`);
- notes where to test when the test environment is deployed, if environments are configured;
- releases work that passed UAT the way the repository releases (`release.trigger`): when a
  production deployment or a release tag includes it, writing the release notes into the tag's
  GitHub release. A team that releases by hand runs `kw release 1.4.0` (or asks `/kw:uat`), which
  prints the notes;
- reports (or restores) a state changed outside the SDLC tools;
- sweeps daily for anything it missed, and writes the dashboard to the run's summary page. With
  `policy.digest`, it also posts each person's queues and stale work to the team's chat. With
  `exports.dashboard`, it keeps the dashboard on a branch that GitHub Pages can serve
  ([configuration](configuration.md#policydigest));
- with `tracker.github.project`, keeps a GitHub project board in step with each item's state
  and priority ([configuration](configuration.md#trackergithubproject)).

## Upgrading

Kworum is released as a version of the plugin, the CLI and the action together
([releases](https://github.com/Struthers-Software-Alliance/kworum-sdlc/releases), with what
changed in each in the [changelog](../CHANGELOG.md)). The workflow runs the action pinned to the
release of the `kw` that wrote it, so a new release changes nothing in your repository until you
choose to upgrade:

1. Read the release's changelog section for anything you must do.
2. Update the CLI and the plugin: `kw install` brings both to the latest release (`kw install
   --check` says what it would change). Then restart Claude Code. (From before `kw install`
   existed: the install commands in [step 1](#1-install-2-minutes).)
3. In the repository, from an up-to-date default branch, `kw adopt --force`. It proposes the
   workflow pinned to the new release in a pull request; merge it.

`kw doctor` warns when the workflow runs a different release from your `kw`, or runs the action
from a branch.
