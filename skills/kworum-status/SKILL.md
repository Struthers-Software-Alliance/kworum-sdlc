---
name: kworum-status
description: Show where SDLC work stands — the current user's roles and queue, or one work item with its gate, owner, acceptance criteria and the transitions open to the user. Use when the user asks "what's on my plate", "where is #42", "what can I do with this issue", or similar.
---

# SDLC status

Report SDLC state using only the `kworum` MCP tools. Never call `gh`, `az`, or read labels or tags
directly: the tools already translate the backend into SDLC terms.

## A single work item ("where is #42?")

1. Call `kworum_get_work_item` with the reference the user gave.
2. Report, in this order:
   - title, type, **state** and **gate**, owner (or "unassigned: waiting in a queue"), flags;
   - acceptance criteria verbatim (or the Definition of Done for tasks);
   - links (parent, blocked-by) and references;
   - for an initiative, the items under it: `kworum_query_work_items` with `parent: <ref>`,
     counted by state, and listed (ref, state, owner, title) if there are no more than 15.
3. List the transitions the user **can** perform now. For the ones they cannot, give the
   reasons exactly as the tool returned them. If nothing is open to them, say who owns the next
   step.
4. If the user asks for history, call `kworum_history` and summarise who moved it when.

## The user's queue ("what's on my plate?")

1. Call `kworum_next`. It returns the user's roles, their own unfinished items (`mine`, with
   what they can do on each), and each queue their roles act on, under its label, most urgent
   first.
2. Report the user's own items first (ref, state, title), then each non-empty queue (ref,
   priority, title, and the first reason if they cannot act on it yet).
3. End with the single most useful next action. `/next` goes further: it names the skill that
   works each queue.

## Rules

- Do not transition, assign or edit anything in this skill. It only reports. If the user asks
  for a change, say which transition would do it and whether they are allowed.
- If a tool returns an error about a missing `.kworum/config.yml`, tell the user the repository
  has not been onboarded to the SDLC yet.
