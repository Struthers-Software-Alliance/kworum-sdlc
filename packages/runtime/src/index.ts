/** Builds an SdlcService for a target repo from its .kworum/config.yml. Shared by the MCP server and CLI. */
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { basename, dirname, isAbsolute, join, resolve } from "node:path";
import {
  RepositorySet,
  describeRepository,
  extendsProblems,
  homeProblems,
  mergeProductConfig,
  parseDocumentSchemas,
  parseGatesConfig,
  parseRepoConfig,
  parseYamlText,
  readYamlFile,
  repositorySource,
  type NamedRepository,
  type RepositorySource,
  type BacklogOptions,
  type BacklogResult,
  type DocumentSchemas,
  parseBacklog,
  recordWorkItem,
  GateEngine,
  RoleDirectory,
  SdlcService,
  findRepoConfig,
  guardCommand,
  type RoadmapResult,
  loadDocumentSchemas,
  loadGatesConfig,
  withLanes,
  loadRepoConfig,
  type RepoConfig,
  type HostingProvider,
  STANDARDS_FILES,
  describeSource,
  standardsFilePath,
  standardsSource,
  type Standards,
  type StandardsDomain,
  type StandardsFile,
  type RepoProvider,
  type TrackerProvider,
  digestPayload,
  renderDashboard,
  renderDigest,
} from "@kworum-sdlc/core";
import { GitHubHosting, GitHubProjectBoard, GitHubProvider, createOctokit, type BoardSyncResult, type GraphQL } from "@kworum-sdlc/provider-github";
import { MemoryProvider } from "@kworum-sdlc/provider-memory";

export interface RuntimeOptions {
  /** Directory to start looking for .kworum/config.yml (default: project dir env vars, then cwd). */
  cwd?: string;
  /** Use this config instead of reading one. */
  config?: RepoConfig;
  /** Override providers (tests). */
  tracker?: TrackerProvider;
  repo?: RepoProvider;
  /** Act for this login, with their roles: an automation account running their comment command (ADR-011). */
  actingAs?: string;
  /** Clock override (milliseconds): what "now" is for the service (the demo seeds history with it). */
  now?: () => number;
  /** The product's home, already read (loadRuntime reads one on a hosting service). */
  home?: HomeFiles;
}

/** A product home's shared files (ADR-014), read from its repository or folder. */
export interface HomeFiles {
  /** As `extends` names it. */
  source: string;
  /** Its .kworum/config.yml, as data. */
  config: Record<string, unknown>;
  /** Its .kworum/gates.yml and documents.yml, if it has them. */
  gates?: string;
  documents?: string;
  /** A folder home's root (its memory tracker's files are relative to it). */
  root?: string;
}

/** The product's repositories as this runtime sees them (ADR-014). */
export interface ProductView {
  /** The home, as `extends` names it; null in the home itself. */
  home: string | null;
  /** This repository's name, as the others show its pull requests. */
  here: string;
  /** The product's other repositories, by name. */
  others: string[];
  /** In a code repository: whether the home lists it in `repositories`. */
  listed: boolean;
}

export interface Runtime {
  service: SdlcService;
  config: RepoConfig;
  /** Root of the target repo (the directory holding .kworum/). */
  root: string;
  /** The organization's standards for a domain (core/standards.ts), from wherever the config says. */
  standards(domain: StandardsDomain): Promise<Standards>;
  /** Set when the product is built in several repositories (ADR-014). */
  product?: ProductView;
}

/** The token for the product's other repositories (ADR-014): a workflow's own reaches only its repository. */
export const PRODUCT_TOKEN_ENV = "KWORUM_TOKEN";
const productToken = () => process.env[PRODUCT_TOKEN_ENV] || undefined;

const isObject = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);

/**
 * The runtime for a repository, reading its product's home first when its configuration
 * `extends` one on a hosting service (ADR-014). What the CLI, the MCP server and the hooks use.
 */
