# Your first ten minutes

For someone joining a team that already works with Kworum SDLC. (To put a repository on it,
see [getting started](getting-started.md).)

You need Node 22 or later, git, and the [GitHub CLI](https://cli.github.com) signed in
(`gh auth login`) with read access to `Struthers-Software-Alliance/kworum-sdlc` (private for
now). [Claude Code](https://claude.com/claude-code) is how you will mostly use it.

## 1. Install (3 minutes)

The first time, get the `kw` command line from the latest release, then let it install the rest:

```sh
gh release download -R Struthers-Software-Alliance/kworum-sdlc -p "*.tgz" -O kworum-sdlc.tgz --clobber
npm install -g ./kworum-sdlc.tgz
kw install
```

`kw install` checks Node, git and the GitHub CLI, says how to put right anything missing, and
installs the Claude Code plugin. Run it again whenever you like: it brings the CLI and the plugin
up to the latest release, and `kw install --check` only says what it would change. Then delete
`kworum-sdlc.tgz` and restart Claude Code.

If you would rather install the plugin yourself: in Claude Code, `/plugin marketplace add
Struthers-Software-Alliance/kworum-sdlc`, then `/plugin install kw@kworum-sdlc`. Where `/plugin`
is not available (some editor extensions), the same from a terminal:

```sh
claude plugin marketplace add Struthers-Software-Alliance/kworum-sdlc
claude plugin install kw@kworum-sdlc
# later, to update:
claude plugin marketplace update kworum-sdlc
claude plugin update kw@kworum-sdlc
```

## 2. Try it where nothing is at stake (3 minutes, optional)

```sh
kw demo
cd kworum-demo
kw next
```

`kw demo` makes a folder with an online shop's checkout six weeks in: a small team's released
work, and an item waiting in every state. You are in every role there, so every queue is yours.
It prints what to try (the same is in its `README.md`), in the terminal and in Claude Code. The
work items stay in a file in the folder: nothing reaches GitHub. Delete the folder when you are
done.

## 3. Check you are set up in the team's repository (1 minute)

```sh
cd the-team-repo
kw whoami
```

It shows your login and your SDLC roles (product owner, architect, engineer, tester, devops).
With no roles, ask whoever looks after the repository to add you in `.kworum/config.yml`.
`kw doctor` checks the rest of your setup and says how to fix each problem.

## 4. Do your first thing (3 minutes)

Open Claude Code in the repository and run **`/kw:next`**. It lists what waits for your roles,
most urgent first, and your own unfinished work, then names the one thing to do next and offers
to run it. It is the only command you need to remember. By role, the skills it will point you to:

| You are | Day to day |
|---|---|
| Engineer | `/kw:review-queue` to accept ready work, `/kw:dev-work` to build it (tests first), `/kw:dev-complete` to finish and open the pull request, `/kw:pr-review` for teammates' pull requests |
| Tester | `/kw:test-queue`: run each merged item's manual test script and record the results |
| Product owner | `/kw:create-work-item`, `/kw:review-queue --po` to refine and mark work ready, `/kw:uat` to sign it off, `/kw:plan` for something new |
| Anyone | `/kw:status` for where an item stands, `/kw:dashboard` for how the work is going |

## How work moves

An item goes intake → ready → development → review → testing → UAT → released. Each step is a
transition that checks who you are and what the item has (acceptance criteria, a pull request,
a passing test run…). When one is refused, the reason says what is missing and what to do. The
tracker is the record: every step leaves a comment on the item saying who did what.

Each item has **one owner** at a time, and each hand-off names the next one (or leaves it in the
queue of the role that picks it up). Pairing is not modelled: if two people work on an item, one
of them owns it.

People who do not use Claude Code can do the same from the issue page, with comments such as
`/kw accept` or `/kw help` ([getting started](getting-started.md#4-start-working-5-minutes)).
