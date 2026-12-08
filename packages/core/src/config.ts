/** Loading of the SDLC's own rule files (config/*.yml) and a target repo's .kworum/config.yml. */
import { existsSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parse as parseYaml } from "yaml";
import { z } from "zod";
import { GATE_CHECK_MODES } from "./integrity.js";
import { DigestPolicySchema } from "./digest.js";
import { NudgePolicySchema } from "./nudges.js";
import { WipPolicySchema } from "./wip.js";
import { RELEASE_TRIGGERS } from "./release.js";
import { repositorySource } from "./product.js";
import { FLAGS, PRIORITIES, ROLES, STATES, WORK_ITEM_TYPES } from "./types.js";

/**
 * The product's config/ folder. From packages/core/src or dist it is three levels up; from the
 * bundled bin/*.mjs that the plugin runs, one level up.
 */
export const DEFAULT_CONFIG_DIR = (() => {
  const candidates = ["../../../config/", "../config/"].map((rel) => fileURLToPath(new URL(rel, import.meta.url)));
  return candidates.find((dir) => existsSync(join(dir, "gates.yml"))) ?? candidates[0]!;
})();

export function readYamlFile(path: string): unknown {
  return parseYaml(readFileSync(path, "utf8"));
}

// ---------------------------------------------------------------- gates.yml

const State = z.enum(STATES);
const Role = z.enum(ROLES);
const Flag = z.enum(FLAGS);
const WorkItemType = z.enum(WORK_ITEM_TYPES);

const OwnerRule = z
  .string()
  .regex(/^(keep|none|actor|role:[a-z-]+|actorOf:[a-z]+(@parent)?)$/, "invalid owner rule");

const SelfApprovalPolicy = z.enum(["block", "warn", "off"]);

/** The types a lane setting can name: those tested by hand and signed off in UAT. */
export const LANE_TYPES = ["feature", "bug", "defect"] as const;
const LaneType = z.enum(LANE_TYPES);

export const TransitionRuleSchema = z.object({
  name: z.string().regex(/^[a-z][a-z-]*$/),
  from: z.array(State).min(1),
  to: State,
  roles: z.array(Role).default([]),
  system: z.boolean().default(false),
  /**
   * The event that performs a system transition: a merged pull request (`kw sync`), or a release
   * by the repository's `release.trigger` (ADR-012: a production deployment, a tag, or
   * `kw release`). `deployed-to-production`, the earlier name, is read as `released`.
   * `entered`: applied as soon as an item enters one of the rule's from-states (a lane,
   * ADR-013).
   */
  trigger: z
    .enum(["pull-request-merged", "released", "entered", "deployed-to-production"])
    .optional()
    .transform((t) => (t === "deployed-to-production" ? "released" : t)),
  /** For a rule applied on its own (`entered`): what its audit comment says, e.g. the setting behind it. */
  note: z.string().optional(),
  types: z.array(WorkItemType).optional(),
  requires: z.array(z.string()).default([]),
  addFlags: z.array(Flag).default([]),
  removeFlags: z.array(Flag).default([]),
  owner: OwnerRule.default("keep"),
  selfApproval: z.object({ against: State, policy: SelfApprovalPolicy }).optional(),
  /**
   * The work waiting for this transition is a queue (`kw next`), described to people by this
   * label, e.g. "Ready to accept".
   */
  queue: z.string().min(1).optional(),
});
export type TransitionRule = z.infer<typeof TransitionRuleSchema>;

export const CreationRuleSchema = z.object({
  initial: State,
  roles: z.array(Role).min(1),
  requires: z.array(z.string()).default([]),
  owner: OwnerRule.default("none"),
  /**
   * An item of this type flags its parent (e.g. a defect blocks the feature it was found in) until
   * every such child has reached `until` or a terminal state.
   */
  blocksParent: z.object({ flag: Flag, until: State }).optional(),
});
export type CreationRule = z.infer<typeof CreationRuleSchema>;

