/** The answers that drive a setup, and the defaults suggested from what was detected. */
import { basename } from "node:path";
import type { Person, Role } from "@kworum-sdlc/core";
import type { RepoFacts } from "./facts.js";
import type { TestCommand } from "./scan.js";

export type SetupMode = "init" | "adopt";
export type PolicyPreset = "solo" | "team" | "strict";
export type DocContext = { overview: string[]; architecture: string[]; requirements: string[]; design: string[]; other: string[] };

export interface SetupAnswers {
  mode: SetupMode;
  /** Target directory (repository root). */
  dir: string;
  project: { name: string; description?: string };
  backend: "github" | "azure-devops";
  target: { owner: string; repo: string };
  /** init: create the hosted repository (it must not exist yet). */
  createRemote: boolean;
  private: boolean;
  defaultBranch: string;
  stack: { languages: string[]; frameworks: string[]; databases: string[]; packageManager?: string; cloud?: string };
  testing: { frameworks: string[]; commands: TestCommand[] };
  /** Documents already in the repository that skills should read (repo-relative paths). */
  context: DocContext;
  /** init: documents to copy into the new repository as inputs (paths on this machine). */
  inputs: { overview: string[]; architecture: string[]; requirements: string[] };
  /** Logins, or one backend group reference ("@org/team"), per role. */
  roles: Partial<Record<Role, string[]>>;
  policy: PolicyPreset;
  environments: { test?: string; production?: string };
  /** An optional first initiative to open (e.g. "MVP", "Phase 10"). */
  initiative?: { title: string; summary?: string };
  bootstrapLabels: boolean;
  /**
   * A code repository of a product built in several (ADR-014): its home, as `github:<owner>/<repo>`
   * or a folder. Its configuration then holds only what is its own; roles, policy and the rest are
   * the home's, so they are not asked.
   */
  extends?: string;
}

/** Transitions whose separation-of-duties policy the presets set. */
/** gateCheck: what CI does with a state changed without the SDLC tools (ADR-007). */
export const POLICY_PRESETS: Record<PolicyPreset, { label: string; selfApproval: Record<string, "block" | "warn" | "off">; gateCheck: "report" | "revert" }> = {
  solo: { label: "Solo: one person may do everything (no separation-of-duties checks)", selfApproval: { accept: "off", "test-pass": "off", "uat-pass": "off" }, gateCheck: "report" },
  team: { label: "Small team: allowed, but recorded with a warning", selfApproval: {}, gateCheck: "report" },
  strict: { label: "Strict: someone else must accept, test and approve", selfApproval: { accept: "block", "test-pass": "block", "uat-pass": "block" }, gateCheck: "revert" },
};

export const STACK_PRESETS = {
  "node-next-postgres": {
    label: "Node.js + Next.js + PostgreSQL",
    stack: { languages: ["TypeScript"], frameworks: ["Next.js", "React"], databases: ["PostgreSQL"], packageManager: "npm", cloud: "AWS" },
    testing: {
      frameworks: ["Vitest", "Playwright"],
      commands: [
        { command: "npm test", cwd: "", label: "tests" },
        { command: "npx playwright test", cwd: "", label: "e2e" },
      ],
    },
  },
  "dotnet-postgres": {
    label: ".NET (ASP.NET Core) + PostgreSQL",
    stack: { languages: ["C#"], frameworks: ["ASP.NET Core"], databases: ["PostgreSQL"], packageManager: "dotnet", cloud: "Azure" },
    testing: {
      frameworks: ["xUnit", "Playwright"],
      commands: [{ command: "dotnet test", cwd: "", label: "tests" }],
    },
  },
  other: {
    label: "Other / decide later",
    stack: { languages: [], frameworks: [], databases: [] },
    testing: { frameworks: [], commands: [] },
  },
} as const;
export type StackPreset = keyof typeof STACK_PRESETS;

export interface Suggestions {
  me?: Person;
  /** Contributors from the hosting backend, most active first. */
  contributors?: Person[];
}

