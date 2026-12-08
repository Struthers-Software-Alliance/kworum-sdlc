/** `kw init` and `kw adopt`: interactive front end over @kworum-sdlc/setup. */
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { checkbox, confirm, input, select } from "@inquirer/prompts";
import { parse as parseYaml } from "yaml";
import { ROLES, type HostingProvider, type Person, type Role } from "@kworum-sdlc/core";
import { createHosting, loadRuntime } from "@kworum-sdlc/runtime";
import {
  POLICY_PRESETS,
  STACK_PRESETS,
  Git,
  SetupError,
  applyPlan,
  buildPlan,
  describePlan,
  gatherFacts,
  preflight,
  suggestAnswers,
  suggestedPeople,
  type RepoFacts,
  type SetupAnswers,
  type SetupMode,
  type StackPreset,
} from "@kworum-sdlc/setup";

export interface SetupFlags {
  dryRun: boolean;
  yes: boolean;
  force: boolean;
  answers?: string;
  /** A code repository of a product built in several (ADR-014): its home. */
  extends?: string;
}

const say = (s = "") => console.log(s);
const list = (s: string) => s.split(",").map((x) => x.trim()).filter(Boolean);

export async function runSetup(mode: SetupMode, dirArg: string | undefined, flags: SetupFlags): Promise<number> {
  const dir = resolve(dirArg ?? ".");
  // Adopt starts from origin's latest default branch: learn what origin has now (refs only).
  if (mode === "adopt") new Git(dir).tryRun(["fetch", "--quiet", "origin"]);
  const facts = gatherFacts(dir);
  say(mode === "init" ? `Setting up a new repository in ${facts.dir}` : `Adopting the SDLC in ${facts.dir}`);
  summariseFacts(facts, mode);
  const blocking = preflight(facts, mode, { force: flags.force });
  if (blocking.length) {
    console.error(`\n${new SetupError(blocking).message}`);
    return 1;
  }

  const origin = facts.git.origin;
  if (origin?.backend === "azure-devops") {
    say(`\norigin is Azure DevOps (${origin.organization}/${origin.project}/${origin.repo}). Azure DevOps support arrives after the GitHub feature set is complete.`);
    return 2;
  }

  // Hosting: who the user is, where they can create repositories, who contributed.
  let hosting: HostingProvider | undefined;
  let me: Person | undefined;
  let contributors: Person[] = [];
  try {
    hosting = createHosting("github");
    me = await hosting.currentUser();
    say(`Signed in to GitHub as ${me.login}.`);
    if (mode === "adopt" && origin?.backend === "github") {
      contributors = (await hosting.contributors(origin.owner, origin.repo)).map((c) => c.person);
    }
  } catch (e) {
    say(`! GitHub is not reachable (${(e as Error).message}). Continuing with what git knows.`);
  }

  let answers = suggestAnswers(facts, mode, { me, contributors });
  if (flags.answers) answers = mergeAnswers(answers, parseYaml(readFileSync(flags.answers, "utf8")) as Partial<SetupAnswers>);
  if (flags.extends) answers = { ...answers, extends: flags.extends, bootstrapLabels: false };
  if (!flags.yes) answers = await ask(facts, answers, { hosting, me, contributors });

  const remote = hosting && answers.backend === "github" ? await hosting.repository(answers.target.owner, answers.target.repo) : undefined;
  if (mode === "init" && remote && answers.createRemote) {
    if (remote.empty && (flags.yes || (await confirm({ message: `${remote.owner}/${remote.name} already exists and is empty. Use it?`, default: true })))) {
      answers.createRemote = false;
    }
  }

  let plan;
  try {
    plan = buildPlan(facts, answers, { remote, force: flags.force });
  } catch (e) {
    if (e instanceof SetupError) {
      console.error(`\n${e.message}`);
      return 1;
    }
    throw e;
  }

  say(`\n${describePlan(plan)}`);
  if (flags.dryRun) {
    say("\nDry run: nothing was changed.");
    printNext(plan.nextSteps);
    return 0;
  }
  if (!flags.yes && !(await confirm({ message: "Go ahead?", default: true }))) {
    say("Nothing was changed.");
    return 1;
  }

  const result = await applyPlan(plan, {
    hosting,
    runtime: (root) => loadRuntime({ cwd: root }),
    log: (line) => say(line),
  });
  say("\nDone.");
  if (result.repoUrl) say(`  Repository:   ${result.repoUrl}`);
  if (result.pullRequestUrl) say(`  Pull request: ${result.pullRequestUrl}`);
  if (result.labels) say(`  Labels:       ${result.labels.length ? `${result.labels.length} created or updated` : "already in place"}`);
  if (result.initiative) say(`  Initiative:   ${result.initiative}`);
  for (const w of result.warnings) say(`  ! ${w}`);
  printNext(plan.nextSteps);
  return 0;
}