export const GatesConfigSchema = z
  .object({
    version: z.literal(1),
    states: z.record(State, z.object({ gate: z.string(), terminal: z.boolean() })),
    creation: z.record(WorkItemType, CreationRuleSchema),
    transitions: z.array(TransitionRuleSchema).min(1),
  })
  .superRefine((cfg, ctx) => {
    const names = new Set<string>();
    for (const t of cfg.transitions) {
      if (names.has(t.name)) ctx.addIssue({ code: "custom", message: `duplicate transition ${t.name}` });
      names.add(t.name);
      if (!t.system && t.roles.length === 0) {
        ctx.addIssue({ code: "custom", message: `transition ${t.name} needs roles or system: true` });
      }
    }
  });
export type GatesConfig = z.infer<typeof GatesConfigSchema>;

export function loadGatesConfig(path = join(DEFAULT_CONFIG_DIR, "gates.yml")): GatesConfig {
  return GatesConfigSchema.parse(readYamlFile(path));
}

/** YAML text as data (a file read from another repository, such as a product's home). */
export function parseYamlText(text: string): unknown {
  return parseYaml(text);
}

/** A gates.yml read as text (a product home's, ADR-014), checked like a file. */
export function parseGatesConfig(text: string): GatesConfig {
  return GatesConfigSchema.parse(parseYaml(text));
}

// ---------------------------------------------------------------- documents.yml

export const DocumentSchemasSchema = z.record(
  z.string(),
  z.object({ title: z.string(), sections: z.array(z.string()).min(1) }),
);
export type DocumentSchemas = z.infer<typeof DocumentSchemasSchema>;

export function loadDocumentSchemas(path = join(DEFAULT_CONFIG_DIR, "documents.yml")): DocumentSchemas {
  return DocumentSchemasSchema.parse(readYamlFile(path));
}

/** A documents.yml read as text (a product home's, ADR-014). */
export function parseDocumentSchemas(text: string): DocumentSchemas {
  return DocumentSchemasSchema.parse(parseYaml(text));
}

// ---------------------------------------------------------------- .kworum/config.yml

const GitHubTarget = z.object({ owner: z.string().min(1), repo: z.string().min(1) });
/**
 * The tracker's GitHub target, with an optional project board kept in step with the items'
 * state and priority (ADR-016). The sync itself is the GitHub provider's; this only validates it.
 */
const GitHubTrackerTarget = GitHubTarget.extend({
  project: z
    .object({
      number: z.number().int().positive(),
      /** The organization or user that owns the project. Default: the repository's owner. */
      owner: z.string().min(1).optional(),
      /** The single-select fields; created when missing. `priority: false` leaves priority off the board. */
      fields: z
        .object({
          state: z.string().min(1).default("SDLC state"),
          priority: z.union([z.string().min(1), z.literal(false)]).default("SDLC priority"),
        })
        .default({ state: "SDLC state", priority: "SDLC priority" }),
      /** The option for a state or priority whose option is named otherwise, e.g. development: In progress. */
      options: z.partialRecord(z.enum([...STATES, ...PRIORITIES]), z.string().min(1)).default({}),
    })
    .optional(),
});
const MemoryTarget = z.object({
  stateFile: z.string().optional(),
  /** The login you act as on this backend (the KWORUM_USER environment variable overrides it). */
  user: z.string().min(1).optional(),
});
/** A backend group reference ("@org/team") or an explicit list of logins. */
const RoleRef = z.union([z.string().min(1), z.array(z.string().min(1))]);

/**
 * The version of `.kworum/config.yml` this release reads. A change that would break an existing
 * file raises it, with a migration note in docs/configuration.md; a file without `version` is 1.
 */
export const CONFIG_VERSION = 1;

