# Reference System Overview: CMG's Agentic SDLC

This is a review of the agentic SDLC that CMG Financial described in the blog series at
<https://tech.cmgfi.com/agentic-sdlc/>. It covers what they built, how it works, and what we
should copy, adapt, or improve on.

Sources read (December 2026):

| Part | URL | Topic |
|---|---|---|
| Index | /agentic-sdlc/ | Series index ("4 of 5 parts published") |
| 1 | /agentic-sdlc/system-overview/ | Philosophy, gates, operating model |
| 2 | /agentic-sdlc/enterprise-requirements/ | What an enterprise SDLC must produce |
| 3 | /agentic-sdlc/initiative-planning/ | Idea → architecture → infrastructure → backlog |
| 4 | /agentic-sdlc/daily-development/ | Per-issue create → accept → build → validate → PR |
| 5 | (not published) | "Results and honest assessment" |

The series publishes no prompt text, does not say which models it uses, and does not give
CI/CD details. Everything below is either from the articles or marked as our own inference.

---

## 1. Core thesis

When AI reduces implementation from weeks to hours, **implementation stops being the
constraint**. The bottlenecks become:

- **Requirements clarity.** Vague requirements now cost more than slow typing did.
- **Cross-team coordination.** Product, Design, Engineering, Architecture and DevOps all have to agree.
- **Process discipline.** Gates that are only advisory get skipped.

So the system is mostly not about writing code faster. It is a **process enforced by AI
skills**: each stage produces a structured document that becomes the binding input to the next
stage. The series calls this the *semantic contract chain*.

## 2. Design principles

1. **Event-driven gates.** Work advances on events (label changes, assignments, deployments), never on someone manually editing a status field.
2. **Single named owner.** Every work item has exactly one person who owns the next step. A team does not count.
3. **Three-way agreement.** Product, Design and Engineering each sign off, and the process enforces it rather than just documenting it.
4. **Traceability by default.** Every production change traces back to a tracked requirement. Compliance evidence is produced as a byproduct of the work.
5. **Semantic guardrails, not binary gates.** Skills probe and negotiate. They fix minor issues themselves, flag blockers with a suggested resolver, and stop for judgment calls.
6. **Humans decide; AI translates.** Humans approve architecture, design and UAT. AI does the formatting, decomposition, validation and enforcement in between.
7. **Rigor scales with the work type.** Features, bugs, defects and tasks each take a different path.
8. **Domain-owned standards.** Architecture and DevOps keep their standards in their own repos, and agents fetch them at runtime. There is no central queue and no stale wiki.
9. **The terminal is the UI.** "The skill *is* the user experience." Product owners use Claude Code too.
10. **Post-Agile flow.** No sprints and no story points. Work flows continuously through gates. The success metric is **commitment reliability** (did we ship what we said, when we said), not velocity.

## 3. Lifecycle gates

```
Intake → Requirements → [Design] → Development → UAT → Released
```

| Gate | Entered when | Notes |
|---|---|---|
| Intake | Issue created | Partial issues (title and summary only) wait here |
| Requirements | PO marks it `ready` with acceptance criteria | Rejected issues return here |
| Design | PO triggers it (optional) | Only when UX work is needed |
| Development | Engineer applies `accepted` | `/dev-work` refuses to start without this label |
| UAT | PR merged | Human sign-off. The series does not say how it is recorded |
| Released | Production deployment succeeds | Separate from issue closure, which happens on merge |

Each item has derived signals: current owner, current gate, due date, estimated completion,
and health. These feed an internal dashboard ("Signal").

## 4. Two tracks

### Track A: Initiative planning (once per initiative)

```
raw material ──► /plan-initiative ──► Initiative Summary
                                          │
                                          ▼
                           /propose-architecture ──► Architecture Proposal
                                                        │  (HUMAN: architect approves)
                       ┌────────────────────────────────┼───────────────────────────┐
                       ▼                                ▼                           ▼
            /request-infrastructure        /derive-foundation-tasks     /derive-initiative-backlog
                       │                     (plan file → HUMAN edit)     (PO track, parallel)
                       ▼                                ▼                           ▼
            Infrastructure Request          /create-foundation-tasks    /create-initiative-backlog
            (HUMAN: DevOps reviews)          → Task issues                → Feature issues (ready)
```

- **`/plan-initiative`** (PO). Takes in messy inputs: notes, Slack threads, Figma, transcripts, prototypes. It runs a guided interview and raises **blockers** before generating anything; a blocker is a question whose different answers lead to different implementations. The output is an **Initiative Summary** with nine required sections: Overview, Glossary, User Roles & Workflows, Capabilities, Integrations, Business Constraints, Scope & Boundaries, Blockers, Next Steps. An empty section says "None identified." The summary contains no architecture. The anti-pattern they call out is generating 43 issues while "Who is the primary user?" is still open.
- **`/propose-architecture`** (Engineer). Reads the summary plus the architecture team's repo (`.claude/options.md`, `instructions.md`, `template.md`). It interviews the engineer and **checks package versions live** against npm, NuGet and PyPI to get around the model's knowledge cutoff. An architect approves the proposal, and downstream skills refuse to run until that approval exists.
- **`/request-infrastructure`** (Engineer). Uses the DevOps catalog repo, which has the same `.claude/` layout. It never invents details; anything unknown is marked TBD. DevOps reviews the request for controls (security, DR, monitoring), not for authorship.
- **`/derive-foundation-tasks` → `/create-foundation-tasks`**. Writes a markdown plan of bootstrap tasks (scaffold, auth, data access, observability, integration clients). A human reviews and edits it before the issues are batch-created with `ready`, `accepted` and `priority:critical` and with dependency links.
- **`/derive-initiative-backlog` → `/create-initiative-backlog`** (PO). Breaks capabilities down into feature issues with acceptance criteria. It runs in parallel with the engineering track.