function summariseFacts(f: RepoFacts, mode: SetupMode): void {
  const lines: string[] = [];
  if (f.git.origin) {
    const o = f.git.origin;
    lines.push(`origin: ${o.backend === "github" ? `GitHub ${o.owner}/${o.repo}` : o.backend === "azure-devops" ? `Azure DevOps ${o.organization}/${o.project}/${o.repo}` : o.url}`);
  }
  if (f.git.hasCommits) lines.push(`history: ${f.git.commitCount} commits by ${f.git.authors.length} authors, default branch ${f.git.defaultBranch}`);
  const stack = [...f.stack.languages, ...f.stack.frameworks, ...f.stack.databases];
  if (stack.length) lines.push(`stack: ${stack.join(", ")}${f.stack.packageManager ? ` (${f.stack.packageManager})` : ""}`);
  if (f.stack.testCommands.length) lines.push(`tests: ${f.stack.testCommands.map((c) => (c.cwd ? `${c.command} in ${c.cwd}` : c.command)).join("; ")}`);
  if (f.docs.length) lines.push(`docs: ${f.docs.length} found (${f.docs.slice(0, 4).map((d) => d.path).join(", ")}${f.docs.length > 4 ? ", …" : ""})`);
  if (f.ci.system !== "none") lines.push(`CI: ${f.ci.system}${f.ci.workflows.length ? `, ${f.ci.workflows.filter((w) => w.onPullRequest).length}/${f.ci.workflows.length} workflows run on pull requests` : ""}`);
  if (mode === "adopt" && f.has.claudeMd && !f.has.sdlcConfig) lines.push("CLAUDE.md: present (the SDLC section will be appended)");
  if (lines.length) say(lines.map((l) => `  ${l}`).join("\n"));
}

function printNext(steps: string[]): void {
  say("\nNext:");
  steps.forEach((s, i) => say(`  ${i + 1}. ${s}`));
}

function mergeAnswers(base: SetupAnswers, over: Partial<SetupAnswers>): SetupAnswers {
  const out = { ...base } as Record<string, unknown>;
  for (const [k, v] of Object.entries(over ?? {})) {
    const cur = out[k];
    out[k] = v && typeof v === "object" && !Array.isArray(v) && cur && typeof cur === "object" && !Array.isArray(cur) ? { ...(cur as object), ...(v as object) } : v;
  }
  return out as unknown as SetupAnswers;
}

