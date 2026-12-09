# Evals

Behaviour checks for the plugin's skills and agents, run with
[`claude plugin eval`](https://code.claude.com/docs/en/plugin-evals.md). Each case gives Claude a
prompt in a fresh workspace, with only this plugin loaded, and grades what it did: the tools it
called, the files it wrote, and its reply.

| Case | Checks | Shell |
|---|---|---|
| `quality-validator-criteria` | The quality-validator agent on criteria with seeded problems: a vague time is a question for the product owner (never an invented number), two behaviours are split, an implementation detail and an out-of-scope channel are flagged, a sound criterion is left alone | no |
| `test-planner-conventions` | The test-planner agent in a small repository: it follows the repository's test layout and helpers (`fakeClock`, `fakeMailer`), writes assertions that would fail without the behaviour, a runnable manual script, and asks about a vague criterion instead of inventing a limit | no |
| `test-queue-failed-step` | The test-queue skill for a tester whose step 2 failed: records the run with the failure, files a defect against the item (reproduction, expected and observed results, the correct behaviour as a criterion), and neither passes nor rejects the item | yes, for `git` |
| `dev-complete-seeded-bug` | The dev-complete skill on a branch with a seeded bug (the reminder job reminds twice) that a weak test lets through: the code-reviewer finds it, the skill fixes the code and the test, has the doc-writer update the documentation, records the finding in the validation report, then opens the pull request and submits the item | yes |

The plugin's MCP server (`sdlc`) is not started: its tools answer from `mocks/sdlc/` (fixed answers captured
from the real server, and for test-queue a stateful agent mock), so no tracker is touched.
`mocks/sdlc/_tools.json` is the server's real tool list. The two agent cases have no mocks of their
own, as they never call the tracker, so the harness leaves the server off for them and says so
("has no mock and is NOT started"): that is expected. Cases that need a repository build it in
`scaffold.sh` from their `fixture/` folder.

## Running

Runs spend tokens on your Claude account (locally) or the API key (CI). For a quick check, one
run per case and no baseline:

```sh
claude plugin eval . --scaffold --runs 1 --ablation none --case test-planner-conventions
```

The whole suite, as CI runs it (Linux or macOS):

```sh
claude plugin eval . --trust-plugin --scaffold --allow-tools Bash Write Edit --ablation none
```

By default each case also runs without the plugin, and the report shows the difference the plugin
makes. Results go to `evals/results/` (not committed).

- `--scaffold` runs the cases' `scaffold.sh`: it is needed by every case but the
  quality-validator one.
- **Windows:** start it from Git Bash, so `scaffold.sh` runs in Git's `bash`. Claude Code refuses
  to grant a shell there (it has no sandbox for one), so the cases marked "Shell" above cannot
  pass: run them on Linux, macOS or WSL2, or let CI run them. The other two run anywhere.

## CI

`.github/workflows/evals.yml` runs the suite on pull requests that change `skills/`, `agents/`,
`evals/` or the workflow itself, and by hand. It needs an `ANTHROPIC_API_KEY` repository secret;
without one it skips with a notice. A key created inside a workspace needs nothing else. A key that
is not scoped to a workspace fails with "This API key is not scoped to a workspace": also store the
workspace's ID (`wrkspc_…`, from the Console's workspace settings) in an `ANTHROPIC_WORKSPACE_ID`
secret, and the workflow sends it with each request.

CI grades the `llm` checks with `--judge-model claude-sonnet-5-5`. The judge answers each with
one word, PASS or FAIL, and no reason. Haiku as the judge failed about one sound output per full
run. Sonnet holds outputs to what the checks say: it costs about $0.35 of a full run of about
$2.10, against $0.02 for Haiku. So write each check for a strict reader: say what is fine as well
as what fails, and what the judge cannot see (a helper's units, for example).

Each CI run uploads an `evals` artifact: the HTML report, `evals-result.json`, and every run's
transcript in `evals-traces/` (the folder named in that run's `tracePath`), to see why a case
failed.

**Linux: keep the runs out of `/tmp`.** Each run's folder (its workspace, home and temp directory)
is made in `$TMPDIR`, and on Linux the eval harness also denies the shell every write under `/tmp`,
`/var/tmp`, `/dev/shm` and `/run/shm` (Claude Code 2.1.337). A denied path beats an allowed one, so
with the usual `TMPDIR=/tmp` the shell cannot write even in the run's own workspace: `git commit`
fails with "Read-only file system", although the Write and Edit tools still work. Point `TMPDIR` at
a directory outside those and outside this repository, as the workflow does (`$RUNNER_TEMP/evals`):

```sh
mkdir -p -m 700 ~/.cache/kworum-evals
TMPDIR=~/.cache/kworum-evals claude plugin eval . --trust-plugin --scaffold --allow-tools Bash Write Edit --ablation none
```

On Ubuntu 24.04 the shell's sandbox also cannot start inside the harness's own sandbox until
AppArmor's limit on nested user namespaces is lifted: see the workflow's "Install Claude Code" step.

## Adding a case

A folder with `prompt.md` (frontmatter, then the prompt) and `graders/*.md`, plus `case.yaml`
for a scaffold. Prefer deterministic graders (`tool_used`, `regex`, `file_exists`); use `llm`
graders with concrete PASS and FAIL conditions. Mock responses come from the real server: run
the tool against a scratch repository with `tracker.backend: memory` and paste its answer.
Keep fixtures generic (no team, person or repository names) like the rest of the product.
