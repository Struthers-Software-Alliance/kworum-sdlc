/**
 * Releases (ADR-012): the version an item went out in, which tags are releases, and release
 * notes. Pure: SdlcService.release, releaseTag and releaseNotes read and write.
 */
import type { WorkItem, WorkItemType } from "./types.js";

export const RELEASE_TRIGGERS = ["deployment", "tag", "manual"] as const;
export type ReleaseTrigger = (typeof RELEASE_TRIGGERS)[number];

/** Marks a release's audit comment with its version, so a version's items can be found again. */
export const releaseMarker = (version: string) => `<!-- kworum:release ${version} -->`;

/** The section of a published release the notes fill; text around it is kept. */
export const NOTES_START = "<!-- kworum:release-notes -->";
export const NOTES_END = "<!-- /kworum:release-notes -->";

/** Whether a tag is a release: `*` matches any run of characters, everything else itself. */
export function tagMatches(pattern: string, tag: string): boolean {
  const re = new RegExp(`^${pattern.split("*").map((p) => p.replace(/[.+?^${}()|[\]\\]/g, "\\$&")).join(".*")}$`);
  return re.test(tag);
}

/** A version as it is written in a marker and a comment: no spaces, never empty. */
export function checkVersion(version: string): string | null {
  if (!version.trim()) return "Give the version: `kw release 1.4.0`.";
  if (/\s/.test(version.trim())) return `A version has no spaces: "${version}".`;
  if (/--|>/.test(version)) return `A version cannot contain "--" or ">": "${version}".`;
  return null;
}

const GROUPS: { title: string; types: WorkItemType[] }[] = [
  { title: "Features", types: ["feature"] },
  { title: "Bug fixes", types: ["bug"] },
  { title: "Other changes", types: ["task"] },
];

/**
 * Release notes for a version: its items grouped by type, each with a link. Defects fix work in
 * the same release, so they are left out.
 */
export function renderReleaseNotes(version: string, items: readonly Pick<WorkItem, "ref" | "type" | "title" | "url">[]): string {
  const lines = [`## ${version}`];
  for (const g of GROUPS) {
    const of = items.filter((i) => g.types.includes(i.type)).sort((a, b) => Number(a.ref.id) - Number(b.ref.id) || a.ref.id.localeCompare(b.ref.id));
    if (!of.length) continue;
    lines.push("", `### ${g.title}`, "", ...of.map((i) => `- ${i.title.trim()} (${i.url ? `[${i.ref.display}](${i.url})` : i.ref.display})`));
  }
  if (lines.length === 1) lines.push("", "No features, bug fixes or other changes recorded for this version.");
  return lines.join("\n");
}

/** A published release's text with the notes put between the markers (replacing earlier notes). */
export function withNotes(existing: string | null | undefined, notes: string): string {
  const section = `${NOTES_START}\n${notes.trim()}\n${NOTES_END}`;
  const text = (existing ?? "").replace(/\r\n/g, "\n");
  const start = text.indexOf(NOTES_START);
  const end = text.indexOf(NOTES_END);
  if (start >= 0 && end > start) return text.slice(0, start) + section + text.slice(end + NOTES_END.length);
  return text.trim() ? `${text.trimEnd()}\n\n${section}\n` : `${section}\n`;
}
