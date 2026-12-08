/**
 * kw doctor: checks a repository's SDLC setup and says how to fix each problem. Offline checks
 * first (the config, the workflow customisations, the roles the workflow needs, the GitHub
 * workflow file); then, with a valid config, the tracker sign-in and the standards sources.
 */
import { existsSync, readFileSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import {
  CONFIG_VERSION,
  KWORUM_VERSION,
  STANDARDS_DOMAINS,
  findRepoConfig,
  loadDocumentSchemas,
  loadGatesConfig,
  parseRepoConfig,
  readYamlFile,
  RepositorySet,
  extendsProblems,
  repositorySource,
  unknownConfigKeys,
  type GatesConfig,
  type RepoConfig,
  type Role,
} from "@kworum-sdlc/core";
import { PRODUCT_TOKEN_ENV, createRuntime, loadRuntime, type Runtime, type RuntimeOptions } from "@kworum-sdlc/runtime";
import { WORKFLOW_PATH } from "./facts.js";
import { KWORUM_ACTION_REPO, renderWorkflow } from "./render.js";

export type CheckStatus = "ok" | "warn" | "fail";

export interface Check {
  status: CheckStatus;
  /** What was checked, e.g. "config". */
  name: string;
  detail: string;
  /** What to do about a warning or failure. */
  fix?: string;
}

export interface DoctorOptions {
  /** Where to start looking for .kworum/config.yml. */
  cwd: string;
  /** Skip the checks that call the tracker or a standards repository. */
  offline?: boolean;
  /** Provider overrides (tests). */
  runtime?: Omit<RuntimeOptions, "cwd" | "config">;
}

export async function doctor(opts: DoctorOptions): Promise<Check[]> {
  const checks: Check[] = [];
  const add = (status: CheckStatus, name: string, detail: string, fix?: string) => checks.push({ status, name, detail, ...(fix ? { fix } : {}) });

  const path = findRepoConfig(opts.cwd);
  if (!path) {
    add("fail", "config", `No .kworum/config.yml from ${opts.cwd} upward.`, 'Run "kw adopt" in the repository (or "kw init" for a new one).');
    return checks;
  }
  const root = dirname(dirname(path));

  let raw: unknown;
  let config: RepoConfig | undefined;
  /** The product's home, when this is one of its code repositories (ADR-014). */
  let home: string | undefined;
  try {
    raw = readYamlFile(path);
    const v = (raw as { version?: unknown } | null)?.version;
    const version = `version ${CONFIG_VERSION}${v === undefined ? ", assumed: the file has no version" : ""}`;
    const ext = (raw as { extends?: unknown } | null)?.extends;
    if (typeof ext === "string") {
      home = ext;
      repositorySource(ext, "extends");
      const problems = extendsProblems(raw as Record<string, unknown>, ext);
      if (problems.length) throw new Error(problems.join("\n"));
      add("ok", "config", `${path} (${version}): this repository's own settings; the rest is its home's, ${ext}.`);
    } else {
      config = parseRepoConfig(raw);
      add("ok", "config", `${path} (${version}).`);
    }
  } catch (e) {
    add("fail", "config", (e as Error).message, "Fix .kworum/config.yml: see docs/configuration.md for every setting.");
  }
  if (raw && typeof raw === "object") {
    const unknown = unknownConfigKeys(raw);
    if (unknown.length) {
      add("warn", "config", `Settings this kw does not know, and ignores: ${unknown.join(", ")}.`, "Check their spelling against docs/configuration.md, or update kw if they are newer.");
    }
  }
  if (home !== undefined) return checks.some((c) => c.status === "fail") ? checks : [...checks, ...(await codeRepositoryChecks(root, home, raw, opts))];

  let gates: GatesConfig | undefined;
  const custom = (file: string) => {
    const p = join(root, ".kworum", file);
    return existsSync(p) ? p : undefined;
  };
  const gatesPath = custom("gates.yml");
  try {
    gates = loadGatesConfig(gatesPath);
    add("ok", "workflow", gatesPath ? `Custom states and transitions: ${gatesPath}.` : "The Kworum default states and transitions.");
  } catch (e) {
    add("fail", "workflow", `${gatesPath} is not valid: ${firstLines(e)}`, "Fix it, or delete it to use the Kworum defaults.");
  }
  const documentsPath = custom("documents.yml");
  if (documentsPath) {
    try {
      loadDocumentSchemas(documentsPath);
      add("ok", "documents", `Custom document types: ${documentsPath}.`);
    } catch (e) {
      add("fail", "documents", `${documentsPath} is not valid: ${firstLines(e)}`, "Fix it, or delete it to use the Kworum defaults.");
    }
  }

  let usable = !!config && !!gates;
  if (config && gates) {
    const names = new Set(gates.transitions.map((t) => t.name));
    const unknown = Object.keys(config.policy.selfApproval).filter((n) => !names.has(n));
    if (unknown.length) {
      add("fail", "policy", `policy.selfApproval names transitions the workflow does not have: ${unknown.join(", ")}.`, `Use transition names from the workflow (${[...names].filter((n) => gates!.transitions.find((t) => t.name === n)?.selfApproval).join(", ")} check separation of duties).`);
      usable = false; // the service cannot be built with it
    }
    checks.push(...roleChecks(config, gates));
  }
  if (config?.repo?.backend === "github" || (!config?.repo && config?.tracker.backend === "github")) checks.push(workflowFileCheck(root));

  if (!config || !usable || opts.offline) return checks;

  let rt: Runtime;
  try {
    rt = createRuntime({ ...opts.runtime, cwd: root, config });
  } catch (e) {
    add("fail", "tracker", (e as Error).message);
    return checks;
  }
  checks.push(await signInCheck(rt));
  checks.push(...(await productChecks(rt, root)));
  for (const domain of STANDARDS_DOMAINS) {
    if (!config.standards?.[domain]) continue;
    try {
      const s = await rt.standards(domain);
      if (s.missing.length) add("warn", "standards", `${domain}: ${s.source} has no ${s.missing.join(", ")}.`, "The planning skills work without them; add them to the standards source if the organization has them.");
      else add("ok", "standards", `${domain}: ${s.source}.`);
    } catch (e) {
      add("fail", "standards", (e as Error).message);
    }
  }
  return checks;
}

/** The tracker answers, and who the user is there. */
async function signInCheck(rt: Runtime): Promise<Check> {
  const { config } = rt;
  const where = rt.product?.home ? `${rt.product.home}'s .kworum/config.yml (the product's home)` : ".kworum/config.yml";
  try {
    const me = await rt.service.whoami();
    if (me.roles.length) return { status: "ok", name: "tracker", detail: `Signed in to ${config.tracker.backend} as ${me.person.login} (${me.roles.join(", ")}).` };
    return {
      status: "warn",
      name: "tracker",
      detail: `Signed in to ${config.tracker.backend} as ${me.person.login}, who holds no SDLC role here.`,
      fix: `Add the login (or a group it belongs to) under roles in ${where}, if it should act.`,
    };
  } catch (e) {
    const fix = trackerFix(config);
    return { status: "fail", name: "tracker", detail: `Cannot use the ${config.tracker.backend} tracker: ${(e as Error).message}`, ...(fix ? { fix } : {}) };
  }
}

/**
 * A product in several repositories (ADR-014): the home lists this one, and each of the others
 * can be read and is on the SDLC.
 */
async function productChecks(rt: Runtime, root: string): Promise<Check[]> {
  const p = rt.product;
  const set = rt.service.repo;
  if (!p || !(set instanceof RepositorySet)) return [];
  const out: Check[] = [];
  if (p.home && !p.listed) {
    const entry =
      rt.config.repo?.backend === "github" ? `github:${p.here}` : relative(resolve(root, p.home), root).replace(/\\/g, "/") || ".";
    out.push({
      status: "warn",
      name: "repositories",
      detail: `${p.home} does not list this repository (${p.here}) under repositories, so the home and the product's other repositories do not see its pull requests. An item with a change here could be released before that change ships.`,
      fix: `Add ${entry} to repositories in ${p.home}'s .kworum/config.yml.`,
    });
  }
  for (const other of set.others) {
    try {
      if ((await other.provider.readFile(".kworum/config.yml")) === null) {
        out.push({
          status: "warn",
          name: "repositories",
          detail: `${other.name} has no .kworum/config.yml on its default branch (or the token cannot see the repository): it is not on the SDLC yet.`,
          fix: `Run "kw adopt --extends <the home>" in it, and check that the token reaches it (in a workflow, the ${PRODUCT_TOKEN_ENV} secret).`,
        });
      }
    } catch (e) {
      out.push({ status: "fail", name: "repositories", detail: `Cannot read ${other.name}: ${(e as Error).message}`, fix: `In a workflow, store a token that can read it in the ${PRODUCT_TOKEN_ENV} secret; from a terminal, check "gh auth status".` });
    }
  }
  if (!out.length) out.push({ status: "ok", name: "repositories", detail: `The product's repositories: ${[p.here, ...p.others].join(", ")}.` });
  return out;
}

/** A code repository of a product (ADR-014): only its own settings here, the rest read from its home. */
async function codeRepositoryChecks(root: string, home: string, raw: unknown, opts: DoctorOptions): Promise<Check[]> {
  const out: Check[] = [];
  for (const file of ["gates.yml", "documents.yml"]) {
    if (existsSync(join(root, ".kworum", file))) {
      out.push({
        status: "fail",
        name: "workflow",
        detail: `.kworum/${file} is the product's, in its home (${home}).`,
        fix: `Delete it here, and make the change in ${home}'s .kworum/${file}: every repository applies the same rules.`,
      });
    }
  }
  if ((raw as { repo?: { backend?: unknown } } | null)?.repo?.backend === "github") out.push(workflowFileCheck(root, "code"));
  if (opts.offline || out.some((c) => c.status === "fail")) return out;
  let rt: Runtime;
  try {
    rt = await loadRuntime({ ...opts.runtime, cwd: root });
    out.push({ status: "ok", name: "home", detail: `Reads the product's configuration, workflow and document types from ${home}.` });
  } catch (e) {
    out.push({ status: "fail", name: "home", detail: firstLines(e) });
    return out;
  }
  out.push(await signInCheck(rt));
  out.push(...(await productChecks(rt, root)));
  return out;
}

/** Each role the workflow needs that nobody holds: the transitions only it can make are stuck. */
function roleChecks(config: RepoConfig, gates: GatesConfig): Check[] {
  const holds = (r: Role) => {
    const ref = config.roles[r];
    return !!ref && (!Array.isArray(ref) || ref.length > 0);
  };
  const uses: { what: string; roles: Role[] }[] = [
    ...gates.transitions.filter((t) => !t.system).map((t) => ({ what: t.name, roles: t.roles })),
    ...Object.entries(gates.creation).map(([type, rule]) => ({ what: `create ${type}`, roles: rule.roles })),
  ];
  const needed = [...new Set(uses.flatMap((u) => u.roles))];
  const out: Check[] = [];
  for (const role of needed.filter((r) => !holds(r))) {
    // What only this role could do, and no held role can: stuck until someone holds it.
    const stuck = uses.filter((u) => u.roles.includes(role) && !u.roles.some(holds)).map((u) => u.what);
    if (stuck.length) {
      out.push({
        status: "warn",
        name: "roles",
        detail: `Nobody holds ${role}, so nobody can: ${stuck.join(", ")}.`,
        fix: `Add roles.${role} to .kworum/config.yml: a login, a list of logins, or a group ("@org/team").`,
      });
    }
  }
  if (!out.length) out.push({ status: "ok", name: "roles", detail: `Every transition has someone who can make it (${needed.filter(holds).join(", ")}).` });
  return out;
}

function workflowFileCheck(root: string, kind: "home" | "code" = "home"): Check {
  const path = join(root, WORKFLOW_PATH);
  if (!existsSync(path)) {
    return { status: "warn", name: "automation", detail: `No ${WORKFLOW_PATH}: merges and deployments will not move work items on.`, fix: 'Run "kw adopt --force" to add it in a pull request.' };
  }
  const normalize = (s: string) => s.replace(/\r\n/g, "\n").trimEnd();
  const text = normalize(readFileSync(path, "utf8"));
  const pin = actionPinCheck(text);
  if (pin) return pin;
  if (text !== normalize(renderWorkflow({ codeRepository: kind === "code" }))) {
    return {
      status: "warn",
      name: "automation",
      detail: `${WORKFLOW_PATH} differs from the one this kw writes (an older kw, or edited by hand).`,
      fix: 'Run "kw adopt --force" to propose the current one in a pull request; it keeps .kworum/config.yml settings added by hand.',
    };
  }
  return { status: "ok", name: "automation", detail: `${WORKFLOW_PATH} is current.` };
}

/**
 * Which release of the Kworum action the workflow runs. A branch such as main changes the
 * repository's checks with every change to Kworum, unreviewed; a release other than this kw's
 * means the two disagree about the rules.
 */
function actionPinCheck(workflow: string): Check | undefined {
  const uses = [...workflow.matchAll(/uses:\s*["']?([\w.-]+\/[\w.-]+)@([^\s"'#]+)/g)];
  const refs = [...new Set(uses.filter((m) => m[1]!.toLowerCase() === KWORUM_ACTION_REPO.toLowerCase()).map((m) => m[2]!))];
  const current = `v${KWORUM_VERSION}`;
  const others = refs.filter((r) => r !== current);
  if (!others.length) return undefined;
  const warn = (detail: string, fix: string): Check => ({ status: "warn", name: "automation", detail, fix });
  const adopt = `Run "kw adopt --force" to propose the workflow pinned to ${current} in a pull request.`;

  const unreleased = others.filter((r) => !/^v\d+\.\d+\.\d+$/.test(r));
  if (unreleased.length) {
    return warn(`${WORKFLOW_PATH} runs the Kworum action from ${unreleased.join(", ")}, not a release: every change to Kworum changes this repository's checks, unreviewed.`, adopt);
  }
  const newer = others.filter((r) => compareVersions(r.slice(1), KWORUM_VERSION) > 0);
  if (newer.length) {
    return warn(`${WORKFLOW_PATH} runs Kworum ${newer.join(", ")}, newer than this kw (${current}).`, "Update kw to that release (docs/getting-started.md), so both check the same rules.");
  }
  return warn(`${WORKFLOW_PATH} runs Kworum ${others.join(", ")}, older than this kw (${current}).`, adopt);
}

function compareVersions(a: string, b: string): number {
  const [pa, pb] = [a, b].map((v) => v.split(".").map(Number)) as [number[], number[]];
  for (let i = 0; i < 3; i++) if (pa[i] !== pb[i]) return pa[i]! - pb[i]!;
  return 0;
}

function trackerFix(config: RepoConfig): string | undefined {
  if (config.tracker.backend !== "github") return undefined;
  return 'Sign in with "gh auth login", or set GITHUB_TOKEN to a token that can read and write issues in the repository.';
}

function firstLines(e: unknown): string {
  return (e as Error).message.split("\n").slice(0, 6).join("\n");
}

const MARK: Record<CheckStatus, string> = { ok: "✓", warn: "!", fail: "✗" };

export function formatChecks(checks: Check[]): string {
  const lines = checks.map((c) => `${MARK[c.status]} ${c.name}: ${c.detail}${c.fix ? `\n    ${c.fix}` : ""}`);
  const fails = checks.filter((c) => c.status === "fail").length;
  const warns = checks.filter((c) => c.status === "warn").length;
  lines.push("", fails || warns ? `${fails} problem${fails === 1 ? "" : "s"}, ${warns} warning${warns === 1 ? "" : "s"}.` : "All good.");
  return lines.join("\n");
}