export const RepoConfigSchema = z.object({
  version: z.literal(CONFIG_VERSION).default(CONFIG_VERSION),
  /**
   * The product's home (ADR-014), for a code repository of a product in several: `<backend>:<name>`
   * or a folder. Its configuration is the product's, and this file holds only what is this
   * repository's own (product.ts). Set on the effective configuration, after the merge.
   */
  extends: z.string().min(1).optional(),
  /** The product's other code repositories (ADR-014), in its home: `<backend>:<name>` or folders. */
  repositories: z.array(z.string().min(1)).default([]),
  tracker: z.object({
    backend: z.enum(["github", "memory", "azure-devops"]),
    github: GitHubTrackerTarget.optional(),
    memory: MemoryTarget.optional(),
  }),
  repo: z
    .object({
      backend: z.enum(["github", "memory", "azure-devops"]),
      github: GitHubTarget.optional(),
      defaultBranch: z.string().default("main"),
      branchPattern: z.string().default("feature/issue-{id}-{slug}"),
    })
    .optional(),
  roles: z.partialRecord(Role, RoleRef).default({}),
  policy: z
    .object({
      selfApproval: z.record(z.string(), SelfApprovalPolicy).default({}),
      /** What the gate check does with a state changed without the SDLC tools (ADR-007). */
      gateCheck: z.enum(GATE_CHECK_MODES).default("report"),
      /** pr-validate (ADR-008): branches it does not check, besides kworum/*, dependabot/* and renovate/*. */
      prValidate: z.object({ exempt: z.array(z.string()).default([]) }).default({ exempt: [] }),
      /** Reminders on items that waited too long (ADR-010). Absent: none. `nudges: {}` uses the defaults. */
      nudges: NudgePolicySchema.optional(),
      /** The daily digest to the team's chat (ADR-015). Absent: none. The webhook URL is a secret. */
      digest: DigestPolicySchema.optional(),
      /** Work-in-progress limits (ADR-017), per state and per person. Absent: none. */
      wip: WipPolicySchema.optional(),
      /** Lanes (ADR-013): types whose testing is the automated tests (merged → UAT). */
      testing: z.object({ automated: z.array(LaneType).default([]) }).default({ automated: [] }),
      /** Lanes (ADR-013): types with no UAT sign-off (tested → ready for release). */
      uat: z.object({ skip: z.array(LaneType).default([]) }).default({ skip: [] }),
    })
    .default({ selfApproval: {}, gateCheck: "report", prValidate: { exempt: [] }, testing: { automated: [] }, uat: { skip: [] } }),
  environments: z
    .object({ test: z.string().optional(), production: z.string().optional() })
    .default({}),
  /**
   * What releases work (ADR-012): a deployment to `environments.production` (the default when
   * it is set), a pushed tag matching `tags`, or `kw release <version>` by `roles` (the default
   * otherwise). `notes`: write release notes into the GitHub release of a tag.
   */
  release: z
    .object({
      trigger: z.enum(RELEASE_TRIGGERS).optional(),
      tags: z.string().min(1).default("v*"),
      roles: z.array(Role).min(1).default(["product-owner"]),
      notes: z.boolean().default(true),
    })
    .default({ tags: "v*", roles: ["product-owner"], notes: true }),
  project: z.object({ name: z.string().min(1), description: z.string().optional() }).optional(),
  /** What the repository is built with; guides architecture and test skills. */
  stack: z
    .object({
      languages: z.array(z.string()).default([]),
      frameworks: z.array(z.string()).default([]),
      databases: z.array(z.string()).default([]),
      packageManager: z.string().optional(),
      cloud: z.string().optional(),
    })
    .optional(),
  /** Files Kworum keeps up to date from the tracker (`kw export`). */
  exports: z
    .object({
      /** A curated roadmap JSON file whose progress is derived from work items (core/roadmap.ts). */
      roadmap: z
        .object({
          path: z.string().min(1),
          /** When a work item counts as done: once released (default), or once its UAT has passed. */
          doneWhen: z.enum(["released", "uat-passed"]).default("released"),
        })
        .optional(),
      /**
       * The dashboard, kept as a markdown file on a branch of its own by the daily sweep
       * (ADR-015), for a static site to serve. Nothing is pushed to the default branch.
       */
      dashboard: z
        .object({
          branch: z.string().min(1).default("kworum/dashboard"),
          path: z.string().min(1).default("index.md"),
          days: z.number().int().positive().default(30),
        })
        .optional(),
    })
    .optional(),
  /**
   * Where the planning skills read the organization's standards (core/standards.ts): per domain,
   * github:<owner>/<repo>[@<ref>] or a folder. Absent: the defaults that ship with Kworum.
   */
  standards: z.object({ architecture: z.string().optional(), devops: z.string().optional() }).default({}),
  /** Existing documents the skills read for context (paths relative to the repo root). */
  context: z
    .object({
      overview: z.array(z.string()).default([]),
      architecture: z.array(z.string()).default([]),
      requirements: z.array(z.string()).default([]),
      /** The design system: style guide, components, brand. The design skill follows it; the build and test skills check against it. */
      design: z.array(z.string()).default([]),
      other: z.array(z.string()).default([]),
    })
    .optional(),
});
export type RepoConfig = z.infer<typeof RepoConfigSchema>;

