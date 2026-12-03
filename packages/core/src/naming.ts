import type { WorkItem } from "./types.js";

export function slugify(text: string, maxLength = 40): string {
  const slug = text
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
  if (slug.length <= maxLength) return slug || "work";
  const cut = slug.slice(0, maxLength);
  const lastDash = cut.lastIndexOf("-");
  return (lastDash > maxLength / 2 ? cut.slice(0, lastDash) : cut).replace(/-+$/, "");
}

/** Expand a branch pattern: {id}, {slug}, {type}. */
export function branchName(pattern: string, item: Pick<WorkItem, "ref" | "title" | "type">): string {
  return pattern
    .replaceAll("{id}", item.ref.id)
    .replaceAll("{slug}", slugify(item.title))
    .replaceAll("{type}", item.type);
}