export async function loadRuntime(opts: RuntimeOptions = {}): Promise<Runtime> {
  if (opts.config || opts.home) return createRuntime(opts);
  const path = findRepoConfig(opts.cwd ?? projectDir());
  const raw = path ? readYamlFile(path) : null;
  if (!path || !isObject(raw) || typeof raw.extends !== "string") return createRuntime(opts);
  const src = repositorySource(raw.extends, "extends");
  if (src.kind === "path") return createRuntime(opts);
  return createRuntime({ ...opts, home: await readHostedHome(src, raw.extends) });
}

/** A home on a hosting service: its .kworum/ files from its default branch (or the ref given). */
async function readHostedHome(src: Extract<RepositorySource, { kind: "hosted" }>, source: string): Promise<HomeFiles> {
  const [owner, repo] = src.name.split("/");
  if (src.backend !== "github" || !owner || !repo) {
    throw new Error(`extends "${source}" is not a home kw can read: write github:<owner>/<repo>, or a folder path.`);
  }
  const gh = createOctokit(productToken());
  const read = async (path: string): Promise<string | null> => {
    try {
      const { data } = await gh.repos.getContent({ owner, repo, path, ...(src.ref ? { ref: src.ref } : {}) });
      return !Array.isArray(data) && data.type === "file" && "content" in data ? Buffer.from(data.content, "base64").toString("utf8") : null;
    } catch (e) {
      const status = (e as { status?: number }).status;
      if (status === 404) return null;
      throw new Error(`Cannot read ${path} from ${source}, this product's home (${status ?? (e as Error).message}). ${HOME_ACCESS}`);
    }
  };
  const config = await read(".kworum/config.yml");
  if (config === null) {
    throw new Error(`Cannot read .kworum/config.yml from ${source}, this product's home (extends): it has none on its default branch, or the token cannot see the repository. ${HOME_ACCESS}`);
  }
  const parsed = parseYamlText(config);
  if (!isObject(parsed)) throw new Error(`${source}'s .kworum/config.yml is not a configuration.`);
  const [gates, documents] = await Promise.all([read(".kworum/gates.yml"), read(".kworum/documents.yml")]);
  return { source, config: parsed, ...(gates !== null ? { gates } : {}), ...(documents !== null ? { documents } : {}) };
}

const HOME_ACCESS =
  `In a workflow, store a token that can read the home and write its issues in the ${PRODUCT_TOKEN_ENV} secret ` +
  "(the generated workflow passes it to the action as product-token); from a terminal, check that `gh auth status` " +
  "shows an account that can see the repository.";

/** A home in a folder: its .kworum/ files from disk. */
function readFolderHome(path: string, source: string, from: string): HomeFiles {
  const root = resolve(from, path);
  const file = (name: string) => {
    const p = join(root, ".kworum", name);
    return existsSync(p) ? readFileSync(p, "utf8") : null;
  };
  const config = file("config.yml");
  if (config === null) throw new Error(`extends "${source}": ${join(root, ".kworum", "config.yml")} does not exist. Name the folder of the product's home.`);
  const parsed = parseYamlText(config);
  if (!isObject(parsed)) throw new Error(`${source}'s .kworum/config.yml is not a configuration.`);
  const gates = file("gates.yml");
  const documents = file("documents.yml");
  return { source, config: parsed, root, ...(gates !== null ? { gates } : {}), ...(documents !== null ? { documents } : {}) };
}

/** A code repository's effective configuration: its home's, with its own settings (ADR-014). */
function productConfig(local: Record<string, unknown>, home: HomeFiles, root: string): RepoConfig {
  const problems = [...homeProblems(home.config, home.source), ...extendsProblems(local, home.source)];
  for (const file of ["gates.yml", "documents.yml"]) {
    if (existsSync(join(root, ".kworum", file))) {
      problems.push(`.kworum/${file} is the product's, in its home (${home.source}): every repository applies the same, so delete it here and change the home's.`);
    }
  }
  if (problems.length) throw new Error(`.kworum/config.yml extends ${home.source}, and:\n${problems.map((p) => `- ${p}`).join("\n")}`);
  return parseRepoConfig(mergeProductConfig(home.config, local));
}