export const REPO_CONFIG_PATH = join(".kworum", "config.yml");

/** Walk up from `start` to find a directory containing .kworum/config.yml. */
export function findRepoConfig(start: string): string | null {
  let dir = resolve(start);
  for (;;) {
    const candidate = join(dir, REPO_CONFIG_PATH);
    if (existsSync(candidate)) return candidate;
    const parent = dirname(dir);
    if (parent === dir) return null;
    dir = parent;
  }
}

/** Keys a config has that the schema does not know, as dotted paths. Unknown keys are otherwise ignored, so a typo goes unnoticed. */
export function unknownConfigKeys(raw: unknown): string[] {
  return unknownKeys(RepoConfigSchema, raw, "");
}

function unknownKeys(schema: z.ZodType, value: unknown, path: string): string[] {
  let s = schema as z.ZodType & { def: { type: string; innerType?: z.ZodType }; shape?: Record<string, z.ZodType> };
  while (s.def.type === "optional" || s.def.type === "default" || s.def.type === "nullable") s = s.def.innerType as typeof s;
  if (s.def.type !== "object" || !s.shape || !value || typeof value !== "object" || Array.isArray(value)) return [];
  const out: string[] = [];
  for (const [k, v] of Object.entries(value)) {
    const p = path ? `${path}.${k}` : k;
    if (!(k in s.shape)) out.push(p);
    else out.push(...unknownKeys(s.shape[k]!, v, p));
  }
  return out;
}

export function parseRepoConfig(raw: unknown): RepoConfig {
  const version = (raw as { version?: unknown } | null)?.version;
  if (version !== undefined && version !== CONFIG_VERSION) {
    throw new Error(
      typeof version === "number" && Number.isInteger(version) && version > CONFIG_VERSION
        ? `.kworum/config.yml is version ${version}, but this kw reads up to version ${CONFIG_VERSION}. Update kw (see the README's Install section).`
        : `.kworum/config.yml has version ${JSON.stringify(version)}; the current version is ${CONFIG_VERSION}.`,
    );
  }
  const parsed = RepoConfigSchema.safeParse(raw);
  if (!parsed.success) {
    const lines = parsed.error.issues.map((i) => `- ${i.path.join(".") || "(top level)"}: ${i.message}`);
    throw new Error(`.kworum/config.yml is not valid:\n${lines.join("\n")}`);
  }
  const cfg = parsed.data;
  if (cfg.tracker.backend === "github" && !cfg.tracker.github) {
    throw new Error("tracker.github { owner, repo } is required when tracker.backend is github");
  }
  // Each names a repository the runtime can reach (ADR-014); a malformed one says how to write it.
  cfg.repositories.forEach((r, i) => repositorySource(r, `repositories[${i}]`));
  if (cfg.extends) repositorySource(cfg.extends, "extends");
  return cfg;
}

export function loadRepoConfig(path: string): RepoConfig {
  return parseRepoConfig(readYamlFile(path));
}
