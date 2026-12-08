/** Turn facts + answers into the exact list of files and operations. Pure: changes nothing. */
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { parse as parseYaml } from "yaml";
import { extendsProblems, parseRepoConfig, repositorySource, type RepositoryInfo } from "@kworum-sdlc/core";
import type { SetupAnswers } from "./answers.js";
import { WORKFLOW_PATH, type RepoFacts } from "./facts.js";
import {
  CLAUDE_SECTION_HEADING,
  ISSUE_FORM_PATHS,
  initiativeSlug,
  inputDestinations,
  renderClaudeMd,
  renderClaudeSection,
  renderCodeConfig,
  renderConfig,
  renderInitiativeReadme,
  renderIssueForm,
  renderPrBody,
  renderTeamReadme,
  renderWorkflow,
  renderTesting,
} from "./render.js";

export const ADOPT_BRANCH = "kworum/adopt";

/** Paths Kworum writes that are not meant to be committed. */
export const WORKING_FILES = [".kworum/memory.json"];

export interface PlannedFile {
  /** Repo-relative path. */
  path: string;
  action: "create" | "replace" | "append" | "copy";
  /** Full content (create/replace/copy) or the text appended (append). */
  content: string;
  source?: string;
  note: string;
}

export type Step =
  | { kind: "git-init"; branch: string }
  /** Clone the hosted repository (adopting its object format, e.g. SHA-256) into the target directory. */
  | { kind: "clone"; url: string | null; branch: string }
  | { kind: "branch"; name: string; from: string }
  | { kind: "write-files" }
  | { kind: "commit"; message: string }
  | { kind: "create-remote"; owner: string; repo: string; private: boolean; description?: string }
  | { kind: "set-origin"; url: string | null }
  | { kind: "push"; branch: string }
  | { kind: "open-pr"; branch: string; base: string; title: string; body: string }
  | { kind: "bootstrap-labels" }
  | { kind: "create-initiative"; title: string; summary: string; references: string[] };

export interface SetupPlan {
  mode: SetupAnswers["mode"];
  root: string;
  files: PlannedFile[];
  steps: Step[];
  warnings: string[];
  nextSteps: string[];
}

export class SetupError extends Error {
  constructor(readonly problems: string[]) {
    super(`Setup cannot continue:\n- ${problems.join("\n- ")}`);
    this.name = "SetupError";
  }
}

export interface PlanOptions {
  /** The hosted repository as it is now (null: does not exist; undefined: not checked). */
  remote?: RepositoryInfo | null;
  /** Re-run on a repository that already has .kworum/config.yml. */
  force?: boolean;
}

/**
 * What stops a setup before any question is asked: the repository's state, not the answers.
 * The CLI runs it first; buildPlan runs it again.
 */
export function preflight(facts: RepoFacts, mode: SetupAnswers["mode"], opts: Pick<PlanOptions, "force"> = {}): string[] {
  const problems: string[] = [];
  if (facts.has.sdlcConfig && !opts.force) problems.push("This repository already has .kworum/config.yml. Use --force to regenerate the SDLC files.");
  if (mode !== "adopt") return problems;
  const g = facts.git;
  if (!g.isRepo || !g.hasCommits) {
    problems.push(`${facts.dir} is not a git repository with history. Use \`kw init\` for a new repository.`);
    return problems;
  }
  if (!g.clean) problems.push("The working tree has uncommitted changes. Commit or stash them first: adopt works on a new branch.");
  if (!g.origin) problems.push("The repository has no `origin` remote; adopt needs the hosted repository to open a pull request.");
  // Adopt reads the files in the working tree and opens its pull request from the default
  // branch: both must be the latest default branch, or the pull request undoes newer work.
  const main = g.defaultBranch;
  if (main && g.currentBranch !== main) {
    problems.push(`You are on ${g.currentBranch ?? "a detached HEAD"}, not ${main}. Switch to it first (\`git switch ${main}\`): adopt reads the repository as it is on ${main} and branches from it.`);
  }
  if (main && g.behind) {
    problems.push(`${main} is ${g.behind} commit${g.behind === 1 ? "" : "s"} behind origin/${main}. Update it first (\`git switch ${main}\`, then \`git pull\`), so the pull request starts from the latest ${main}.`);
  }
  return problems;
}