export function projectDir(): string {
  return process.env.KWORUM_PROJECT_DIR || process.env.CLAUDE_PROJECT_DIR || process.cwd();
}

/**
 * The runtime for a repository. A configuration that `extends` a home in a folder is read here; one
 * on a hosting service needs `home` given (loadRuntime reads it).
 */
export function createRuntime(opts: RuntimeOptions = {}): Runtime {
  const start = opts.cwd ?? projectDir();
  let config = opts.config;
  let root = resolve(start);
  let home = opts.home;
  if (!config) {
    const path = findRepoConfig(start);
    if (!path) {
      throw new Error(`No .kworum/config.yml found from ${start} upward: this repository is not on the SDLC yet. Run "kw adopt" here (or "kw init" for a new repository).`);
    }
    root = dirname(dirname(path));
    const raw = readYamlFile(path);
    if (isObject(raw) && typeof raw.extends === "string") {
      const src = repositorySource(raw.extends, "extends");
      home ??= src.kind === "path" ? readFolderHome(src.path, raw.extends, root) : undefined;
      if (!home) throw new Error(`.kworum/config.yml extends ${raw.extends}, which is read before the runtime is made (loadRuntime).`);
      config = productConfig(raw, home, root);
    } else {
      config = loadRepoConfig(path);
    }
  }
  // The tracker's files (a memory tracker's state) are the home's when it is a folder.
  const trackerRoot = home?.root ?? root;
  const several = !!config.extends || config.repositories.length > 0;
  const tracker = opts.tracker ?? makeTracker(config, trackerRoot, several);
  const here = opts.repo ?? makeRepo(config, root, tracker, several);
  const product = here && several && !opts.repo ? productRepositories(config, root, trackerRoot, here, tracker) : undefined;
  const repo = product ? new RepositorySet(product.here, product.others) : here;
  const gates = new GateEngine(
    withLanes(home ? (home.gates ? parseGatesConfig(home.gates) : loadGatesConfig()) : loadGatesConfig(customisation(root, "gates.yml")), config.policy),
    config.policy.selfApproval,
  );
  const roles = new RoleDirectory(config.roles, tracker);
  const service = new SdlcService({
    tracker,
    repo,
    gates,
    roles,
    documents: home ? { ...loadDocumentSchemas(), ...(home.documents ? parseDocumentSchemas(home.documents) : {}) } : documentSchemas(root),
    repoConfig: config,
    ...(opts.actingAs ? { actingAs: { login: opts.actingAs.replace(/^@/, "") } } : {}),
    ...(opts.now ? { now: opts.now } : {}),
  });
  const resolved = config;
  return {
    service,
    config: resolved,
    root,
    standards: (domain) => readStandards(domain, resolved, root),
    ...(product ? { product: product.view } : {}),
  };
}

/** A repository's name, as the product's other repositories show its pull requests. */
function repositoryName(p: RepoProvider, fallback: string): string {
  if (p instanceof GitHubProvider) return p.name;
  if (p instanceof MemoryProvider && p.repository) return p.repository;
  return fallback;
}

/**
 * The product's repositories (ADR-014): this one, and the others (the home, and the home's
 * `repositories`), each with a provider. Folders in `repositories` are relative to the home.
 */
function productRepositories(
  config: RepoConfig,
  root: string,
  homeRoot: string,
  here: RepoProvider,
  tracker: TrackerProvider,
): { here: NamedRepository; others: NamedRepository[]; view: ProductView } {
  const hereName = repositoryName(here, basename(root));
  const sources = [...(config.extends ? [{ spec: config.extends, from: root }] : []), ...config.repositories.map((spec) => ({ spec, from: homeRoot }))];
  const others: NamedRepository[] = [];
  let listed = !config.extends;
  for (const { spec, from } of sources) {
    const src = repositorySource(spec, "repositories");
    const provider = otherRepository(src, from, homeRoot, config, tracker);
    const name = repositoryName(provider, spec);
    const same = src.kind === "path" ? resolve(from, src.path) === resolve(root) : name.toLowerCase() === hereName.toLowerCase();
    if (same) {
      if (from === homeRoot && config.extends) listed = true;
      continue;
    }
    if (!others.some((o) => o.name === name)) others.push({ name, provider });
  }
  return { here: { name: hereName, provider: here }, others, view: { home: config.extends ?? null, here: hereName, others: others.map((o) => o.name), listed } };
}

