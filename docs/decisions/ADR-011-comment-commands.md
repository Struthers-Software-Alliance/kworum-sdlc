# ADR-011: comment commands

**Status:** accepted (2026-12-07)

## Context

Every way into the SDLC needed Claude Code or a terminal: the skills, the `kw` CLI, and the MCP
tools behind both. Product owners, testers and stakeholders mostly work in the tracker's own
pages. For them, moving an item on meant asking an engineer, or changing a label by hand, which
the gate check then reports or reverts (ADR-007). A general-use SDLC has to meet people where
they already work (plan Phase 7, item 1).

## Decision

1. **A comment is a command when its first non-empty line starts with `/kw`.** `/kw <step>`
   takes a transition's name (`/kw mark-ready`, `/kw accept`, `/kw reject <why>`). Everything
   after the step is the transition's comment, and a first word that is a date (`/kw accept
   2026-12-31`) is the committed date when work is accepted. Besides transitions:
   - `/kw help` (or `/kw` alone): what the writer can do with the item, how to write each
     step, and why the others are closed;
   - `/kw assign @login [why]`, or `none` to put the item back in its queue;
   - `/kw commit YYYY-MM-DD [why]`: the committed date;
   - `/kw block <why>` and `/kw unblock [comment]`: the `blocked` flag set by hand. Unblocking
     is refused while an open item (a defect) still holds the flag. Both leave the recorded
     flag comments the gate check reads.

   A comment that only mentions `/kw` part-way through, or a skill name like `/kw:next`, is not
   a command.

2. **Run as the person who wrote it, through the same gates.** The GitHub workflow runs the
   command with its own token, acting for the comment's author: `SdlcService` takes the person
   it acts for (`actingAs`), and their roles decide, with separation of duties and required
   comments as in every other way in. The comment is passed to the CLI in the environment and
   on standard input, never in the script.

3. **Answered on the item.** A change leaves its usual audit comment, naming the person. A
   refusal is answered with the gate's reasons and a pointer to `/kw help`; an unknown step
   with the list of steps. Nothing is answered silently, and nothing changes without an audit
   comment.

4. **Credited to the person.** The tracker records the account that changed the item's state,
   which for a command is the automation account. Owner rules (`actorOf:ready`) and separation
   of duties read who made each change, so the history credits an automation account's state
   change to the person its own audit comment for that move names, written within ten minutes.
   Only an automation account (`Person.bot`; on GitHub, an account of type "Bot": an app or the
   workflow token) is re-credited, and only from an audit comment it wrote itself, so a person
   cannot credit their own change to someone else this way.

5. **Its own job, not queued behind the sweep.** The workflow runs commands in a `command` job
   with no concurrency group: GitHub cancels a pending run when a newer one joins its group, so
   queuing commands behind the sweep could drop one. Comments by bots, and on pull requests, are
   never commands. The sweep's steps skip comment events.

## Consequences

- Product owners and testers can do their part from the issue page. They need only be able to
  comment: a role in `.kworum/config.yml` is what lets their command through, and the workflow
  token does the writing.
- Roles naming a team (`@org/team`) need a token that can read team membership. The workflow's
  own token cannot, so the refusal says to use a GitHub App or a token with `read:org`, or to
  name logins in `roles`.
- Repositories adopted before this need `kw adopt --force` to add the `issue_comment` trigger
  and the `command` job; `kw doctor` reports the workflow as out of date until then.
- A command costs a workflow run (seconds). Commands on the same item a moment apart may race;
  each re-reads the item, and the second is refused if the first moved it.
