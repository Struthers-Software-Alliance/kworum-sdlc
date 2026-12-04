# Backlog plan format

A backlog plan is `docs/sdlc/<initiative>/backlog-plan.md`. People review and edit it in a pull
request. Then
`kw_create_backlog` (or `kw backlog <file>`) checks it and creates its items under the
initiative. Every problem is reported before anything is created.

```markdown
# Backlog: Evaluations and reminders

Initiative: #50

## F1: Respondent gets a reminder before progress expires
Type: feature
Priority: high
Blocked by: F2
References: docs/sdlc/evaluations-and-reminders/initiative-summary.md#capabilities, REQ-12

Respondents with unfinished progress get one reminder, so fewer evaluations expire unanswered.

### Acceptance criteria
- Given a respondent with unfinished progress, when 24 hours remain before it expires, then one
  reminder email is sent to them.
- Given a reminder was sent, when another hour passes, then no second reminder is sent.
- Given the form owner turned reminders off, when 24 hours remain, then no reminder is sent.

### Notes
Email copy comes from the product owner (question 2 below).

## F2: Form owner turns reminders on or off
Type: feature
References: docs/sdlc/evaluations-and-reminders/initiative-summary.md#capabilities

…

## Questions for the product owner

1. Who signs the reminder email: the form owner or the organisation?
```

## Rules

- **Header:** `# Backlog: <initiative title>`, then `Initiative: <ref>` before the first item.
- **Items:** `## <id>: <title>`. The id is short and unique in the file (F1, F2, B1…), and other
  items refer to it in `Blocked by`. Titles are at least three characters.
- **Fields** go directly under the heading, one per line:
  - `Type:` is required: `feature`, `bug` or `task`;
  - `Priority:` is `critical`, `high`, `normal` or `low` (default normal);
  - `Blocked by:` takes ids from this plan, or existing work items (`#12`), separated by commas;
  - `References:` takes document anchors and requirement ids, separated by commas, and
    `roadmap:<entry id>` to link the item to an entry of the repository's roadmap file;
  - `Work item:` is written by the tool when the item is created. Do not write it yourself.
- **Summary:** the paragraph(s) after the fields. Required.
- **`### Acceptance criteria`:** a list, one criterion per bullet, in Given/When/Then form.
  Required for features and bugs. A bullet may wrap onto following lines.
- **`### Definition of Done`:** a checklist (`- [ ] …`). Required for tasks.
- **`### Notes`:** optional free text, copied to the work item.
- **`## Questions for the product owner`** (or `## Open questions`) after the last item holds
  plain text for people. It is not an item and is ignored by creation. So are `## Summary`,
  `## Dependencies`, `## Out of scope` and `## Notes` (a foundation plan's framing). Keep
  `Initiative:` above them, right under the title.
- Any other `##` heading without `<id>:` is reported as an error, so a mistyped item heading is
  never silently dropped.

## What creation does

1. It checks the whole plan:
   - the format;
   - the initiative is in `design` or `development`;
   - the user's role for each item type;
   - that existing blockers exist;
   - that there are no `Blocked by` cycles.

   It reports criteria warnings, and creates nothing if there is any error.
2. It creates items in dependency order, each under the initiative, with its blockers linked.
   It writes `Work item: #n` into the file after each one.
3. With `markReady`, it moves features and bugs to `ready`.
4. If a run stops part-way, fix the problem and run it again: items with a `Work item:` are
   skipped.