### Track B: Daily development (per issue)

| Step | Skill | Who | What it does |
|---|---|---|---|
| Create | `/po-create-work-item` | PO | Feature, Bug or Defect flows. Converts natural language into Given/When/Then. A **quality-validator subagent** flags vague or untestable criteria. Reads design artifacts in `/refs/`. |
| Create | `/dev-create-task` | Eng | Tech debt and infra work. Skips PO review (`ready` and `accepted` at once). Uses a Definition-of-Done checklist instead of acceptance criteria. |
| Refine | `/po-review-queue` | PO | Shows `needs-clarification` items first, across all repos. On resolution it swaps the labels, reassigns, and posts a comment explaining what changed. |
| Accept | `/dev-review-queue` | Eng | `ready` issues, sorted defects → bugs → features. Re-runs the validator, analyzes dependencies, and shows the acceptance criteria verbatim. The engineer can accept, accept with comments, reject (reassigned to the PO), or skip. |
| Build | `/dev-work #N` | Eng | Checks for `accepted`. Creates a `feature/issue-N-slug` branch and assigns the issue. Enters plan mode with **the test plan first** (test-planning subagent). The human approves the plan before any code. Context goes into a persistent plan file. |
| Validate | `/dev-complete` | Eng | In order: AI code review (criteria coverage, bugs, security), then test verification (one test per criterion, all passing), then functional validation (Chrome DevTools MCP, API and DB checks), then documentation agent updates and proposed `CLAUDE.md` learnings. It stops on blockers. |
| PR | `/dev-complete` | Eng | Opens a PR whose body is a **validation report**: each criterion with the method, result, exceptions, test links, and screenshots or API output as evidence. |
| Review | `/dev-pr-review` (planned) | Eng | Focuses human review on architecture and approach fit. |

### Conventions

- **Labels:** `ready`, `accepted`, `needs-clarification`, `priority:*`
- **Issue types:** Feature, Bug, Defect (from UAT, linked to a parent, goes straight to Development), Task
- **Per-repo files:** `CLAUDE.md` (agents propose changes, humans approve them), `.claude/testing.md` (frameworks, patterns, run commands), `/refs/` (design and research artifacts)
- **Standards repos:** `.claude/options.md`, `.claude/instructions.md`, `.claude/template.md`
- **Branches:** `feature/issue-42-csv-export`

## 5. Tooling

- **Claude Code.** The interface for both POs and engineers. The workflow ships as a **plugin of skills**; it started as slash commands and moved to skills.
- **GitHub Enterprise.** System of record for issues, labels, assignments, branches, PRs and deployments. They are migrating off Azure DevOps.
- **Chrome DevTools MCP.** Used for functional and browser validation.
- **Package registries.** Queried live during architecture work.
- **Signal.** In-house dashboard that consumes gate and ownership events.

## 6. Results reported

- One greenfield project's median cycle time (accepted → PR ready) went from **55 h to 1.3 h** over two weeks. They attribute this to better requirements and short, frequent syncs, not to faster AI.
- A document-classification engine reached production in 3 weeks. A partner portal was built by one engineer against an estimate of up to 6 months for a traditional team.

## 7. Their stated gaps

- The outer loop (business intake → requirements across repos) is not finished.
- Brownfield work, which is most of their code, is harder to apply this to and harder to measure.
- Testing methodology for AI-generated code is still evolving.
- Gates are enforced **inside the skills**. Anyone can run any skill, and they rely on downstream human gates and the audit trail to catch misuse.

---

## 8. Assessment: what to copy, adapt, improve

**Copy as-is**
- Typed stage documents with fixed, required sections ("None identified" rather than omission).
- Generate → human review → create for anything batch-created (issues, tasks).
- Test plan before implementation plan, with human approval before code.
- PR body as a validation report: compliance evidence comes for free.
- Live registry checks during architecture work.
- Never invent details; mark them TBD in an open-questions section.
- Learnings proposed to `CLAUDE.md`, approved by a human.

**Adapt**
- **Roles vs. people.** CMG has separate POs, architects and DevOps. For a small team or a solo developer, the same person plays several roles. The gates should still exist, but one person can pass several of them in a single sitting, with each approval recorded.
- **Standards repos.** Start with a `standards/` folder in this repo. Split it into per-domain repos only once someone else owns those standards.
- **Dashboard.** Signal is a full product. A static page generated from the GitHub event history (via a GitHub Action) covers most of the value.

**Improve on**
- **Server-side gate enforcement.** Their gates live only in the skills. We will add GitHub Actions and branch rules that reject illegal transitions (for example, a PR linked to an issue without `accepted`), so the gates hold even when someone bypasses the skills.
- **Skill evals.** Their prompts are untested artifacts. We will add evaluation suites for the skills that matter most (validator, test planner, `/dev-complete`) so prompt changes do not regress them.
- **Brownfield from day one.** Add a `/onboard-repo` skill that writes `CLAUDE.md`, `.claude/testing.md` and the label setup for an existing codebase.
- **Explicit UAT and Released signals.** Define how UAT sign-off is recorded (label plus comment) and how deployments map to Released (GitHub Deployments API).
