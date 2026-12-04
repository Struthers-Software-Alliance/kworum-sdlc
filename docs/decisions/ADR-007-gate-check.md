# ADR-007: Gate check: catching state changes made without the SDLC tools

**Status:** accepted (2026-12-03)

## Context

The gates run in the core, behind the MCP tools and the CLI. The gate guard (ADR-004) stops an
agent from going around them in a shell. Nothing stops a person: on GitHub, anyone with triage
rights can change an issue's `state:` label in the web interface, and the item then sits in a
state its gates never allowed. ADR-002 promised a Phase 4 `gate-check` workflow that detects such
changes and reverts or flags them.

The obvious design replays the backend's label events through `gates.yml`. It has two problems.
A legitimate transition and a hand edit produce the same label events, from the same person's
token, so the events alone cannot tell them apart. And GitHub's events lose information the check
needs: removing a state label leaves no state, and two state labels at once read as one.

## Decision

1. **The audit trail is the record; the backend's state is checked against it.** Every
   transition the core performs writes an audit comment (`**SDLC** \`accept\`: \`ready\` →
   \`development\` by @bob · …`). The state an item should be in is the `to` of its last audit
   entry that is a move its transition can make (`to` and `from` match the rule, and the rule
   applies to the item's type). With no entry, it is the creation rule's `initial` state. An
   entry naming a transition the rules no longer define still counts, because the team may have
   changed `gates.yml` since. Preconditions are not replayed: they depend on the past state of
   other items and documents.
2. **The backend reports what it actually records.** `WorkItem.recordedStates` lists every
   state the backend holds when that is not exactly one: none after a removal, several after a
   hand edit. The GitHub provider fills it from the `state:` labels. An item that never had a
   state (an issue from before the SDLC) is not checked.
3. **The policy decides what happens:** `policy.gateCheck` in `.kworum/config.yml` is `report`
   (the default), `revert` or `off`.
   - `report` comments once on the item: what changed and who changed it, the last recorded
     transition, and how to move the item properly. A hidden marker stops the same finding being
     reported twice.
   - `revert` restores the recorded state and writes its own audit entry,
     `**SDLC** \`gate-check\`: \`<recorded>\` → \`<expected>\` by automation`, with the same
     explanation. The gate check's own entries are skipped when the expected state is worked
     out, because a restore never moves an item on.
   - Setup's policy presets choose `revert` for *strict*, and `report` for *solo* and *team*.
   - A transition also repairs an item recorded in no state or in several states, since it sets
     the state again.
4. **Timing.** The core writes the state first and the audit comment just after it. A
   difference younger than a grace period (60 s in CI) may be a transition still being written.
   For one item, `kw gate-check <ref>` waits out the remainder and checks again. A sweep leaves
   such items `pending` until the next run.
5. **Flags too, where they get round a gate** (added 2026-12-03). The expected flags come from
   the same trail: each transition's `addFlags` and `removeFlags` in `gates.yml`, and the
   comments a defect leaves on its parent ("`blocked` by defect #7", "`blocked` cleared").
   Only changes that skip a gate count:
   - a **restrictive** flag (one a gate requires to be absent: `blocked` by `not-blocked`,
     `needs-clarification` by `no-needs-clarification`) taken off by hand;
   - a **permissive** flag (one a gate requires: `uat-passed` by `flag:uat-passed`) put on by
     hand.

   A hold put on by hand, or a pass taken off, only holds the item back, so it is left alone.
   Revert puts the flags back as the trail gives them.
6. **Where it runs.** `kw gate-check [<ref>] [--mode] [--grace]`. The action runs it on
   `issues` `labeled` / `unlabeled` events (that issue only), and on the daily schedule or a
   manual run (every item that has a state). Its own label writes use the workflow's token, so
   they do not trigger another run.

## Consequences

- A state changed by hand is caught within a minute of the label event, or at the next daily
  sweep if the event was missed. GitHub keeps only one pending run per concurrency group, so a
  burst of label changes can drop events.
- The check is not proof against someone who changes the label **and** writes a matching audit
  comment by hand. That takes intent, and it stays visible on the item. Real protection would
  need the state written only by a service identity (a GitHub App), which is out of scope for
  now.
- If the core sets a state and then fails before writing the audit comment, the gate check
  sees a mismatch. In `report` mode it says so; in `revert` mode it undoes the half-finished
  transition, which can then be repeated.
- Owners are not checked: assigning by hand changes who acts next, not which gates apply.
- Tried on the sandbox repository (2026-12-03) with `--mode off`:
  - It flagged exactly the 20 conformance-suite issues, whose states the suite sets directly
    through the provider.
  - It passed every item moved with the tools, including a CI `merge` by automation.
  - On GitHub, `report` commented once and then answered `already-reported`. `revert` restored
    the label and was quiet on the next check.
