/**
 * Triage of incoming work (plan Phase 7, item 2): an issue filed outside the SDLC tools, in the
 * tracker's own page or one of the intake forms `kw adopt` writes, becomes a work item in intake.
 * Its form answers become the summary and acceptance criteria, it is checked for what the product
 * owner will need, and likely duplicates are named. No model: a triage agent can do more where
 * CI has one. Pure: SdlcService.triage reads and writes.
 */
import type { Criterion, WorkItem, WorkItemType } from "./types.js";

/** The questions the intake forms ask. The forms (written by setup) and this parser share them. */
export const INTAKE_FORM = {
  feature: {
    need: "What is needed, and for whom?",
    criteria: "Acceptance criteria",
    other: "Anything else",
  },
  bug: {
    happened: "What happened?",
    steps: "Steps to reproduce",
    expected: "What should happen instead?",
    environment: "Environment and version",
    criteria: "Acceptance criteria",
    other: "Anything else",
  },
} as const;

/** Marks the one triage comment on an item. */
export const TRIAGE_MARKER = "<!-- kworum:triage -->";

const NO_RESPONSE = /^_?no response_?$/i;

/**
 * A form's answers, by question: the sections a form posts as `### <question>` headings. Null
 * when the text has none of the intake forms' questions.
 */
export function parseFormAnswers(text: string): Map<string, string> | null {
  const known = new Set<string>(Object.values(INTAKE_FORM).flatMap((f) => Object.values(f).map((q) => q.toLowerCase())));
  const answers = new Map<string, string>();
  let current: string | null = null;
  let lines: string[] = [];
  const flush = () => {
    if (current !== null) {
      const value = lines.join("\n").trim();
      answers.set(current, NO_RESPONSE.test(value) ? "" : value);
    }
  };
  for (const line of text.replace(/\r\n/g, "\n").split("\n")) {
    const m = /^###\s+(.+?)\s*$/.exec(line);
    if (m) {
      flush();
      current = m[1]!.toLowerCase();
      lines = [];
    } else if (current !== null) lines.push(line);
  }
  flush();
  return [...answers.keys()].some((k) => known.has(k)) ? answers : null;
}

/** Criteria written one per line or bullet (an `AC-n:` prefix is kept as the id). */
export function parseCriteriaLines(text: string): Criterion[] {
  const out: { id?: string; text: string }[] = [];
  for (const raw of text.replace(/\r\n/g, "\n").split("\n")) {
    const line = raw.trim();
    if (!line) continue;
    const starts = /^([-*+]|\d+[.)])\s+/.test(line) || /^(\*\*)?AC-\d+/i.test(line) || /^given\b/i.test(line) || !out.length;
    const clean = line.replace(/^([-*+]|\d+[.)])\s+/, "");
    const id = /^\*{0,2}(AC-\d+)\*{0,2}\s*[:.)-]\s*\*{0,2}\s*/i.exec(clean);
    const body = id ? clean.slice(id[0].length) : clean;
    if (starts) out.push({ ...(id ? { id: id[1]!.toUpperCase() } : {}), text: body });
    else out[out.length - 1]!.text += ` ${body}`;
  }
  return out.map((c, i) => ({ id: c.id ?? `AC-${i + 1}`, text: c.text.trim() })).filter((c) => c.text);
}

export interface TriagedFields {
  summary: string;
  acceptanceCriteria: Criterion[];
  notes: string;
  /** Whether the body came from an intake form (and is rewritten in the work item format). */
  fromForm: boolean;
  /** The type the form says: the bug form asks what happened. Its label can arrive late. */
  type: WorkItemType;
}

