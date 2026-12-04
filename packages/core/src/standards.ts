/**
 * Standards (Phase 5): what the architecture and DevOps owners want new systems built with. The
 * planning skills read them at runtime: `propose-architecture` reads the architecture standards,
 * `request-infrastructure` the DevOps catalog.
 *
 * Each domain is a folder with up to three markdown files under `.claude/`:
 * - `options.md`: the approved choices, and when to pick each (no versions: those are looked up
 *   live when a proposal is written);
 * - `instructions.md`: the rules a proposal or request must follow, and what the reviewer checks;
 * - `template.md`: the document to fill in (when absent, the skill's own template).
 *
 * The product ships defaults in `standards/<domain>/`. An organization that owns its standards
 * points `.kworum/config.yml` at its own: `standards.<domain>` is `github:<owner>/<repo>[@<ref>]`
 * or a folder (relative to the repository root). The configured source replaces the defaults
 * whole: options are not merged.
 */
import { join } from "node:path";
import { DEFAULT_CONFIG_DIR } from "./config.js";

export const STANDARDS_DOMAINS = ["architecture", "devops"] as const;
export type StandardsDomain = (typeof STANDARDS_DOMAINS)[number];

export const STANDARDS_FILES = ["options", "instructions", "template"] as const;
export type StandardsFile = (typeof STANDARDS_FILES)[number];

export interface Standards {
  domain: StandardsDomain;
  /** Where they were read from: "kworum defaults", "github:org/repo", or a folder. */
  source: string;
  files: Partial<Record<StandardsFile, string>>;
  /** Files the source does not have. */
  missing: StandardsFile[];
}

export type StandardsSource =
  | { kind: "default"; dir: string }
  | { kind: "github"; owner: string; repo: string; ref?: string }
  | { kind: "path"; path: string };

/** The product's standards/ folder, next to its config/ folder. */
export const DEFAULT_STANDARDS_DIR = join(DEFAULT_CONFIG_DIR, "..", "standards");

/** Where a domain's standards come from, given `standards.<domain>` from the config (or nothing). */
export function standardsSource(domain: StandardsDomain, spec?: string): StandardsSource {
  if (!spec?.trim()) return { kind: "default", dir: join(DEFAULT_STANDARDS_DIR, domain) };
  const gh = /^github:([A-Za-z0-9-]+)\/([A-Za-z0-9._-]+)(?:@(.+))?$/.exec(spec.trim());
  if (gh) return { kind: "github", owner: gh[1]!, repo: gh[2]!, ...(gh[3] ? { ref: gh[3] } : {}) };
  if (/^[a-z]+:/i.test(spec.trim()) && !/^[a-z]:[\\/]/i.test(spec.trim())) {
    throw new Error(`standards.${domain} "${spec}" is not a source: use github:<owner>/<repo>[@<ref>] or a folder path.`);
  }
  return { kind: "path", path: spec.trim() };
}

export function describeSource(s: StandardsSource): string {
  if (s.kind === "default") return "kworum defaults";
  if (s.kind === "github") return `github:${s.owner}/${s.repo}${s.ref ? `@${s.ref}` : ""}`;
  return s.path;
}

/** The repository-relative path of one standards file. */
export const standardsFilePath = (file: StandardsFile) => `.claude/${file}.md`;
