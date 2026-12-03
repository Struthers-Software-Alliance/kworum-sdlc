/** Builds an SdlcService for a target repo from its .kworum/config.yml. Shared by the MCP server and CLI. */
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, isAbsolute, join, resolve } from "node:path";
import {
  type BacklogOptions,
  type BacklogResult,
  type DocumentSchemas,
  parseBacklog,
  recordWorkItem,
  GateEngine,
  RoleDirectory,
  SdlcService,
  findRepoConfig,
  loadDocumentSchemas,
  loadGatesConfig,
  loadRepoConfig,
  type RepoConfig,
  type HostingProvider,
  type RepoProvider,
  type TrackerProvider,
} from "@kworum-sdlc/core";
import { GitHubHosting, GitHubProvider, createOctokit } from "@kworum-sdlc/provider-github";
import { MemoryProvider } from "@kworum-sdlc/provider-memory";

export interface RuntimeOptions {
  /** Directory to start looking for .kworum/config.yml (default: project dir env vars, then cwd). */
  cwd?: string;
  /** Use this config instead of reading one. */
  config?: RepoConfig;
  /** Override providers (tests). */
  tracker?: TrackerProvider;
  repo?: RepoProvider;
}

export interface Runtime {
  service: SdlcService;
  config: RepoConfig;
  /** Root of the target repo (the directory holding .kworum/). */
  root: string;
}

export function projectDir(): string {
  return process.env.KWORUM_PROJECT_DIR || process.env.CLAUDE_PROJECT_DIR || process.cwd();
}

export function createRuntime(opts: RuntimeOptions = {}): Runtime {
  const start = opts.cwd ?? projectDir();
  let config = opts.config;
  let root = resolve(start);
  if (!config) {
    const path = findRepoConfig(start);
    if (!path) {
      throw new Error(`No .kworum/config.yml found from ${start} upward. Run the onboard-repo skill (or create one) first.`);
    }
    config = loadRepoConfig(path);
    root = dirname(dirname(path));
  }

  const tracker = opts.tracker ?? makeTracker(config, root);
  const repo = opts.repo ?? makeRepo(config, root, tracker);
  const gates = new GateEngine(loadGatesConfig(customisation(root, "gates.yml")), config.policy.selfApproval);
  const roles = new RoleDirectory(config.roles, tracker);
  const service = new SdlcService({ tracker, repo, gates, roles, documents: documentSchemas(root), repoConfig: config });
  return { service, config, root };
}

/**
 * Teams customise the workflow per repo:
 * - .kworum/gates.yml replaces the default state machine (validated the same way);
 * - .kworum/documents.yml adds document types or overrides default ones by name.
 */
function customisation(root: string, file: string): string | undefined {
  const path = join(root, ".kworum", file);
  return existsSync(path) ? path : undefined;
}

function documentSchemas(root: string): DocumentSchemas {
  const defaults = loadDocumentSchemas();
  const custom = customisation(root, "documents.yml");
  return custom ? { ...defaults, ...loadDocumentSchemas(custom) } : defaults;
}

/** Account-level hosting operations for a backend (repository setup). */
export function createHosting(backend: "github" | "azure-devops"): HostingProvider {
  switch (backend) {
    case "github":
      return new GitHubHosting(createOctokit());
    case "azure-devops":
      throw new Error("Azure DevOps support is not built yet (plan Phase 7). Choose GitHub for now.");
  }
}

const memoryProviders = new Map<string, MemoryProvider>();

function memoryProvider(config: RepoConfig, root: string): MemoryProvider {
  const file = config.tracker.memory?.stateFile ?? join(".kworum", "memory.json");
  const path = isAbsolute(file) ? file : join(root, file);
  let p = memoryProviders.get(path);
  if (!p) {
    p = new MemoryProvider({ stateFile: path, filesRoot: root, currentUser: { login: process.env.KWORUM_USER || "local-user" } });
    memoryProviders.set(path, p);
  }
  return p;
}

function makeTracker(config: RepoConfig, root: string): TrackerProvider {
  switch (config.tracker.backend) {
    case "github":
      return new GitHubProvider({ ...config.tracker.github!, defaultBranch: config.repo?.defaultBranch });
    case "memory":
      return memoryProvider(config, root);
    case "azure-devops":
      throw new Error("The Azure DevOps provider is not built yet (plan Phase 7).");
  }
}

function makeRepo(config: RepoConfig, root: string, tracker: TrackerProvider): RepoProvider | undefined {
  const repo = config.repo;
  if (!repo) return tracker instanceof GitHubProvider || tracker instanceof MemoryProvider ? tracker : undefined;
  switch (repo.backend) {
    case "github": {
      const target = repo.github ?? config.tracker.github;
      if (!target) throw new Error("repo.github { owner, repo } is required");
      if (tracker instanceof GitHubProvider && tracker.owner === target.owner && tracker.repo === target.repo) return tracker;
      return new GitHubProvider({ ...target, defaultBranch: repo.defaultBranch });
    }
    case "memory":
      return memoryProvider(config, root);
    case "azure-devops":
      throw new Error("The Azure DevOps provider is not built yet (plan Phase 7).");
  }
}

/**
 * Create a backlog from a plan file (see core's backlog.ts for the format). Each created item's
 * reference is written back into the file as soon as it exists, so a failed run can be repeated.
 */
export async function createBacklogFromFile(
  rt: Runtime,
  path: string,
  opts: Omit<BacklogOptions, "onCreated"> = {},
): Promise<BacklogResult & { path: string }> {
  const file = isAbsolute(path) ? path : join(rt.root, path);
  if (!existsSync(file)) throw new Error(`No backlog plan at ${file}.`);
  const plan = parseBacklog(readFileSync(file, "utf8"));
  const result = await rt.service.createBacklog(plan, {
    ...opts,
    onCreated: (item, ref) => {
      writeFileSync(file, recordWorkItem(readFileSync(file, "utf8"), item.id, ref.display));
    },
  });
  return { ...result, path: file };
}