/** A provider for another repository of the product. */
function otherRepository(src: RepositorySource, from: string, homeRoot: string, config: RepoConfig, tracker: TrackerProvider): RepoProvider {
  if (src.kind === "path") {
    const dir = resolve(from, src.path);
    // A folder home holds the memory tracker, which is also its repository.
    if (dir === resolve(homeRoot) && tracker instanceof MemoryProvider) return tracker;
    return memoryRepository(dir, config);
  }
  const [owner, repo] = src.name.split("/");
  if (src.backend !== "github" || !owner || !repo) throw new Error(`"${describeRepository(src)}" is not a repository kw can reach: write github:<owner>/<repo>, or a folder path.`);
  if (tracker instanceof GitHubProvider && tracker.owner.toLowerCase() === owner.toLowerCase() && tracker.repo.toLowerCase() === repo.toLowerCase()) return tracker;
  const items = config.tracker.github;
  return new GitHubProvider({ owner, repo, token: productToken(), ...(items ? { tracker: { owner: items.owner, repo: items.repo } } : {}) });
}

/**
 * Read a domain's standards: the files under `.claude/` of the shipped defaults, a folder, or a
 * GitHub repository (its default branch, or the ref given), with the token the CLI uses.
 */
export async function readStandards(domain: StandardsDomain, config: RepoConfig, root: string): Promise<Standards> {
  const src = standardsSource(domain, config.standards?.[domain]);
  const source = describeSource(src);
  const files: Standards["files"] = {};
  const missing: StandardsFile[] = [];
  const fromDisk = (dir: string, f: StandardsFile) => {
    const path = join(dir, standardsFilePath(f));
    return existsSync(path) ? readFileSync(path, "utf8") : null;
  };
  const gh = src.kind === "github" ? createOctokit() : null;
  for (const f of STANDARDS_FILES) {
    let text: string | null;
    if (src.kind === "default") text = fromDisk(src.dir, f);
    else if (src.kind === "path") text = fromDisk(isAbsolute(src.path) ? src.path : join(root, src.path), f);
    else {
      try {
        const { data } = await gh!.repos.getContent({ owner: src.owner, repo: src.repo, path: standardsFilePath(f), ...(src.ref ? { ref: src.ref } : {}) });
        text = !Array.isArray(data) && data.type === "file" && "content" in data ? Buffer.from(data.content, "base64").toString("utf8") : null;
      } catch (e) {
        const status = (e as { status?: number }).status;
        if (status !== 404) throw new Error(`Cannot read the ${domain} standards from ${source} (${status ?? (e as Error).message}): the GitHub token needs read access to that repository.`);
        text = null;
      }
    }
    if (text === null) missing.push(f);
    else files[f] = text;
  }
  if (!Object.keys(files).length) {
    throw new Error(
      `No ${domain} standards at ${source}: it has none of ${STANDARDS_FILES.map((f) => standardsFilePath(f)).join(", ")}. Check standards.${domain} in .kworum/config.yml, or remove it to use the Kworum defaults.`,
    );
  }
  return { domain, source, files, missing };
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

/** The memory backend's store in a file, one per file in the process. */
function memoryStore(path: string, root: string, config: RepoConfig, repository?: string): MemoryProvider {
  let p = memoryProviders.get(path);
  if (!p) {
    p = new MemoryProvider({
      stateFile: path,
      filesRoot: root,
      currentUser: { login: process.env.KWORUM_USER || config.tracker.memory?.user || "local-user" },
      ...(repository ? { repository } : {}),
    });
    memoryProviders.set(path, p);
  }
  return p;
}

/** The memory tracker, its state file relative to the tracker's folder (a folder home's, ADR-014). */
function memoryProvider(config: RepoConfig, root: string, repository?: string): MemoryProvider {
  const file = config.tracker.memory?.stateFile ?? join(".kworum", "memory.json");
  return memoryStore(isAbsolute(file) ? file : join(root, file), root, config, repository);
}

/** A folder as one of a product's code repositories on the memory backend (ADR-014). */
function memoryRepository(dir: string, config: RepoConfig): MemoryProvider {
  return memoryStore(join(dir, ".kworum", "memory.json"), dir, config, basename(dir));
}

function makeTracker(config: RepoConfig, root: string, several: boolean): TrackerProvider {
  switch (config.tracker.backend) {
    case "github": {
      const { owner, repo } = config.tracker.github!;
      // In a code repository, the tracker is its home: another repository, reached with the product's token.
      if (config.extends) return new GitHubProvider({ owner, repo, token: productToken() });
      return new GitHubProvider({ owner, repo, defaultBranch: config.repo?.defaultBranch });
    }
    case "memory":
      return memoryProvider(config, root, several ? basename(root) : undefined);
    case "azure-devops":
      throw new Error("The Azure DevOps provider is not built yet (plan Phase 7).");
  }
}

function makeRepo(config: RepoConfig, root: string, tracker: TrackerProvider, several: boolean): RepoProvider | undefined {
  const repo = config.repo;
  const items = config.tracker.github ? { tracker: { owner: config.tracker.github.owner, repo: config.tracker.github.repo } } : {};
  if (config.extends) {
    // A code repository of a product (ADR-014): `repo` names it, and its pull requests close the home's items.
    if (!repo) return undefined;
    switch (repo.backend) {
      case "github":
        if (!repo.github) throw new Error(`repo.github { owner, repo } must name this repository: it extends ${config.extends}, whose repository holds the work items.`);
        return new GitHubProvider({ ...repo.github, defaultBranch: repo.defaultBranch, ...items });
      case "memory":
        return memoryRepository(root, config);
      case "azure-devops":
        throw new Error("The Azure DevOps provider is not built yet (plan Phase 7).");
    }
  }
  if (!repo) return tracker instanceof GitHubProvider || tracker instanceof MemoryProvider ? tracker : undefined;
  switch (repo.backend) {
    case "github": {
      const target = repo.github ?? config.tracker.github;
      if (!target) throw new Error("repo.github { owner, repo } is required");
      if (tracker instanceof GitHubProvider && tracker.owner === target.owner && tracker.repo === target.repo) return tracker;
      return new GitHubProvider({ ...target, defaultBranch: repo.defaultBranch, ...items });
    }
    case "memory":
      return tracker instanceof MemoryProvider ? tracker : memoryProvider(config, root, several ? basename(root) : undefined);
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

/** Bring the configured roadmap file (`exports.roadmap` in .kworum/config.yml) up to date. */
export async function exportRoadmapFile(
  rt: Runtime,
  opts: { check?: boolean; today?: string } = {},
): Promise<RoadmapResult & { path: string }> {
  const cfg = rt.config.exports?.roadmap;
  if (!cfg) throw new Error("No roadmap export is configured: add exports.roadmap.path to .kworum/config.yml.");
  const file = join(rt.root, cfg.path);
  if (!existsSync(file)) throw new Error(`No roadmap file at ${cfg.path}.`);
  const result = await rt.service.exportRoadmap(readFileSync(file, "utf8"), {
    doneWhen: cfg.doneWhen,
    today: opts.today ?? new Date().toISOString().slice(0, 10),
  });
  if (result.changed && !opts.check) writeFileSync(file, result.text);
  return { ...result, path: cfg.path };
}

/** The environment variable that holds the digest's incoming-webhook URL: a secret, never in the config. */
export const DIGEST_WEBHOOK_ENV = "KWORUM_DIGEST_WEBHOOK";

export interface DigestRun {
  enabled: boolean;
  /** The digest as markdown (the run summary); empty when the digest is off. */
  markdown: string;
  /** Who it lists. */
  people: string[];
  /** posted: sent to the webhook; dry-run: not sent; no-webhook: no URL set; nothing: nobody had anything waiting. */
  status: "posted" | "dry-run" | "no-webhook" | "nothing" | "off";
}

/**
 * The daily digest (`kw digest`, ADR-015): gather it, and post it to the chat's incoming webhook
 * (`KWORUM_DIGEST_WEBHOOK`). A digest with nobody in it is not posted. A webhook that refuses it
 * is an error saying what to check.
 */
export async function runDigest(
  rt: Runtime,
  opts: { dryRun?: boolean; webhook?: string; fetch?: typeof fetch } = {},
): Promise<DigestRun> {
  const r = await rt.service.digest();
  if (!r.enabled) return { enabled: false, markdown: "", people: [], status: "off" };
  const markdown = renderDigest(r.digest, r.policy);
  const base = { enabled: true, markdown, people: r.digest.people.map((p) => p.login) };
  if (!r.digest.people.length) return { ...base, status: "nothing" };
  if (opts.dryRun) return { ...base, status: "dry-run" };
  const url = opts.webhook ?? process.env[DIGEST_WEBHOOK_ENV];
  if (!url) return { ...base, status: "no-webhook" };
  const res = await (opts.fetch ?? fetch)(url, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(digestPayload(r.digest, r.policy)),
  });
  if (!res.ok) {
    const text = (await res.text().catch(() => "")).slice(0, 200);
    throw new Error(
      `The ${r.policy.chat} webhook refused the digest (HTTP ${res.status}${text ? `: ${text}` : ""}). Check that ${DIGEST_WEBHOOK_ENV} holds a current incoming-webhook URL for ${r.policy.chat}, and that policy.digest.chat names the chat it belongs to.`,
    );
  }
  return { ...base, status: "posted" };
}

/** The dashboard export (`kw export dashboard`): where the daily sweep keeps it, and its markdown. */
export async function exportDashboard(rt: Runtime): Promise<{ branch: string; path: string; days: number; markdown: string }> {
  const cfg = rt.config.exports?.dashboard;
  if (!cfg) throw new Error("No dashboard export is configured: add exports.dashboard to .kworum/config.yml (exports.dashboard: {} uses the defaults).");
  const db = await rt.service.dashboard({ days: cfg.days });
  return { ...cfg, markdown: `${renderDashboard(db)}\n` };
}

/** The environment variable that holds a token that can use GitHub Projects (the workflow's own cannot). */
export const PROJECT_TOKEN_ENV = "KWORUM_PROJECT_TOKEN";

/**
 * The project board sync (`kw project sync`, ADR-016): the board's state and priority fields
 * brought in line with the work items, and open items added. With a ref, only that item;
 * without, every item, reading the whole board once.
 */
export async function syncProjectBoard(
  rt: Runtime,
  opts: { ref?: string; dryRun?: boolean; graphql?: GraphQL } = {},
): Promise<BoardSyncResult> {
  const github = rt.config.tracker.backend === "github" ? rt.config.tracker.github : undefined;
  const project = github?.project;
  if (!github || !project) {
    throw new Error("No project board is configured: add tracker.github.project.number to .kworum/config.yml (the number in the project's URL).");
  }
  const { service } = rt;
  // SDLC items only: an issue with no state recorded is not one (not yet triaged, or never).
  const items = (opts.ref ? [await service.tracker.get(service.ref(opts.ref))] : await service.query({})).filter((i) => i.recordedStates?.length !== 0);
  const graphql = opts.graphql ?? (createOctokit(process.env[PROJECT_TOKEN_ENV] || undefined).graphql as GraphQL);
  const board = new GitHubProjectBoard({
    owner: project.owner ?? github.owner,
    number: project.number,
    repo: { owner: github.owner, repo: github.repo },
    fields: project.fields,
    options: project.options,
    graphql,
  });
  const entries = items.map((i) => ({ number: Number(i.ref.id), state: i.state, priority: i.priority, add: !service.gates.isTerminal(i.state) }));
  return board.sync(entries, { all: !opts.ref, dryRun: opts.dryRun });
}

/** Claude Code's shell tools: Bash, and PowerShell on Windows. hooks/hooks.json matches the same. */
const SHELL_TOOLS = ["Bash", "PowerShell"];

export interface PreToolUseOutput {
  hookSpecificOutput: { hookEventName: "PreToolUse"; permissionDecision: "deny"; permissionDecisionReason: string };
}

/**
 * The Claude Code PreToolUse hook (`kw hook pre-tool-use`): runs the gate guard on a shell
 * command (the Bash tool, or the PowerShell tool on Windows). Returns the hook's JSON output to
 * deny it, or null to let it through. Never throws: anything it cannot judge (no SDLC
 * configuration, an unreadable item) is let through.
 */
export async function preToolUseHook(
  input: unknown,
  deps: { runtime?: (cwd: string) => Runtime | Promise<Runtime>; branchOf?: (cwd: string) => string | null } = {},
): Promise<PreToolUseOutput | null> {
  try {
    const event = input as { tool_name?: string; tool_input?: { command?: unknown }; cwd?: string };
    const command = event.tool_input?.command;
    if (!SHELL_TOOLS.includes(event.tool_name ?? "") || typeof command !== "string" || !/\b(git|gh)\b/.test(command)) return null;
    const cwd = event.cwd || projectDir();
    const configPath = findRepoConfig(cwd);
    if (!configPath) return null;
    const settings = guardSettings(configPath);
    let rt: Runtime | undefined;
    const decision = await guardCommand(command, {
      branch: (deps.branchOf ?? currentBranch)(cwd),
      ...settings,
      itemState: async (id) => {
        try {
          rt ??= await (deps.runtime ? deps.runtime(cwd) : loadRuntime({ cwd }));
          const tracker = rt.service.tracker;
          const ref = tracker.parseRef(id) ?? tracker.parseRef(`#${id}`);
          if (!ref) return null;
          const item = await tracker.get(ref);
          return { display: item.ref.display, state: item.state };
        } catch {
          return null;
        }
      },
    });
    if (decision.allow) return null;
    return {
      hookSpecificOutput: {
        hookEventName: "PreToolUse",
        permissionDecision: "deny",
        permissionDecisionReason: `Kworum SDLC: ${decision.reason}`,
      },
    };
  } catch {
    return null;
  }
}

/**
 * What the guard needs from the configuration, without reading a product's home on every command:
 * a code repository's branches are its own settings (ADR-014), and its tracker is its home's.
 */
function guardSettings(configPath: string): { defaultBranch: string; branchPattern: string; trackerBackend: RepoConfig["tracker"]["backend"] } {
  const raw = readYamlFile(configPath);
  if (isObject(raw) && typeof raw.extends === "string") {
    const repo = isObject(raw.repo) ? raw.repo : {};
    const src = repositorySource(raw.extends, "extends");
    const homeTracker = src.kind === "path" ? readFolderHome(src.path, raw.extends, dirname(dirname(configPath))).config.tracker : { backend: src.backend };
    const backend = isObject(homeTracker) ? homeTracker.backend : undefined;
    return {
      defaultBranch: typeof repo.defaultBranch === "string" ? repo.defaultBranch : "main",
      branchPattern: typeof repo.branchPattern === "string" ? repo.branchPattern : "feature/issue-{id}-{slug}",
      trackerBackend: backend === "memory" || backend === "azure-devops" ? backend : "github",
    };
  }
  const config = loadRepoConfig(configPath);
  return {
    defaultBranch: config.repo?.defaultBranch ?? "main",
    branchPattern: config.repo?.branchPattern ?? "feature/issue-{id}-{slug}",
    trackerBackend: config.tracker.backend,
  };
}

function currentBranch(cwd: string): string | null {
  try {
    const branch = execFileSync("git", ["rev-parse", "--abbrev-ref", "HEAD"], { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();
    return branch && branch !== "HEAD" ? branch : null;
  } catch {
    return null;
  }
}
