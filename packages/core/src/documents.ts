/** Stage document linter: required sections present and non-empty (config/documents.yml). */
import type { DocumentSchemas } from "./config.js";

export interface LintResult {
  type: string;
  ok: boolean;
  /** Problems that make the document unusable as input to the next stage. */
  errors: string[];
  /** Sections containing TBD: allowed, but each is an open item. */
  openItems: string[];
  sections: string[];
}

const normalise = (s: string) =>
  s
    .toLowerCase()
    .replace(/^[\d.\s]+/, "") // "3. Capabilities" -> "capabilities"
    .replace(/[^a-z0-9]+/g, " ")
    .trim();

/** A document's `##` sections, keyed by normalised heading ("3. Capabilities" → "capabilities"). */
export function documentSections(markdown: string): Map<string, { heading: string; body: string }> {
  const bodies = new Map<string, { heading: string; body: string }>();
  let current: { heading: string; body: string } | null = null;
  let inFence = false;
  for (const line of markdown.replace(/\r\n/g, "\n").split("\n")) {
    if (/^\s*(```|~~~)/.test(line)) inFence = !inFence;
    const m = !inFence ? /^##\s+(.+?)\s*#*\s*$/.exec(line) : null;
    if (m) {
      current = { heading: m[1] ?? "", body: "" };
      bodies.set(normalise(current.heading), current);
    } else if (current) {
      current.body += line + "\n";
    }
  }
  return bodies;
}

/** The body of the `## <heading>` section, or null. */
export function sectionBody(markdown: string, heading: string): string | null {
  return documentSections(markdown).get(normalise(heading))?.body ?? null;
}

export function lintDocument(markdown: string, type: string, schemas: DocumentSchemas): LintResult {
  const schema = schemas[type];
  if (!schema) {
    return { type, ok: false, errors: [`Unknown document type "${type}". Known: ${Object.keys(schemas).join(", ")}`], openItems: [], sections: [] };
  }

  const bodies = documentSections(markdown);

  const errors: string[] = [];
  const openItems: string[] = [];
  for (const section of schema.sections) {
    const found = bodies.get(normalise(section));
    if (!found) {
      errors.push(`Missing section "## ${section}".`);
      continue;
    }
    const content = found.body.replace(/<!--[\s\S]*?-->/g, "").trim();
    if (!content) errors.push(`Section "${section}" is empty; write "None identified." if there is nothing to say.`);
    else if (/\bTBD\b/.test(content)) openItems.push(section);
  }

  return { type, ok: errors.length === 0, errors, openItems, sections: [...bodies.values()].map((b) => b.heading) };
}

/**
 * Where an item's stage document lives, from its references: a reference ending in
 * `<type>.md` names the file; otherwise a folder reference (ending in "/") holds `<type>.md`.
 */
export function documentPath(references: readonly string[], type: string): string | null {
  const file = references.find((r) => r.replace(/[#?].*$/, "").endsWith(`/${type}.md`) || r === `${type}.md`);
  if (file) return file.replace(/[#?].*$/, "");
  const folder = references.find((r) => r.endsWith("/"));
  return folder ? `${folder}${type}.md` : null;
}
