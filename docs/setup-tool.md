# Setup tool: `kw init` and `kw adopt`

The product's command-line entry point for teams. It prepares a repository to run its work
through the SDLC.

| Command | For | Result |
|---|---|---|
| `kw init [dir]` | A **new** repository | Creates the folder (and, optionally, the hosted repo), writes the SDLC files, makes the first commit and pushes, creates the labels, and optionally opens the first initiative |
| `kw adopt [dir]` | An **existing** repository | Learns what it can from the repo, writes the SDLC files on an `kworum/adopt` branch, opens a pull request for the team to review, and creates the labels. All future work then runs through the SDLC; past work is left as it is |

Both commands support `--dry-run` (show the plan, change nothing), `--answers <file.yml>`
(pre-filled answers) and `--yes` (accept detected values and answers without prompting).
`kw adopt --extends <home>` makes the repository one more code repository of a product whose
home is elsewhere ([below](#a-code-repository-of-a-product-kw-adopt---extends)).

## Principles

1. **Detect first, ask second.** Anything that can be read from the repository or the hosting backend becomes the default answer, so most of `adopt` is pressing Enter.
2. **Show the whole plan before changing anything.** Every file written, every git and remote operation, listed. Nothing happens until it is confirmed.
3. **Deterministic.** No AI inside the tool. It wires things up, then names the next step: e.g. "run `/plan-initiative` in Claude Code with docs/sdlc/mvp/".
4. **Existing repositories change by pull request.** `adopt` never pushes to the default branch.
5. **Never overwrite the team's files.** Existing `CLAUDE.md` content is kept and an SDLC section is appended; existing docs are referenced in place, not copied or moved.
6. **Backend-neutral.** Repo creation, organizations and contributors come from a `HostingProvider` (GitHub now, Azure DevOps later), like everything else.

## What `adopt` reads from the repository

| Source | Used for |
|---|---|
| `git remote get-url origin` | Backend (GitHub / Azure DevOps), owner and repo |
| Default branch, recent merge commits and branch names | PR base; the current branch and PR conventions, shown as "what changes" in the PR |
| Commit authors (`git log`), and the hosting backend's contributor list | Suggested people for each role |
| `README*`, `docs/**`, `ARCHITECTURE*`, ADR folders, requirements/spec documents | Candidates for overview, architecture and requirements context, recorded in `.kworum/config.yml` `context:` for the skills |
| `package.json` (+ lock files), `*.csproj`/`*.sln`, `pyproject.toml`, `go.mod`, Docker files | Stack and package manager; the test commands for `.claude/testing.md` |
| `.github/workflows/*`, `azure-pipelines.yml` | Whether CI runs on pull requests (recommended for validation reports) |
| `CLAUDE.md` | Kept; the SDLC section is appended |
| Existing `.kworum/config.yml` | Already adopted: stop, or update with `--force` |
| The current branch, and the default branch against origin (after a `git fetch`) | Adopt stops unless it runs on the default branch, up to date with origin: it reads the working tree and branches from the default branch, so anything older would undo newer work |

## What both commands write

| File | Content |
|---|---|
| `.kworum/config.yml` | Backend and target, roles, separation-of-duties policy, environments, stack, document context |
| `.claude/testing.md` | Test frameworks and commands (detected, or a preset for the chosen stack) |
| `CLAUDE.md` | An SDLC section: work is tracked as issues, use the skills, branch/PR conventions |
| `docs/sdlc/README.md` | How the team works: roles, the workflow, where documents live |
| `docs/sdlc/<initiative>/` | (Optional first initiative) Folder for its stage documents. For `init`, any overview/architecture documents you supply are copied here as inputs |

## Prompts

Project name and description · backend (GitHub; Azure DevOps listed as coming) · owner/org,
repository name, visibility, create the hosted repository now? (`init`) · stack · initial
overview / architecture / requirements documents (`init`: paths to copy; `adopt`: confirm the
detected ones) · people for each role (suggested from contributors; GitHub teams accepted) ·
separation-of-duties preset (solo: off · small team: warn · strict: block) · test and production
environment names · first initiative (optional).

## Running again (`kw adopt --force`)

On a repository that already has `.kworum/config.yml`, `--force` brings the SDLC files up to
date with the current version, in a pull request titled "Update the SDLC files":

- the prompts start from the answers in `.kworum/config.yml` (roles, policy preset,
  environments, stack, context), not from what is detected;
- `.kworum/config.yml` is rewritten in place: only the settings the prompts decide change, and
  everything else (`exports`, `policy.prValidate`, a custom branch pattern) and its comments stay;
- a config without `version` gains `version: 1` ([versions](configuration.md#versions-and-migrations));
- `.github/workflows/kworum.yml` is replaced with the current workflow, so new jobs (such as
  `pr-validate`) arrive; any edits to it show in the pull request's diff;
- `.claude/testing.md` and the `CLAUDE.md` section are kept;
- a file that would be rewritten as it already is is left out, and with nothing to change it
  stops and says so;
- the branch is `kworum/adopt`, or `kworum/adopt-2`, `-3`, … when that name is taken locally or
  on origin (as last fetched).

## A code repository of a product (`kw adopt --extends`)

A product built in several code repositories is tracked in one of them, its home
([configuration](configuration.md#a-product-in-several-repositories)). `kw adopt --extends
github:my-org/shop` puts another repository on the SDLC as one of the product's code
repositories, in a pull request:

- `.kworum/config.yml` holds `extends` and this repository's own settings: `repo`, `stack` and
  `context`. The roles, policy and workflow are the home's, so there are no prompts for them;
- `.github/workflows/kworum.yml` runs only this repository's part: pull request validation,
  merges, deployments and tags. It passes the `KWORUM_TOKEN` secret to the action;
- `.claude/testing.md` and the `CLAUDE.md` section, as for any repository. There is no
  `docs/sdlc/README.md`, no issue forms and no labels: those are the home's;
- it ends by saying what to do in the home (add this repository under `repositories`) and how to
  store the token.

Run with `--force` on a repository that already has a whole configuration, it keeps the
repository's own settings (`repo`, `stack`, `context`, `exports`, `environments`, `release`,
`policy.prValidate`) and removes the rest, which the home now holds. An initiative is not
offered: initiatives are planned in the home.
