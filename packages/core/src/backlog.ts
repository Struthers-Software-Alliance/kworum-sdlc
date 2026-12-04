/**
 * Backlog plan files: the reviewable markdown that `derive-backlog` writes and `create-backlog`
 * turns into work items. Parsing and validation are pure; creation lives in SdlcService.
 *
 *   # Backlog: Evaluations and reminders
 *
 *   Initiative: #50
 *
 *   ## F1: Evaluator opens an evaluation
 *   Type: feature
 *   Priority: high
 *   Blocked by: F2, #12
 *   References: docs/sdlc/evaluations/initiative-summary.md#capabilities, REQ-4
 *   Work item: #61            <- written back after creation; such items are skipped next time
 *
 *   Summary paragraph(s).
 *
 *   ### Acceptance criteria
 *   - Given …, when …, then …
 *
 *   ### Definition of Done    (tasks)
 *   - [ ] …
 *
 *   ### Notes                 (optional)
 */
import { PRIORITIES, type Criterion, type DodItem, type Priority, type WorkItemType } from "./types.js";

export const BACKLOG_TYPES = ["feature", "bug", "task"] as const satisfies readonly WorkItemType[];
export type BacklogType = (typeof BACKLOG_TYPES)[number];

export interface BacklogItem {
  /** Local id within the plan (F1, T3…), used for blocked-by between planned items. */
  id: string;
  title: string;
  type: BacklogType;
  priority?: Priority;
  /** Local ids or work item references (e.g. "#12"). */
  blockedBy: string[];
  references: string[];
  summary: string;
  acceptanceCriteria: Criterion[];
  definitionOfDone: DodItem[];
  notes: string;
  /** Set once the item has been created. */
  workItem?: string;
  line: number;
}

export interface BacklogPlan {
  title?: string;
  initiative?: string;
  items: BacklogItem[];
  /** Problems that stop creation. */
  errors: string[];
}

const FIELD = /^([A-Za-z][A-Za-z ]*?):\s*(.*)$/;
const KNOWN_FIELDS = new Set(["type", "priority", "blocked by", "references", "work item"]);
const ITEM_HEADING = /^##\s+([A-Za-z][A-Za-z0-9-]*)\s*:\s*(.+?)\s*$/;
/**
 * Sections for people, not items: `## Questions…` / `## Open questions…`, and the framing a
 * foundation plan carries (`## Summary`, `## Dependencies`, `## Out of scope`, `## Notes`).
 */
const QUESTIONS_HEADING = /^##\s+((open\s+)?questions|summary|dependencies|out of scope|notes)\b/i;

const splitList = (v: string) =>
  v
    .split(/[,;]/)
    .map((x) => x.trim())
    .filter((x) => x && !/^(none|-|n\/a)$/i.test(x));