/** Defaults for every answer, from the facts. The prompts start from these. */
export function suggestAnswers(facts: RepoFacts, mode: SetupMode, s: Suggestions = {}): SetupAnswers {
  const origin = facts.git.origin;
  const me = s.me?.login;
  const people = suggestedPeople(facts, s);
  const context: DocContext = { overview: [], architecture: [], requirements: [], design: [], other: [] };
  // "other" documents are offered but not selected by default: skills can still find them.
  for (const d of facts.docs) if (d.kind !== "other") context[d.kind].push(d.path);
  const detected = facts.stack;
  const suggested: SetupAnswers = {
    mode,
    dir: facts.dir,
    project: { name: facts.guess.name, description: facts.guess.description },
    backend: origin?.backend === "azure-devops" ? "azure-devops" : "github",
    target:
      origin?.backend === "github"
        ? { owner: origin.owner, repo: origin.repo }
        : { owner: me ?? "", repo: slugName(basename(facts.dir)) },
    createRemote: mode === "init" && !origin,
    private: true,
    defaultBranch: facts.git.defaultBranch ?? "main",
    stack: {
      languages: detected.languages,
      frameworks: detected.frameworks,
      databases: detected.databases,
      packageManager: detected.packageManager,
    },
    testing: { frameworks: detected.testFrameworks, commands: detected.testCommands },
    context: mode === "adopt" ? context : { overview: [], architecture: [], requirements: [], design: [], other: [] },
    inputs: { overview: [], architecture: [], requirements: [] },
    roles: me
      ? { "product-owner": [me], architect: [me], engineer: people.length ? people : [me], tester: [] }
      : { engineer: people },
    policy: people.length <= 1 ? "solo" : "team",
    environments: { test: "staging", production: "production" },
    bootstrapLabels: true,
  };
  return facts.config ? withExistingConfig(suggested, facts.config) : suggested;
}

const isRecord = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);
const strings = (v: unknown): string[] | undefined => (Array.isArray(v) && v.every((x) => typeof x === "string") ? v : undefined);
const str = (v: unknown): string | undefined => (typeof v === "string" && v ? v : undefined);

/**
 * A re-run (`--force`) starts from the answers already in .kworum/config.yml, not from what is
 * detected, so regenerating the files keeps the team's roles, environments and context.
 */
export function withExistingConfig(a: SetupAnswers, c: Record<string, unknown>): SetupAnswers {
  const out: SetupAnswers = { ...a, project: { ...a.project }, stack: { ...a.stack }, context: { ...a.context }, environments: { ...a.environments } };
  if (isRecord(c.project)) {
    out.project.name = str(c.project.name) ?? out.project.name;
    out.project.description = str(c.project.description) ?? out.project.description;
  }
  if (isRecord(c.repo)) out.defaultBranch = str(c.repo.defaultBranch) ?? out.defaultBranch;
  if (isRecord(c.roles)) {
    out.roles = Object.fromEntries(Object.entries(c.roles).flatMap(([r, v]) => (strings(v) ? [[r, strings(v)!]] : [])));
  }
  if (isRecord(c.environments)) out.environments = { test: str(c.environments.test), production: str(c.environments.production) };
  if (isRecord(c.stack)) {
    const s = c.stack;
    out.stack = {
      languages: strings(s.languages) ?? [],
      frameworks: strings(s.frameworks) ?? [],
      databases: strings(s.databases) ?? [],
      packageManager: str(s.packageManager),
      cloud: str(s.cloud),
    };
  }
  if (isRecord(c.context)) {
    const x = c.context;
    out.context = { overview: strings(x.overview) ?? [], architecture: strings(x.architecture) ?? [], requirements: strings(x.requirements) ?? [], design: strings(x.design) ?? [], other: strings(x.other) ?? [] };
  }
  const policy = presetOf(c.policy);
  if (policy) out.policy = policy;
  // A code repository of a product stays one on a re-run (ADR-014).
  const home = str(c.extends);
  if (home) {
    out.extends = home;
    out.bootstrapLabels = false;
  }
  return out;
}

/** The preset a policy section was generated from, if it still matches one. */
function presetOf(p: unknown): PolicyPreset | undefined {
  if (!isRecord(p)) return undefined;
  const sa = JSON.stringify(Object.entries(isRecord(p.selfApproval) ? p.selfApproval : {}).sort());
  const gate = p.gateCheck ?? "report";
  const presets = Object.keys(POLICY_PRESETS) as PolicyPreset[];
  const same = (k: PolicyPreset) => JSON.stringify(Object.entries(POLICY_PRESETS[k].selfApproval).sort()) === sa;
  return presets.find((k) => same(k) && POLICY_PRESETS[k].gateCheck === gate) ?? presets.find(same);
}

/** Automation and AI-agent accounts: they contribute commits but do not hold SDLC roles. */
export const NON_HUMAN_LOGIN = /(\[bot\]|-bot$|^bot-|^(claude|copilot|github-actions|dependabot|renovate|codex|devin|cursor|sweep|snyk)$)/i;

/** Logins of people who have worked on the repository, most active first. */
export function suggestedPeople(facts: RepoFacts, s: Suggestions = {}): string[] {
  const out: string[] = [];
  const add = (login?: string) => {
    if (!login || NON_HUMAN_LOGIN.test(login)) return;
    if (!out.some((o) => o.toLowerCase() === login.toLowerCase())) out.push(login);
  };
  for (const c of s.contributors ?? []) add(c.login);
  for (const a of facts.git.authors) add(a.githubLogin);
  if (!out.length && s.me) add(s.me.login);
  return out.slice(0, 10);
}

export function slugName(text: string): string {
  return (
    text
      .toLowerCase()
      .replace(/[^a-z0-9._-]+/g, "-")
      .replace(/^-+|-+$/g, "") || "project"
  );
}
