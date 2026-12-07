# ADR-016: a GitHub project board kept in step

**Status:** accepted (2026-12-07)

## Context

On GitHub, an item's state and priority are labels, and its owner is its assignee (ADR-002).
That suits the tools, but many teams plan and stand up in front of a GitHub Projects board, and
a board cannot group by a label prefix. Without a sync, a team keeps the board by hand, or keeps
two boards.

Phase 7, item 6, asks for an optional sync of state, owner and priority to a Projects board.

## Decision

1. **Opt-in, per repository:** `tracker.github.project: { number }`, with `owner` for a project
   that another account owns. The sync belongs to the GitHub provider. It is not a tracker
   operation, so the core, the tracker interface and the conformance suite do not change. The
   core's configuration schema validates the setting, as it already does `owner` and `repo`.

2. **The board mirrors the tracker, never the reverse.** The labels stay the record, and every
   change still goes through the gates. A field edited on the board is overwritten on the next
   sync. Making the board an input would be a second way to move work, around the gates.

3. **Fields of its own by default.** State goes to a single-select field `SDLC state`, and
   priority to `SDLC priority`. Both are created with an option for every value when the project
   lacks them. The project's built-in `Status` is left alone, because the project's own
   workflows set it to Todo or Done, and the two would undo each other. A team can name another
   field (`fields`) and map option names (`options`). A value with no option is a warning that
   says which option to add. The owner needs no field: it is the issue's assignee, which a
   project shows in its own Assignees field.

4. **What is on the board.** Each open SDLC item is added. A closed item (released, cancelled) on
   the board is kept up to date but not added, so the first sync does not fill the board with
   history. Issues that are not SDLC items, and items of other repositories, are left alone.

5. **When it runs.** The action's `project` step runs on every run of the workflow except
   pull-request validation. On an issue event or a comment command, it syncs that issue. On
   every other run it syncs the whole board, reading it once and writing only what differs, which
   catches changes the workflow made itself, such as a merge moving items to testing. The
   workflow's own token starts no new run, so these would otherwise wait for the daily sweep.
   `kw project sync [<ref>] [--dry-run]` does the same from a terminal.

6. **Its own token.** The workflow's `GITHUB_TOKEN` cannot use Projects, so the generated
   workflow passes the secret `KWORUM_PROJECT_TOKEN` to the action. Without the secret, a
   configured sync fails, and the error says how to make the token.

## Consequences

- A team can run its stand-up from a board that is always current, grouped by `SDLC state`,
  without editing it by hand.
- The sync needs a long-lived token with access to Projects, which a person or an app must own
  and renew.
- A board edit to the SDLC fields does not stick. The documentation says so, and the fields'
  names say where they come from.
- A sync of the whole board reads all of it, 100 items per request, on each run that is not
  for a single issue. That is a few requests for most boards, and it writes only what differs.
