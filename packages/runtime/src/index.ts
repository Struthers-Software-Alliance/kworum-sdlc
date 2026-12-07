/** Builds an SdlcService for a target repo from its .kworum/config.yml. Shared by the MCP server and CLI. */
import { execFileSync } from "node:child_process";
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
}

export interface Runtime {
  service: SdlcService;
  config: RepoConfig;
  /** Root of the target repo (the directory holding .kworum/). */
  root: string;
  /** The organization's standards for a domain (core/standards.ts), from wherever the config says. */
  standards(domain: StandardsDomain): Promise<Standards>;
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
      throw new Error(`No .kworum/config.yml found from ${start} upward: this repository is not on the SDLC yet. Run "kw adopt" here (or "kw init" for a new repository).`);
    }
    config = loadRepoConfig(path);
    root = dirname(dirname(path));
  }

  const tracker = opts.tracker ?? makeTracker(config, root);
  const repo = opts.repo ?? makeRepo(config, root, tracker);
  const gates = new GateEngine(withLanes(loadGatesConfig(customisation(root, "gates.yml")), config.policy), config.policy.selfApproval);
  const roles = new RoleDirectory(config.roles, tracker);
  const service = new SdlcService({
    tracker,
    repo,
    gates,
    roles,
    documents: documentSchemas(root),
    repoConfig: config,
    ...(opts.actingAs ? { actingAs: { login: opts.actingAs.replace(/^@/, "") } } : {}),
    ...(opts.now ? { now: opts.now } : {}),
  });
  return { service, config, root, standards: (domain) => readStandards(domain, config, root) };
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

function memoryProvider(config: RepoConfig, root: string): MemoryProvider {
  const file = config.tracker.memory?.stateFile ?? join(".kworum", "memory.json");
  const path = isAbsolute(file) ? file : join(root, file);
  let p = memoryProviders.get(path);
  if (!p) {
    p = new MemoryProvider({ stateFile: path, filesRoot: root, currentUser: { login: process.env.KWORUM_USER || config.tracker.memory?.user || "local-user" } });
    memoryProviders.set(path, p);
  }
  return p;
}

function makeTracker(config: RepoConfig, root: string): TrackerProvider {
  switch (config.tracker.backend) {
    case "github":
      return new GitHubProvider({ owner: config.tracker.github!.owner, repo: config.tracker.github!.repo, defaultBranch: config.repo?.defaultBranch });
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
  deps: { runtime?: (cwd: string) => Runtime; branchOf?: (cwd: string) => string | null } = {},
): Promise<PreToolUseOutput | null> {
  try {
    const event = input as { tool_name?: string; tool_input?: { command?: unknown }; cwd?: string };
    const command = event.tool_input?.command;
    if (!SHELL_TOOLS.includes(event.tool_name ?? "") || typeof command !== "string" || !/\b(git|gh)\b/.test(command)) return null;
    const cwd = event.cwd || projectDir();
    const configPath = findRepoConfig(cwd);
    if (!configPath) return null;
    const config = loadRepoConfig(configPath);
    let rt: Runtime | undefined;
    const decision = await guardCommand(command, {
      branch: (deps.branchOf ?? currentBranch)(cwd),
      defaultBranch: config.repo?.defaultBranch ?? "main",
      branchPattern: config.repo?.branchPattern ?? "feature/issue-{id}-{slug}",
      trackerBackend: config.tracker.backend,
      itemState: async (id) => {
        try {
          rt ??= deps.runtime ? deps.runtime(cwd) : createRuntime({ cwd });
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

function currentBranch(cwd: string): string | null {
  try {
    const branch = execFileSync("git", ["rev-parse", "--abbrev-ref", "HEAD"], { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();
    return branch && branch !== "HEAD" ? branch : null;
  } catch {
    return null;
  }
}