export function parseBacklog(markdown: string): BacklogPlan {
  const lines = markdown.replace(/\r\n/g, "\n").split("\n");
  const plan: BacklogPlan = { items: [], errors: [] };
  let item: BacklogItem | null = null;
  let section: "fields" | "summary" | "criteria" | "dod" | "notes" | "other" = "fields";
  let inFence = false;
  const typed = new Set<BacklogItem>(); // items with an explicit "Type:" field
  let inQuestions = false;

  const finish = () => {
    if (!item) return;
    item.summary = item.summary.trim();
    item.notes = item.notes.trim();
    plan.items.push(item);
  };

  lines.forEach((raw, i) => {
    const line = raw.trimEnd();
    if (/^\s*(```|~~~)/.test(line)) inFence = !inFence;
    if (!inFence) {
      const h1 = /^#\s+(.+)$/.exec(line);
      if (h1 && !item) {
        plan.title = h1[1]!.replace(/^backlog:\s*/i, "").trim();
        return;
      }
      const heading = ITEM_HEADING.exec(line);
      if (heading) {
        finish();
        item = {
          id: heading[1]!,
          title: heading[2]!,
          type: "feature",
          blockedBy: [],
          references: [],
          summary: "",
          acceptanceCriteria: [],
          definitionOfDone: [],
          notes: "",
          line: i + 1,
        };
        section = "fields";
        return;
      }
      if (QUESTIONS_HEADING.test(line)) {
        // Questions for the product owner: plain text for people, not an item.
        finish();
        item = null;
        inQuestions = true;
        return;
      }
      if (/^##\s/.test(line)) {
        plan.errors.push(`Line ${i + 1}: "${line}" is not an item heading ("## <id>: <title>", e.g. "## F1: Export to CSV").`);
        return;
      }
      if (!item) {
        if (inQuestions) return;
        const f = FIELD.exec(line);
        if (f && f[1]!.toLowerCase() === "initiative") plan.initiative = f[2]!.trim() || undefined;
        return;
      }
      const sub = /^###\s+(.+?)\s*$/.exec(line);
      if (sub) {
        const name = sub[1]!.toLowerCase();
        section = /acceptance/.test(name) ? "criteria" : /definition of done|^dod$/.test(name) ? "dod" : /note/.test(name) ? "notes" : "other";
        if (section === "other") plan.errors.push(`${item.id}: unknown subsection "### ${sub[1]}" (use Acceptance criteria, Definition of Done or Notes).`);
        return;
      }
    }
    if (!item) return;

    if (section === "fields") {
      const f = !inFence && FIELD.exec(line);
      if (f && KNOWN_FIELDS.has(f[1]!.toLowerCase())) {
        if (f[1]!.toLowerCase() === "type") typed.add(item);
        applyField(plan, item, f[1]!.toLowerCase(), f[2]!.trim());
        return;
      }
      if (!line.trim()) return;
      section = "summary";
    }
    if (section === "summary") item.summary += `${raw}\n`;
    else if (section === "notes") item.notes += `${raw}\n`;
    else if (section === "criteria") {
      const m = /^\s*(?:[-*+]|\d+[.)])\s+(?:AC-\d+[:.]\s*)?(.+)$/.exec(line);
      if (m) item.acceptanceCriteria.push({ id: `AC-${item.acceptanceCriteria.length + 1}`, text: m[1]!.trim() });
      else if (line.trim() && item.acceptanceCriteria.length) {
        const last = item.acceptanceCriteria[item.acceptanceCriteria.length - 1]!;
        last.text += ` ${line.trim()}`;
      }
    } else if (section === "dod") {
      const m = /^\s*[-*+]\s+(?:\[([ xX])\]\s+)?(.+)$/.exec(line);
      if (m) item.definitionOfDone.push({ text: m[2]!.trim(), done: !!m[1] && m[1] !== " " });
    }
  });
  finish();

  validate(plan, typed);
  return plan;
}

function applyField(plan: BacklogPlan, item: BacklogItem, key: string, value: string): void {
  switch (key) {
    case "type": {
      const t = value.toLowerCase() as BacklogType;
      if ((BACKLOG_TYPES as readonly string[]).includes(t)) item.type = t;
      else plan.errors.push(`${item.id}: Type "${value}" is not one of ${BACKLOG_TYPES.join(", ")}.`);
      break;
    }
    case "priority": {
      const p = value.toLowerCase() as Priority;
      if ((PRIORITIES as readonly string[]).includes(p)) item.priority = p;
      else plan.errors.push(`${item.id}: Priority "${value}" is not one of ${PRIORITIES.join(", ")}.`);
      break;
    }
    case "blocked by":
      item.blockedBy = splitList(value);
      break;
    case "references":
      item.references = splitList(value);
      break;
    case "work item":
      item.workItem = value || undefined;
      break;
  }
}

function validate(plan: BacklogPlan, typed: ReadonlySet<BacklogItem>): void {
  const ids = new Map<string, BacklogItem>();
  for (const item of plan.items) {
    if (ids.has(item.id.toLowerCase())) plan.errors.push(`${item.id}: the id is used twice (line ${item.line}).`);
    ids.set(item.id.toLowerCase(), item);
  }
  for (const item of plan.items) {
    if (!typed.has(item)) plan.errors.push(`${item.id}: "Type:" is missing (feature, bug or task).`);
    if (item.title.trim().length < 3) plan.errors.push(`${item.id}: the title is too short.`);
    if (item.workItem) continue;
    if (!item.summary) plan.errors.push(`${item.id}: a summary paragraph is required under the fields.`);
    if (item.type === "task") {
      if (!item.definitionOfDone.length) plan.errors.push(`${item.id}: a task needs a "### Definition of Done" checklist.`);
    } else if (!item.acceptanceCriteria.length) {
      plan.errors.push(`${item.id}: a ${item.type} needs "### Acceptance criteria" (Given/When/Then).`);
    }
    for (const b of item.blockedBy) {
      if (/^#?\d+$/.test(b) || /^[A-Za-z][\w.-]*#\d+$/.test(b)) continue; // a work item reference
      if (!ids.has(b.toLowerCase())) plan.errors.push(`${item.id}: "Blocked by: ${b}" is neither an item in this plan nor a work item reference.`);
      if (b.toLowerCase() === item.id.toLowerCase()) plan.errors.push(`${item.id}: an item cannot block itself.`);
    }
  }
  const cycle = findCycle(plan.items);
  if (cycle) plan.errors.push(`Blocked-by cycle: ${cycle.join(" → ")}.`);
}

function findCycle(items: BacklogItem[]): string[] | null {
  const byId = new Map(items.map((i) => [i.id.toLowerCase(), i]));
  const state = new Map<string, "visiting" | "done">();
  const path: string[] = [];
  const visit = (id: string): string[] | null => {
    const s = state.get(id);
    if (s === "done") return null;
    if (s === "visiting") return [...path.slice(path.indexOf(id)), id].map((x) => byId.get(x)?.id ?? x);
    state.set(id, "visiting");
    path.push(id);
    for (const b of byId.get(id)?.blockedBy ?? []) {
      if (byId.has(b.toLowerCase())) {
        const c = visit(b.toLowerCase());
        if (c) return c;
      }
    }
    path.pop();
    state.set(id, "done");
    return null;
  };
  for (const id of byId.keys()) {
    const c = visit(id);
    if (c) return c;
  }
  return null;
}

/** Items in an order where every planned blocker comes before the items it blocks. */
export function creationOrder(items: BacklogItem[]): BacklogItem[] {
  const byId = new Map(items.map((i) => [i.id.toLowerCase(), i]));
  const out: BacklogItem[] = [];
  const seen = new Set<string>();
  const visit = (i: BacklogItem) => {
    const key = i.id.toLowerCase();
    if (seen.has(key)) return;
    seen.add(key);
    for (const b of i.blockedBy) {
      const dep = byId.get(b.toLowerCase());
      if (dep) visit(dep);
    }
    out.push(i);
  };
  items.forEach(visit);
  return out;
}

/** Record (or replace) an item's `Work item:` field in the plan text, keeping everything else. */
export function recordWorkItem(markdown: string, id: string, workItem: string): string {
  const eol = markdown.includes("\r\n") ? "\r\n" : "\n";
  const lines = markdown.split(/\r?\n/);
  const start = lines.findIndex((l) => {
    const m = ITEM_HEADING.exec(l.trimEnd());
    return !!m && m[1]!.toLowerCase() === id.toLowerCase();
  });
  if (start < 0) throw new Error(`No item "${id}" in the plan.`);
  let lastField = start;
  for (let i = start + 1; i < lines.length; i++) {
    const f = FIELD.exec(lines[i]!.trimEnd());
    if (!f || !KNOWN_FIELDS.has(f[1]!.toLowerCase())) break;
    if (f[1]!.toLowerCase() === "work item") {
      lines[i] = `Work item: ${workItem}`;
      return lines.join(eol);
    }
    lastField = i;
  }
  lines.splice(lastField + 1, 0, `Work item: ${workItem}`);
  return lines.join(eol);
}