async function ask(
  facts: RepoFacts,
  a: SetupAnswers,
  ctx: { hosting?: HostingProvider; me?: Person; contributors: Person[] },
): Promise<SetupAnswers> {
  say("\nPress Enter to accept a suggested answer.\n");

  // Project
  a.project.name = await input({ message: "Project name", default: a.project.name, validate: (v) => !!v.trim() || "Required" });
  a.project.description = (await input({ message: "One-line description (optional)", default: a.project.description ?? "" })) || undefined;

  // Backend and repository
  a.backend = await select({
    message: "Where is work tracked?",
    choices: [
      { name: "GitHub (issues and pull requests)", value: "github" as const },
      { name: "Azure DevOps (Boards and Repos)", value: "azure-devops" as const, disabled: "(coming later)" },
    ],
    default: "github",
  });

  if (a.mode === "init") {
    const accounts = ctx.hosting ? await ctx.hosting.accounts().catch(() => []) : [];
    a.target.owner = accounts.length
      ? await select({ message: "GitHub account or organization", choices: accounts.map((o) => ({ name: o, value: o })), default: a.target.owner })
      : await input({ message: "GitHub account or organization", default: a.target.owner, validate: (v) => !!v.trim() || "Required" });
    a.target.repo = await input({ message: "Repository name", default: a.target.repo, validate: (v) => /^[A-Za-z0-9._-]+$/.test(v) || "Letters, digits, . _ - only" });
    a.private = await confirm({ message: "Private repository?", default: true });
    a.createRemote = await confirm({ message: `Create ${a.target.owner}/${a.target.repo} on GitHub now?`, default: true });
    a.defaultBranch = await input({ message: "Default branch", default: a.defaultBranch });

    const preset = await select<StackPreset>({
      message: "Technology stack",
      choices: (Object.keys(STACK_PRESETS) as StackPreset[]).map((k) => ({ name: STACK_PRESETS[k].label, value: k })),
      default: "node-next-postgres",
    });
    const p = STACK_PRESETS[preset];
    a.stack = { ...p.stack, languages: [...p.stack.languages], frameworks: [...p.stack.frameworks], databases: [...p.stack.databases] };
    a.testing = { frameworks: [...p.testing.frameworks], commands: p.testing.commands.map((c) => ({ ...c })) };

    say("\nInitial documents are copied into docs/sdlc/inputs/ for the planning skills to read.");
    a.inputs.overview = list(await input({ message: "Overview / product documents (paths, comma-separated, optional)" }));
    a.inputs.architecture = list(await input({ message: "Architecture documents (optional)" }));
    a.inputs.requirements = list(await input({ message: "Requirements documents (optional)" }));
  } else {
    say(`Repository: ${a.target.owner}/${a.target.repo} (from origin), default branch ${a.defaultBranch}.`);
    const detected = [...a.stack.languages, ...a.stack.frameworks, ...a.stack.databases].join(", ") || "nothing detected";
    if (!(await confirm({ message: `Stack: ${detected}. Correct?`, default: true }))) {
      a.stack.languages = list(await input({ message: "Languages (comma-separated)", default: a.stack.languages.join(", ") }));
      a.stack.frameworks = list(await input({ message: "Frameworks", default: a.stack.frameworks.join(", ") }));
      a.stack.databases = list(await input({ message: "Databases", default: a.stack.databases.join(", ") }));
    }
    if (a.testing.commands.length) {
      a.testing.commands = await checkbox({
        message: "Test commands the agents should run",
        choices: a.testing.commands.map((c) => ({ name: `${c.command}${c.cwd ? `  (in ${c.cwd})` : ""}`, value: c, checked: true })),
      });
    }
    const extra = list(await input({ message: "Other test commands (comma-separated, optional)" }));
    a.testing.commands.push(...extra.map((command) => ({ command, cwd: "", label: "tests" })));

    if (facts.docs.length) {
      const chosen = await checkbox({
        message: "Documents the agents should read for context",
        // starts from the suggested context: the existing config's on a re-run
        choices: facts.docs.map((d) => ({ name: `${d.path}  [${d.kind}]`, value: d, checked: Object.values(a.context).flat().includes(d.path) })),
        pageSize: 15,
      });
      a.context = { overview: [], architecture: [], requirements: [], design: [], other: [] };
      for (const d of chosen) a.context[d.kind].push(d.path);
    }
  }
  a.stack.cloud = (await input({ message: "Cloud (optional, e.g. AWS, Azure)", default: a.stack.cloud ?? "" })) || undefined;
  // A code repository of a product: roles, policy, environments and initiatives are its home's.
  if (a.extends) return a;

  // People
  say("\nRoles: pick people, and/or type GitHub logins or teams (@org/team).");
  const people = suggestedPeople(facts, { me: ctx.me, contributors: ctx.contributors });
  for (const role of ["product-owner", "architect", "engineer", "tester"] as Role[]) {
    const current = a.roles[role] ?? [];
    let picked: string[] = [];
    if (people.length) {
      picked = await checkbox({
        message: `${role}`,
        choices: people.map((p) => ({ name: p, value: p, checked: current.includes(p) })),
      });
    }
    const others = list(await input({ message: `${role}: other logins or @org/teams (optional)`, default: current.filter((c) => !people.includes(c)).join(", ") }));
    a.roles[role] = [...picked, ...others];
  }
  for (const role of ROLES.filter((r) => !["product-owner", "architect", "engineer", "tester"].includes(r))) {
    const v = list(await input({ message: `${role} (optional)`, default: (a.roles[role] ?? []).join(", ") }));
    if (v.length) a.roles[role] = v;
  }
  a.policy = await select({
    message: "Separation of duties",
    choices: (Object.keys(POLICY_PRESETS) as SetupAnswers["policy"][]).map((k) => ({ name: POLICY_PRESETS[k].label, value: k })),
    default: a.policy,
  });

  // Environments
  a.environments.test = (await input({ message: "Test environment name (deployments here start manual testing; blank for none)", default: a.environments.test ?? "" })) || undefined;
  a.environments.production = (await input({ message: "Production environment name", default: a.environments.production ?? "production" })) || undefined;

  // First initiative
  if (await confirm({ message: "Open a first initiative now (e.g. \"MVP\", \"Phase 10\")?", default: a.mode === "init" })) {
    const title = await input({ message: "Initiative title", validate: (v) => !!v.trim() || "Required" });
    const summary = await input({ message: "One-line summary (optional)" });
    a.initiative = { title, ...(summary ? { summary } : {}) };
  }
  a.bootstrapLabels = await confirm({ message: "Create the SDLC labels in the repository?", default: true });
  return a;
}