export function buildPlan(facts: RepoFacts, a: SetupAnswers, opts: PlanOptions = {}): SetupPlan {
  const problems: string[] = [];
  const warnings: string[] = [];
  const root = facts.dir;

  // ---------------------------------------------------------------- checks
  if (a.backend === "azure-devops") {
    problems.push("Azure DevOps is not supported yet (it arrives after the GitHub feature set is complete). Choose GitHub.");
  }
  if (!a.target.owner || !a.target.repo) problems.push("The repository owner and name are required.");
  if (!a.project.name.trim()) problems.push("A project name is required.");
  // A code repository of a product (ADR-014) takes its roles from its home.
  const home = a.extends;
  if (home) {
    try {
      repositorySource(home, "--extends");
    } catch (e) {
      problems.push((e as Error).message);
    }
    if (a.initiative) problems.push("A code repository has no initiatives of its own: open them in the product's home.");
  } else {
    if (!a.roles.engineer?.length) problems.push("At least one engineer is required.");
    if (!a.roles["product-owner"]?.length) warnings.push("No product owner: nobody will be able to mark work ready until one is added to .kworum/config.yml.");
    if (!a.roles.tester?.length) warnings.push("No tester: merged work will wait in `testing` unassigned. Add testers, or customise the workflow in .kworum/gates.yml.");
  }
  problems.push(...preflight(facts, a.mode, opts));

  const origin = facts.git.origin;
  if (a.mode === "adopt") {
    if (!origin) {
      // preflight reports it
    } else if (origin.backend === "github" && (origin.owner.toLowerCase() !== a.target.owner.toLowerCase() || origin.repo.toLowerCase() !== a.target.repo.toLowerCase())) {
      problems.push(`origin points at ${origin.owner}/${origin.repo}, not ${a.target.owner}/${a.target.repo}.`);
    } else if (origin.backend === "unknown") {
      problems.push(`origin (${origin.url}) is not a GitHub or Azure DevOps repository.`);
    }
  } else {
    if (facts.git.hasCommits) problems.push(`${root} already has git history. Use \`kw adopt\` for an existing repository.`);
    if (!facts.empty) warnings.push(`${root} already contains files; they will be part of the first commit.`);
    if (a.createRemote && opts.remote) problems.push(`${a.target.owner}/${a.target.repo} already exists. Choose another name, or answer "no" to creating it (an empty existing repository is used as is).`);
    if (!a.createRemote && opts.remote && !opts.remote.empty) problems.push(`${a.target.owner}/${a.target.repo} already has commits. Clone it and run \`kw adopt\` instead.`);
  }
  for (const i of inputDestinations(a)) {
    if (!existsSync(i.source)) problems.push(`Input document not found: ${i.source}`);
  }
  if (problems.length) throw new SetupError(problems);

  // ---------------------------------------------------------------- files
  const files: PlannedFile[] = [];
  const rerun = facts.has.sdlcConfig;
  const read = (path: string) => readFileSync(join(root, path), "utf8");
  const existing = rerun ? read(".kworum/config.yml") : undefined;
  const config = home ? renderCodeConfig({ ...a, extends: home }, existing) : renderConfig(a, existing);
  // Never write a config the runtime would reject.
  if (home) {
    const wrong = extendsProblems(parseYaml(config) as Record<string, unknown>, home);
    if (wrong.length) throw new SetupError(wrong);
  } else parseRepoConfig(parseYaml(config));

  files.push({
    path: ".kworum/config.yml",
    action: facts.has.sdlcConfig ? "replace" : "create",
    content: config,
    note: home ? `the home it extends (${home}), this repository, stack, document context` : "backend, roles, policy, environments, stack, document context",
  });
  const gitignore = join(root, ".gitignore");
  const ignored = existsSync(gitignore) ? readFileSync(gitignore, "utf8").split(/\r?\n/).map((l) => l.trim()) : null;
  const missing = WORKING_FILES.filter((l) => !ignored?.includes(l));
  if (missing.length) {
    files.push({
      path: ".gitignore",
      action: ignored === null ? "create" : "append",
      content: ["# Kworum SDLC local state (the memory backend)", ...missing, ""].join("\n"),
      note: "keep SDLC working files out of git",
    });
  }
  if (!facts.has.testingMd) files.push({ path: ".claude/testing.md", action: "create", content: renderTesting(a), note: "test frameworks and commands for the agents" });
  else warnings.push("Kept the existing .claude/testing.md.");

  if (!facts.has.claudeMd) {
    files.push({ path: "CLAUDE.md", action: "create", content: renderClaudeMd(a), note: "agent instructions with the SDLC section" });
  } else {
    const existing = readFileSync(join(root, "CLAUDE.md"), "utf8");
    if (new RegExp(`^${CLAUDE_SECTION_HEADING}\\s*$`, "m").test(existing)) warnings.push("CLAUDE.md already has an SDLC section; left unchanged.");
    else files.push({ path: "CLAUDE.md", action: "append", content: renderClaudeSection(a), note: "SDLC section appended; existing content kept" });
  }
  // How the team works is the home's to say, as are the intake forms: issues are filed there.
  if (!home) files.push({ path: "docs/sdlc/README.md", action: facts.has.teamReadme ? "replace" : "create", content: renderTeamReadme(a), note: "how the team works: roles, workflow, documents" });
  if (a.backend === "github") {
    const note = home
      ? "CI: pull request validation; merged pull requests move items to testing; deployments and release tags release them"
      : "CI: merged pull requests move items to testing; gate check; pull request validation; roadmap progress";
    const workflow = renderWorkflow({ codeRepository: !!home });
    if (!facts.has.workflow) files.push({ path: WORKFLOW_PATH, action: "create", content: workflow, note });
    // Generated in full: a re-run brings it up to date with the current version's jobs.
    else if (opts.force) files.push({ path: WORKFLOW_PATH, action: "replace", content: workflow, note: `${note} (current version; any edits to it show in the pull request's diff)` });
    else warnings.push(`Kept the existing ${WORKFLOW_PATH}.`);
    for (const type of home ? [] : (["feature", "bug"] as const)) {
      const path = ISSUE_FORM_PATHS[type];
      const formNote = `the ${type} form people outside the team file issues with; triage turns its answers into a work item`;
      if (!existsSync(join(root, path))) files.push({ path, action: "create", content: renderIssueForm(type), note: formNote });
      else if (opts.force) files.push({ path, action: "replace", content: renderIssueForm(type), note: `${formNote} (current version)` });
    }
  }
  for (const i of inputDestinations(a)) {
    files.push({ path: i.dest, action: "copy", content: readFileSync(i.source, "utf8"), source: i.source, note: `${i.kind} input` });
  }
  const slug = a.initiative ? initiativeSlug(a.initiative.title) : undefined;
  if (a.initiative) {
    files.push({ path: `docs/sdlc/${slug}/README.md`, action: "create", content: renderInitiativeReadme(a), note: `folder for the "${a.initiative.title}" initiative's stage documents` });
  }
  // A file a re-run would rewrite as it already is is left out.
  for (const f of [...files]) {
    if (f.action === "replace" && sameText(read(f.path), f.content)) files.splice(files.indexOf(f), 1);
  }
  if (a.mode === "adopt" && !files.length) {
    throw new SetupError(["Nothing to change: the SDLC files are already up to date with these answers."]);
  }

  // ---------------------------------------------------------------- steps
  const steps: Step[] = [];
  const nextSteps: string[] = [];
  const initiativeStep: Step[] = a.initiative
    ? [{
        kind: "create-initiative",
        title: a.initiative.title,
        summary: a.initiative.summary || `Initiative: ${a.initiative.title}. Stage documents: docs/sdlc/${slug}/.`,
        references: [`docs/sdlc/${slug}/`, ...Object.values(a.context).flat(), ...inputDestinations(a).map((i) => i.dest)],
      }]
    : [];

  if (a.mode === "init") {
    const hosted = a.createRemote || !!opts.remote;
    if (a.createRemote) steps.push({ kind: "create-remote", owner: a.target.owner, repo: a.target.repo, private: a.private, description: a.project.description });
    if (hosted && !facts.git.isRepo) {
      // Clone rather than init + add remote: the clone takes the hosted repository's object
      // format (GitHub repositories may be SHA-256) and sets origin.
      steps.push({ kind: "clone", url: opts.remote?.cloneUrl ?? null, branch: a.defaultBranch });
    } else {
      if (!facts.git.isRepo) steps.push({ kind: "git-init", branch: a.defaultBranch });
      if (hosted && !origin) steps.push({ kind: "set-origin", url: opts.remote?.cloneUrl ?? null });
    }
    steps.push({ kind: "write-files" }, { kind: "commit", message: "Set up the SDLC" });
    if (hosted || origin) {
      steps.push({ kind: "push", branch: a.defaultBranch });
      if (a.bootstrapLabels) steps.push({ kind: "bootstrap-labels" });
      steps.push(...initiativeStep);
    } else {
      warnings.push("No hosted repository: labels and the first initiative are skipped. Add an origin, push, then run `kw bootstrap`.");
    }
    nextSteps.push(`Open ${root} in Claude Code with the kw plugin enabled.`);
  } else {
    const branch = freeBranch(ADOPT_BRANCH, facts.git.branches);
    const title = rerun ? "Update the SDLC files" : "Adopt the SDLC for all future work";
    steps.push(
      { kind: "branch", name: branch, from: a.defaultBranch },
      { kind: "write-files" },
      { kind: "commit", message: title },
      { kind: "push", branch },
      { kind: "open-pr", branch, base: a.defaultBranch, title, body: renderPrBody(facts, a, files) },
    );
    if (a.bootstrapLabels && !home) steps.push({ kind: "bootstrap-labels" });
    steps.push(...initiativeStep);
    if (home) {
      const entry = a.backend === "github" ? `github:${a.target.owner}/${a.target.repo}` : "this repository";
      nextSteps.push(
        `In the home (${home}), add ${entry} under \`repositories\` in .kworum/config.yml, in a pull request there: the home and the product's other repositories then see this one's pull requests.`,
        "Store a token in this repository's KWORUM_TOKEN secret (and the home's) that can read and write the home's issues and read the product's repositories: the workflow's own token reaches only its own repository.",
        "Review and merge the pull request, then run `kw doctor` here: it checks that the home can be read and lists this repository.",
      );
    } else {
      nextSteps.push("Review and merge the pull request with the team (check roles in .kworum/config.yml and commands in .claude/testing.md).");
    }
    const noPrCi = facts.ci.system === "github-actions" && facts.ci.workflows.every((w) => !w.onPullRequest);
    if (noPrCi) nextSteps.push("Add a `pull_request` trigger to CI so validation reports can link to CI runs before merge.");
    if (a.backend === "github" && !rerun && !home) {
      nextSteps.push("Open issues from before the SDLC: `kw triage --all --dry-run` lists them; `kw triage --all` brings them into intake, or leave them out.");
    }
  }
  if (home) {
    // Planning happens in the home.
  } else if (a.initiative) {
    nextSteps.push(`Product owner: run \`/kw:plan-initiative\` in Claude Code for "${a.initiative.title}" (documents go in docs/sdlc/${slug}/).`);
  } else {
    nextSteps.push("Product owner: run `/kw:plan-initiative` for the first body of work, or `/kw:create-work-item` for single items.");
  }

  return { mode: a.mode, root, files, steps, warnings, nextSteps };
}

