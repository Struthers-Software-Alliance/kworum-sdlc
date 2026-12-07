# ADR-015: the daily digest and the published dashboard

**Status:** accepted (2026-12-07)

## Context

Kworum tells people about work in two places: on the item (nudges, ADR-010; audit comments)
and when they ask (`/kw:next`, `kw dashboard`). A person who does not open the tracker or Claude
Code that day does not learn what waits for them. The nudge on an item reaches them only
through the tracker's own notifications, one item at a time. Nobody outside Claude Code sees
the dashboard unless someone runs it and pastes it.

Phase 7, item 6, asks for a daily digest per person, to Slack or Microsoft Teams, and for the
dashboard to be published by the daily sweep.

## Decision

1. **The digest is opt-in, per repository.** `policy.digest` in `.kworum/config.yml` turns it
   on, and `chat` (`slack` or `teams`) says which payload to send. A message that mentions
   people is the team's choice, as nudges are.

2. **One message to a channel, with a section per person.** Each section is for someone in an
   SDLC role, and lists:
   - the items waiting in the queues their roles work (the transitions with a `queue:` in the
     gate rules) that nobody owns or that they own. These are the items `/kw:next` shows them,
     without evaluating each one's gates;
   - the open items they own that passed a nudge limit, with the reason. The limits are
     `policy.nudges`, or its defaults when reminders are off. The digest and the nudges always
     agree on what is stale.

   People with nothing are left out. A digest with nobody in it is not posted. One message keeps
   it to a single webhook, and teammates can see where work is piling up. Sending a direct
   message to each person would need a bot token and a user directory per chat tool. The plan
   also offered the digest as a tracker comment. That is not built: the nudges already comment
   on each item, and a digest comment would need a tracker item that is not work.

3. **The webhook URL is a secret, never in the config.** It comes from the environment
   (`KWORUM_DIGEST_WEBHOOK`). The generated workflow passes the repository secret of that name
   to the action. Without it, the digest is written only to the run's summary page.

4. **Mentions are mapped, not guessed.** Tracker logins are not chat identities. With
   `mentions` (login → Slack member id, or Teams sign-in name), a person is mentioned and so
   notified. Without a mapping, they are named in bold.

5. **Payloads.** Slack gets an incoming-webhook message in Slack's markup. Teams gets an
   Adaptive Card message: the body that a Teams workflow started by "When a Teams webhook request
   is received" posts to a channel. The older Office 365 connectors are being retired. Both are
   rendered in the core from the same neutral digest, and the CLI posts them.

6. **The dashboard is published by the daily sweep.** It is always written to the run's summary
   page. With `exports.dashboard`, it is also kept as a markdown file on a branch of its own
   (default `kworum/dashboard`), as one commit replaced each run. GitHub Pages can serve that
   branch. The branch holds nothing else, the default branch is never pushed to, and no pull
   request is opened, because the file is generated output and nobody reviews it.

7. **Run by the daily sweep.** The action's `digest` and `dashboard` steps (inputs `digest` and
   `dashboard`, default on) run on the schedule and on manual runs. `kw digest --dry-run`
   prints the digest without posting it.

## Consequences

- People learn once a day, where they already talk, what waits for them. The digest and the
  dashboard read every open item's history, as the nudges do, so the daily run takes longer on a
  large tracker.
- The digest posts at the sweep's time, 05:23 UTC by default. A team in another time zone edits
  the workflow's `cron`. A manual run posts it again.
- A Pages site can be public even for a private repository, depending on the plan. The
  configuration reference says to check this, because the dashboard names items and people.
- Syncing state, owner and priority to a GitHub Projects board, the third part of item 6, is
  left for a later change. It belongs to the GitHub provider, and is optional.
