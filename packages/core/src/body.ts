/**
 * Work item body codec: the fields a backend stores as one markdown body (GitHub issue body;
 * ADO converts it to HTML fields) are rendered and parsed here so every markdown-backed
 * provider shares one format.
 *
 * Format (sections other than Summary are omitted when empty):
 *
 *   <!-- kworum:v1 -->
 *   ## Summary
 *   ## Acceptance criteria     - **AC-1:** Given … when … then …
 *   ## Definition of done      - [ ] item / - [x] item
 *   ## References              - REG-13
 *   ## Links                   - blocked-by: #12
 *   ## Notes                   (anything else, including unknown sections, preserved verbatim)
 */
import type { Criterion, DodItem, LinkKind, WorkItemLink, WorkItemRef } from "./types.js";
import { LINK_KINDS } from "./types.js";

export const BODY_MARKER = "<!-- kworum:v1 -->";

export interface BodyFields {
  summary: string;
  acceptanceCriteria: Criterion[];
  definitionOfDone: DodItem[];
  references: string[];
  links: WorkItemLink[];
  notes: string;
}

export interface RefCodec {
  format(ref: WorkItemRef): string;
  parse(text: string): WorkItemRef | null;
}

const SECTION = {
  summary: "Summary",
  criteria: "Acceptance criteria",
  dod: "Definition of done",
  references: "References",
  links: "Links",
  notes: "Notes",
} as const;

export function renderBody(fields: BodyFields, refs: RefCodec): string {
  const parts: string[] = [BODY_MARKER];
  parts.push(`## ${SECTION.summary}\n\n${fields.summary.trim() || "_No summary._"}`);
  if (fields.acceptanceCriteria.length) {
    const lines = fields.acceptanceCriteria.map((c) => `- **${c.id}:** ${indentContinuation(c.text.trim())}`);
    parts.push(`## ${SECTION.criteria}\n\n${lines.join("\n")}`);
  }
  if (fields.definitionOfDone.length) {
    const lines = fields.definitionOfDone.map((d) => `- [${d.done ? "x" : " "}] ${d.text.trim()}`);
    parts.push(`## ${SECTION.dod}\n\n${lines.join("\n")}`);
  }
  if (fields.references.length) {
    parts.push(`## ${SECTION.references}\n\n${fields.references.map((r) => `- ${r.trim()}`).join("\n")}`);
  }
  if (fields.links.length) {
    const lines = fields.links.map((l) => `- ${l.kind}: ${refs.format(l.ref)}`);
    parts.push(`## ${SECTION.links}\n\n${lines.join("\n")}`);
  }
  if (fields.notes.trim()) {
    parts.push(`## ${SECTION.notes}\n\n${fields.notes.trim()}`);
  }
  return parts.join("\n\n") + "\n";
}

export function parseBody(body: string | null | undefined, refs: RefCodec): BodyFields {
  const text = (body ?? "").replace(/\r\n/g, "\n");
  const out: BodyFields = {
    summary: "",
    acceptanceCriteria: [],
    definitionOfDone: [],
    references: [],
    links: [],
    notes: "",
  };
  const sections = splitSections(text.replace(BODY_MARKER, ""));
  const extraNotes: string[] = [];

  for (const s of sections) {
    const heading = s.heading?.toLowerCase().trim();
    switch (heading) {
      case undefined:
        // Text before any heading: an issue not written by the SDLC. Treat as summary.
        if (s.body.trim()) out.summary = s.body.trim();
        break;
      case SECTION.summary.toLowerCase():
        out.summary = s.body.trim() === "_No summary._" ? "" : s.body.trim();
        break;
      case SECTION.criteria.toLowerCase():
        out.acceptanceCriteria = parseCriteria(s.body);
        break;
      case SECTION.dod.toLowerCase():
        out.definitionOfDone = parseDod(s.body);
        break;
      case SECTION.references.toLowerCase():
        out.references = listItems(s.body);
        break;
      case SECTION.links.toLowerCase():
        out.links = parseLinks(s.body, refs);
        break;
      case SECTION.notes.toLowerCase():
        if (s.body.trim()) extraNotes.unshift(s.body.trim());
        break;
      default:
        extraNotes.push(`## ${s.heading}\n\n${s.body.trim()}`.trim());
    }
  }
  out.notes = extraNotes.join("\n\n");
  return out;
}

interface Section {
  heading?: string;
  body: string;
}

function splitSections(text: string): Section[] {
  const sections: Section[] = [];
  let current: Section = { body: "" };
  let inFence = false;
  for (const line of text.split("\n")) {
    if (/^\s*(```|~~~)/.test(line)) inFence = !inFence;
    const m = !inFence ? /^##\s+(.+?)\s*#*\s*$/.exec(line) : null;
    if (m) {
      sections.push(current);
      current = { heading: m[1], body: "" };
    } else {
      current.body += line + "\n";
    }
  }
  sections.push(current);
  return sections.filter((s) => s.heading !== undefined || s.body.trim());
}

/** Bullet items, joining indented continuation lines onto their item. */
function bulletBlocks(body: string): string[] {
  const items: string[] = [];
  for (const line of body.split("\n")) {
    const m = /^\s{0,3}[-*+]\s+(.*)$/.exec(line);
    if (m) items.push(m[1] ?? "");
    else if (items.length && /^\s+\S/.test(line)) items[items.length - 1] += "\n" + line.trim();
  }
  return items;
}

function listItems(body: string): string[] {
  return bulletBlocks(body)
    .map((s) => s.trim())
    .filter(Boolean);
}

function parseCriteria(body: string): Criterion[] {
  const out: Criterion[] = [];
  let next = 1;
  for (const raw of bulletBlocks(body)) {
    const m = /^\*\*(AC-\d+)\s*:?\*\*\s*:?\s*([\s\S]*)$/i.exec(raw.trim());
    if (m) {
      const id = (m[1] ?? "").toUpperCase();
      out.push({ id, text: (m[2] ?? "").trim() });
      next = Math.max(next, Number(id.slice(3)) + 1);
    } else if (raw.trim()) {
      out.push({ id: `AC-${next++}`, text: raw.trim() });
    }
  }
  return out;
}

function parseDod(body: string): DodItem[] {
  return bulletBlocks(body)
    .map((raw) => {
      const m = /^\[([ xX])\]\s*([\s\S]*)$/.exec(raw.trim());
      return m ? { text: (m[2] ?? "").trim(), done: m[1] !== " " } : { text: raw.trim(), done: false };
    })
    .filter((d) => d.text);
}

function parseLinks(body: string, refs: RefCodec): WorkItemLink[] {
  const out: WorkItemLink[] = [];
  for (const raw of bulletBlocks(body)) {
    const m = /^([a-z-]+)\s*:\s*(.+)$/i.exec(raw.trim());
    if (!m) continue;
    const kind = (m[1] ?? "").toLowerCase() as LinkKind;
    if (!(LINK_KINDS as readonly string[]).includes(kind)) continue;
    const ref = refs.parse((m[2] ?? "").trim());
    if (ref) out.push({ kind, ref });
  }
  return out;
}

function indentContinuation(text: string): string {
  return text.replace(/\n/g, "\n  ");
}