/** The first of name, name-2, name-3, … that is not a branch yet, locally or on origin. */
export function freeBranch(name: string, taken: readonly string[]): string {
  const used = new Set(taken);
  if (!used.has(name)) return name;
  for (let i = 2; ; i++) if (!used.has(`${name}-${i}`)) return `${name}-${i}`;
}

const sameText = (a: string, b: string) => a.replace(/\r\n/g, "\n").trimEnd() === b.replace(/\r\n/g, "\n").trimEnd();

/** Human-readable plan, for confirmation and --dry-run. */
export function describePlan(plan: SetupPlan): string {
  const lines = [`Plan (${plan.mode}) for ${plan.root}`, "", "Files:"];
  for (const f of plan.files) lines.push(`  ${f.action.padEnd(8)} ${f.path}  (${f.note})`);
  lines.push("", "Steps:");
  plan.steps.forEach((s, i) => lines.push(`  ${i + 1}. ${describeStep(s)}`));
  if (plan.warnings.length) lines.push("", "Notes:", ...plan.warnings.map((w) => `  ! ${w}`));
  return lines.join("\n");
}

export function describeStep(s: Step): string {
  switch (s.kind) {
    case "git-init": return `git init (branch ${s.branch})`;
    case "clone": return `clone ${s.url ?? "the new repository"} (branch ${s.branch})`;
    case "branch": return `create branch ${s.name} from ${s.from}`;
    case "write-files": return "write the files above";
    case "commit": return `commit "${s.message}"`;
    case "create-remote": return `create ${s.private ? "private" : "public"} repository ${s.owner}/${s.repo}`;
    case "set-origin": return `set origin to ${s.url ?? "the new repository"}`;
    case "push": return `push ${s.branch} to origin`;
    case "open-pr": return `open pull request "${s.title}" (${s.branch} → ${s.base})`;
    case "bootstrap-labels": return "create the SDLC labels in the tracker";
    case "create-initiative": return `create initiative issue "${s.title}"`;
  }
}