/** The work item fields an incoming issue gives. */
export function triageFields(item: Pick<WorkItem, "type" | "summary" | "acceptanceCriteria" | "notes">): TriagedFields {
  const answers = parseFormAnswers(item.summary);
  if (!answers) return { summary: item.summary, acceptanceCriteria: item.acceptanceCriteria, notes: item.notes, fromForm: false, type: item.type };
  const get = (q: string) => answers.get(q.toLowerCase()) ?? "";
  const formType = answers.has(INTAKE_FORM.bug.happened.toLowerCase()) ? "bug" : answers.has(INTAKE_FORM.feature.need.toLowerCase()) ? "feature" : null;
  const type: WorkItemType = formType && (item.type === "feature" || item.type === "bug") ? formType : item.type;
  const parts =
    type === "bug"
      ? [
          get(INTAKE_FORM.bug.happened),
          get(INTAKE_FORM.bug.steps) && `**Steps to reproduce**\n\n${get(INTAKE_FORM.bug.steps)}`,
          get(INTAKE_FORM.bug.expected) && `**What should happen instead**\n\n${get(INTAKE_FORM.bug.expected)}`,
          get(INTAKE_FORM.bug.environment) && `**Environment and version:** ${get(INTAKE_FORM.bug.environment)}`,
        ]
      : [get(INTAKE_FORM.feature.need)];
  const known = new Set<string>(Object.values(INTAKE_FORM).flatMap((f) => Object.values(f).map((q) => q.toLowerCase())));
  const unknown = [...answers].filter(([q, a]) => !known.has(q) && a).map(([q, a]) => `**${q}**\n\n${a}`);
  return {
    summary: parts.filter(Boolean).join("\n\n"),
    acceptanceCriteria: parseCriteriaLines(get(INTAKE_FORM.feature.criteria)),
    notes: [get(INTAKE_FORM.feature.other), ...unknown, item.notes].filter(Boolean).join("\n\n"),
    fromForm: true,
    type,
  };
}

const STOP = new Set(
  "the a an and or of to in on for with when then given is are be it its this that from by at as not no can should would will user users".split(" "),
);
const words = (s: string) => new Set(s.toLowerCase().split(/[^a-z0-9]+/).filter((w) => w.length > 2 && !STOP.has(w)));

/** Open items whose titles share most of their words with this one, most similar first. */
export function similarItems(title: string, others: readonly Pick<WorkItem, "ref" | "title">[], limit = 3): Pick<WorkItem, "ref" | "title">[] {
  const mine = words(title);
  if (mine.size < 2) return [];
  return others
    .map((o) => {
      const theirs = words(o.title);
      const shared = [...mine].filter((w) => theirs.has(w)).length;
      return { o, score: shared / new Set([...mine, ...theirs]).size };
    })
    .filter((x) => x.score >= 0.5)
    .sort((a, b) => b.score - a.score)
    .slice(0, limit)
    .map((x) => x.o);
}

/** What the product owner will need that the item lacks. */
export function triageProblems(type: WorkItemType, criteria: readonly Criterion[], findings: readonly { criterion: string; problem: string }[]): string[] {
  if (!criteria.length) {
    return [
      type === "bug"
        ? 'Acceptance criteria: the correct behaviour, as "Given <the situation>, when <the action>, then <what should happen>".'
        : 'Acceptance criteria: what must be true when it is done, one per line, as "Given <situation>, when <action>, then <result>".',
    ];
  }
  return findings.map((f) => `${f.criterion}: ${f.problem}`);
}

export function renderTriage(r: { author: string | null; type: WorkItemType; problems: readonly string[]; duplicates: readonly Pick<WorkItem, "ref" | "title">[] }): string {
  const other: WorkItemType = r.type === "bug" ? "feature" : "bug";
  const lines = [
    `**SDLC** triage: ${r.author ? `thanks @${r.author}. ` : ""}This is filed as a **${r.type}** in \`intake\`, where the product owner reviews it next.`,
  ];
  if (r.problems.length) {
    lines.push("", "Before it can be worked on, it needs:", ...r.problems.map((p) => `- ${p}`), "", "Edit the issue to add them, or answer in a comment.");
  }
  if (r.duplicates.length) {
    lines.push("", `It may be the same as ${r.duplicates.map((d) => `${d.ref.display} (${d.title})`).join(", ")}. If so, the product owner cancels one (\`/kw cancel <why>\`).`);
  }
  lines.push("", `Not a ${r.type}? \`/kw type ${other}\`.`, "", TRIAGE_MARKER);
  return lines.join("\n");
}
