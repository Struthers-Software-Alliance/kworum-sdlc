/** The files setup writes, rendered from the answers. Pure functions. */
import { CONFIG_VERSION, INTAKE_FORM, KWORUM_VERSION, OVERRIDABLE_POLICY, OVERRIDABLE_SETTINGS, OWN_SETTINGS, ROLES, slugify, type Role } from "@kworum-sdlc/core";
import { isMap, parseDocument, stringify } from "yaml";
import { POLICY_PRESETS, type SetupAnswers } from "./answers.js";
import type { RepoFacts } from "./facts.js";

const ROLE_DUTIES: Record<Role, string> = {
  "product-owner": "Writes and readies requirements; resolves clarifications; signs off UAT",
  architect: "Approves architecture proposals and decisions",
  engineer: "Accepts work, builds it test-first, opens pull requests, reviews others' pull requests",
  tester: "Tests merged work against its manual test script; records results; raises defects",
  devops: "Reviews infrastructure requests; owns environments and deployments",
  designer: "Owns the optional design step",
};

export function initiativeSlug(title: string): string {
  return slugify(title, 40);
}

/** The repository config. With the existing file's text (a re-run), see updateConfig. */
export function renderConfig(a: SetupAnswers, existing?: string): string {
  const roles: Record<string, string[]> = {};
  for (const r of ROLES) if (a.roles[r]?.length) roles[r] = a.roles[r]!;
  const selfApproval = POLICY_PRESETS[a.policy].selfApproval;
  const config = {
    version: CONFIG_VERSION,
    project: { name: a.project.name, ...(a.project.description ? { description: a.project.description } : {}) },
    tracker: { backend: a.backend, ...(a.backend === "github" ? { github: { owner: a.target.owner, repo: a.target.repo } } : {}) },
    repo: {
      backend: a.backend,
      defaultBranch: a.defaultBranch,
      branchPattern: "feature/issue-{id}-{slug}",
    },
    roles,
    policy: { selfApproval, gateCheck: POLICY_PRESETS[a.policy].gateCheck },
    environments: Object.fromEntries(Object.entries(a.environments).filter(([, v]) => v)),
    stack: Object.fromEntries(Object.entries(a.stack).filter(([, v]) => (Array.isArray(v) ? v.length : v))),
    context: contextWithInputs(a),
  };
  const preset = `# Policy preset: ${a.policy} (${POLICY_PRESETS[a.policy].label}).`;
  if (existing !== undefined) {
    const updated = updateConfig(existing, config, preset);
    if (updated !== null) return updated;
  }
  return [
    "# SDLC configuration for this repository.",
    preset,
    "# Customise the workflow with .kworum/gates.yml and document templates with .kworum/documents.yml.",
    "",
    stringify(config, { lineWidth: 0 }).trimEnd(),
    "",
  ].join("\n");
}

/**
 * A code repository's configuration (ADR-014): the home it extends, the repository itself, what
 * it is built with and the documents the agents read. Everything else is the home's. On a re-run
 * (or when a repository already on the SDLC joins a product), the product's settings are removed
 * and settings of its own added by hand (environments, release, exports, policy.prValidate) stay.
 */
export function renderCodeConfig(a: SetupAnswers & { extends: string }, existing?: string): string {
  const config = {
    version: CONFIG_VERSION,
    extends: a.extends,
    repo: {
      backend: a.backend,
      ...(a.backend === "github" ? { github: { owner: a.target.owner, repo: a.target.repo } } : {}),
      defaultBranch: a.defaultBranch,
      branchPattern: "feature/issue-{id}-{slug}",
    },
    stack: Object.fromEntries(Object.entries(a.stack).filter(([, v]) => (Array.isArray(v) ? v.length : v))),
    context: contextWithInputs(a),
  };
  const doc = existing === undefined ? null : parseDocument(existing);
  if (doc && !doc.errors.length && isMap(doc.contents)) {
    const own = new Set<string>(["version", "extends", ...OWN_SETTINGS, ...OVERRIDABLE_SETTINGS, "policy"]);
    for (const key of Object.keys((doc.toJS() as Record<string, unknown>) ?? {})) if (!own.has(key)) doc.delete(key);
    const policy = doc.get("policy");
    if (isMap(policy)) {
      for (const key of Object.keys(policy.toJSON() as Record<string, unknown>)) if (!(OVERRIDABLE_POLICY as readonly string[]).includes(key)) policy.delete(key);
      if (!policy.items.length) doc.delete("policy");
    }
    for (const path of [["version"], ["extends"], ["repo", "backend"], ["repo", "github"], ["repo", "defaultBranch"], ["stack"], ["context"]]) {
      let value: unknown = config;
      for (const k of path) value = (value as Record<string, unknown> | undefined)?.[k];
      if (value === undefined) doc.deleteIn(path);
      else doc.setIn(path, value);
    }
    if (!doc.hasIn(["repo", "branchPattern"])) doc.setIn(["repo", "branchPattern"], config.repo.branchPattern);
    doc.commentBefore = CODE_CONFIG_HEADER(a.extends);
    return doc.toString({ lineWidth: 0 });
  }
  return [`#${CODE_CONFIG_HEADER(a.extends).replace(/\n/g, "\n#")}`, "", stringify(config, { lineWidth: 0 }).trimEnd(), ""].join("\n");
}

const CODE_CONFIG_HEADER = (home: string) =>
  [
    " SDLC configuration for a code repository of a product built in several (ADR-014).",
    ` The tracker, roles, policy, workflow and document types are its home's (${home}): change them there.`,
    " Here: this repository, what it is built with, the documents the agents read, and, to differ",
    " from the home's, environments, release and policy.prValidate.",
  ].join("\n");

/** The settings the setup questions decide. A re-run rewrites these and keeps everything else. */
const ANSWERED: readonly (readonly string[])[] = [
  ["project"],
  ["tracker", "backend"],
  ["tracker", "github"],
  ["repo", "backend"],
  ["repo", "defaultBranch"],
  ["roles"],
  ["policy", "selfApproval"],
  ["policy", "gateCheck"],
  ["environments"],
  ["stack"],
  ["context"],
];

/**
 * An existing config with the answered settings rewritten: settings added by hand (exports,
 * policy.prValidate, a custom branch pattern) and comments stay. Null when it is not a YAML
 * mapping, so the caller writes a fresh one.
 */
function updateConfig(existing: string, generated: Record<string, unknown>, preset: string): string | null {
  const doc = parseDocument(existing);
  if (doc.errors.length || !isMap(doc.contents)) return null;
  for (const path of ANSWERED) {
    let value: unknown = generated;
    for (const k of path) value = (value as Record<string, unknown> | undefined)?.[k];
    if (value === undefined) doc.deleteIn(path);
    else doc.setIn(path, value);
  }
  const pattern = (generated.repo as Record<string, unknown>).branchPattern;
  if (!doc.hasIn(["repo", "branchPattern"])) doc.setIn(["repo", "branchPattern"], pattern);
  if (!doc.has("version")) (doc.contents.items as unknown[]).unshift(doc.createPair("version", generated.version));
  if (doc.commentBefore) doc.commentBefore = doc.commentBefore.replace(/^ ?Policy preset: .*$/m, preset.slice(1));
  return doc.toString({ lineWidth: 0 });
}

/** Repo-relative destination of each copied input document. */
export function inputDestinations(a: SetupAnswers): { source: string; dest: string; kind: keyof SetupAnswers["inputs"] }[] {
  const out: { source: string; dest: string; kind: keyof SetupAnswers["inputs"] }[] = [];
  const used = new Set<string>();
  for (const kind of ["overview", "architecture", "requirements"] as const) {
    for (const source of a.inputs[kind]) {
      const base = source.replace(/\\/g, "/").split("/").pop() || `${kind}.md`;
      let dest = `docs/sdlc/inputs/${base}`;
      for (let i = 2; used.has(dest); i++) dest = `docs/sdlc/inputs/${i}-${base}`;
      used.add(dest);
      out.push({ source, dest, kind });
    }
  }
  return out;
}

function contextWithInputs(a: SetupAnswers) {
  const ctx = { overview: [...a.context.overview], architecture: [...a.context.architecture], requirements: [...a.context.requirements], design: [...(a.context.design ?? [])], other: [...a.context.other] };
  for (const i of inputDestinations(a)) ctx[i.kind].push(i.dest);
  return Object.fromEntries(Object.entries(ctx).filter(([, v]) => v.length));
}

export function renderTesting(a: SetupAnswers): string {
  const lines = [
    "# Testing",
    "",
    "How the SDLC's agents test this repository. They read this before planning, writing or running",
    "tests. Edit it whenever the setup changes.",
    "",
    "## Frameworks",
    "",
    ...(a.testing.frameworks.length ? a.testing.frameworks.map((f) => `- ${f}`) : ["- TBD: none detected yet."]),
    "",
    "## Commands",
    "",
  ];
  if (a.testing.commands.length) {
    lines.push("| What | Where | Command |", "|---|---|---|");
    for (const c of a.testing.commands) lines.push(`| ${c.label} | ${c.cwd ? `\`${c.cwd}/\`` : "root"} | \`${c.command}\` |`);
  } else {
    lines.push("TBD: add the commands that run the test suites.");
  }
  lines.push(
    "",
    "## Conventions",
    "",
    "<!-- Where tests live, naming patterns, fixtures, services they need (databases, browsers),",
    "     and anything that must be built first. -->",
    "TBD",
    "",
  );
  return lines.join("\n");
}

export const CLAUDE_SECTION_HEADING = "## SDLC";

export function renderClaudeSection(a: SetupAnswers): string {
  return [
    CLAUDE_SECTION_HEADING,
    "",
    a.extends
      ? `This repository is one of a product's code repositories. Its work items, roles and rules are in the product's home, ${a.extends} (its docs/sdlc/README.md says how the team works); pull requests here name the home's items.`
      : "This repository runs its work through the SDLC ([docs/sdlc/README.md](docs/sdlc/README.md)).",
    "",
    "- All work is tracked as issues and moves through gates: intake → ready → development → review →",
    "  testing → uat → released. Use the SDLC skills and the `kw_*` tools to read and move work;",
    "  never edit state labels or assignees by hand.",
    "- Branches are named `feature/issue-{id}-{slug}`. Pull request titles start with `#<issue>:` and",
    "  the body carries the validation report.",
    `- Work on a branch and open a pull request; never push to \`${a.defaultBranch}\`.`,
    "- Test commands and conventions: `.claude/testing.md`.",
    "",
  ].join("\n");
}

export function renderClaudeMd(a: SetupAnswers): string {
  return [`# ${a.project.name}`, "", ...(a.project.description ? [a.project.description, ""] : []), renderClaudeSection(a)].join("\n");
}

export function renderTeamReadme(a: SetupAnswers): string {
  const roleRows = ROLES.filter((r) => a.roles[r]?.length).map(
    (r) => `| ${r} | ${a.roles[r]!.map((p) => (p.startsWith("@") ? p : `@${p}`)).join(", ")} | ${ROLE_DUTIES[r]} |`,
  );
  const ctx = contextWithInputs(a) as Record<string, string[]>;
  const ctxRows = Object.entries(ctx).flatMap(([k, paths]) => paths.map((p) => `| ${k} | [${p}](../../${p}) |`));
  return [
    `# How ${a.project.name} works`,
    "",
    "Work on this repository runs through the SDLC: every change starts as an issue, moves through",
    "gates with one named owner at a time, and reaches production through a reviewed, tested pull request.",
    "",
    "## Roles",
    "",
    "| Role | People | Responsible for |",
    "|---|---|---|",
    ...roleRows,
    "",
    `Separation of duties: **${a.policy}**. ${POLICY_PRESETS[a.policy].label}.`,
    "",
    "## Workflow",
    "",
    "```",
    "intake ──► ready ──► [design] ──► development ──► review ──► testing ──► uat ──► released",
    "  ▲  product owner      engineer accepts    PR open    merged; tester  PO signs off",
    "  └── needs-clarification (an engineer or tester sends it back) ◄──┘",
    "```",
    "",
    "Larger bodies of work are planned as an **initiative** first. Its stage documents are reviewed",
    "as pull requests; merging one is its approval, and the initiative's gates check for it:",
    "",
    "```",
    "intake ──summary-complete──► design ──approve-architecture──► development ──complete──► released",
    "  product owner writes the     architect reviews the            features under it may      every item under",
    "  Initiative Summary           architecture proposal            now be accepted            it is done",
    "```",
    "",
    "| You are… | Start with |",
    "|---|---|",
    "| Product owner | `/kw:plan-initiative`, `/kw:derive-backlog`, `/kw:create-backlog`, `/kw:create-work-item`, `/kw:review-queue --po`, `/kw:uat` |",
    "| Architect | `/kw:propose-architecture` |",
    "| Engineer | `/kw:review-queue`, `/kw:dev-work`, `/kw:dev-complete`, `/kw:pr-review`, `/kw:create-task`, `/kw:request-infrastructure`, `/kw:derive-foundation-tasks` |",
    "| Tester | `/kw:test-queue`, `/kw:create-work-item` (bugs and defects) |",
    "| Anyone | `/kw:next` (what to do now), `/kw:status` (where an item stands) |",
    "",
    "**From the issue page**, without Claude Code: a comment that starts with `/kw` moves the item on, as",
    "you, through the same gates. `/kw help` lists what you can do with that item; `/kw mark-ready`,",
    "`/kw accept 2026-12-31`, `/kw reject <why>`, `/kw block <why>` and the rest do it. A refusal is",
    "answered with what to do instead.",
    "",
    ...(a.backend === "github"
      ? [
          "**Asking for something**, from inside or outside the team: open an issue with the feature or bug form.",
          "It is recorded in `intake` for the product owner, and the reply says what it still needs, if anything,",
          "and which open items it may duplicate. `/kw type bug` (or `feature`) corrects the type.",
          "",
        ]
      : []),
    "## Documents",
    "",
    "Stage documents for each initiative live in `docs/sdlc/<initiative>/`. Skills read these existing documents for context:",
    "",
    ...(ctxRows.length ? ["| Kind | Document |", "|---|---|", ...ctxRows] : ["None recorded yet; add paths under `context:` in `.kworum/config.yml`."]),
    "",
    "Configuration: `.kworum/config.yml` · tests: `.claude/testing.md`.",
    "",
  ].join("\n");
}

export function renderInitiativeReadme(a: SetupAnswers): string {
  const i = a.initiative!;
  return [
    `# ${i.title}`,
    "",
    ...(i.summary ? [i.summary, ""] : []),
    "Stage documents for this initiative, in order:",
    "",
    "1. `initiative-summary.md`: what and why (product owner, via `/kw:plan-initiative`)",
    "2. `architecture-proposal.md`: how (engineer, via `/kw:propose-architecture`; architect approves)",
    "3. `infrastructure-request.md`: what infrastructure it needs, when it is new (engineer, via `/kw:request-infrastructure`; DevOps reviews)",
    "4. `foundation-plan.md`: the tasks every feature stands on, when it is new (engineer, via `/kw:derive-foundation-tasks`; `/kw:create-backlog` creates them)",
    "5. The backlog: work items under the initiative (`/kw:derive-backlog` writes `backlog-plan.md` here and opens it for review; `/kw:create-backlog` creates the items)",
    "",
  ].join("\n");
}

export function renderPrBody(facts: RepoFacts, a: SetupAnswers, files: { path: string; action: string; note?: string }[]): string {
  if (a.extends) {
    return [
      `This pull request makes **${a.target.repo}** a code repository of the product whose home is ${a.extends} (ADR-014).`,
      "",
      "- Its work items, roles, policy and workflow are the home's: `.kworum/config.yml` here holds only this repository's own settings, and every run reads the rest from the home.",
      "- Its pull requests name the home's items, and pr-validate checks them here as in every repository of the product.",
      "- Its workflow validates pull requests and acts on merges, deployments and release tags. The home's workflow does triage, reminders, the digest and the dashboard.",
      "",
      "### Files",
      "",
      ...files.map((f) => `- \`${f.path}\`: ${f.action}${f.note ? ` (${f.note})` : ""}`),
      "",
      "Before merging: add this repository to `repositories` in the home's `.kworum/config.yml`, and store a token that reaches the home in this repository's `KWORUM_TOKEN` secret.",
      "",
      `_Generated by \`kw adopt --extends ${a.extends}\`._`,
    ].join("\n");
  }
  if (facts.has.sdlcConfig) {
    return [
      `This pull request brings **${a.project.name}**'s SDLC files up to date with the current version of Kworum.`,
      "",
      "### Files",
      "",
      ...files.map((f) => `- \`${f.path}\`: ${f.action}${f.note ? ` (${f.note})` : ""}`),
      "",
      "`.kworum/config.yml` keeps every setting the setup questions do not cover (exports, extra policy, the branch pattern) and its comments. Please check the diff before merging.",
      "",
      "_Generated by `kw adopt --force`._",
    ].join("\n");
  }
  const lines = [
    `This pull request moves **${a.project.name}** onto the SDLC for all future work. Past work is left as it is.`,
    "",
    "### What changes for the team",
    "",
    "- Work is tracked as **issues** that move through gates (intake → ready → development → review → testing → uat → released), with one named owner at a time. See `docs/sdlc/README.md`.",
    "- Branches become `feature/issue-{id}-{slug}`" +
      (facts.git.conventions.branchSamples.length ? ` (recently: ${facts.git.conventions.branchSamples.map((b) => `\`${b}\``).join(", ")})` : "") +
      ".",
    "- Pull request titles start with `#<issue>:` and the body carries a validation report against the issue's acceptance criteria.",
  ];
  const noPrCi = facts.ci.workflows.filter((w) => !w.onPullRequest);
  if (facts.ci.system === "github-actions" && noPrCi.length === facts.ci.workflows.length) {
    lines.push(`- **Recommended:** CI does not run on pull requests today (${noPrCi.map((w) => `\`${w.path}\``).join(", ")}). Add a \`pull_request\` trigger so validation reports can link to CI runs before merge.`);
  }
  lines.push("", "### Files", "", ...files.map((f) => `- \`${f.path}\`: ${f.action}`));
  lines.push("", "### Detected", "");
  if (a.stack.languages.length || a.stack.frameworks.length) lines.push(`- Stack: ${[...a.stack.languages, ...a.stack.frameworks, ...a.stack.databases].join(", ")}`);
  if (a.testing.commands.length) lines.push(`- Test commands: ${a.testing.commands.map((c) => `\`${c.command}\`${c.cwd ? ` in \`${c.cwd}\`` : ""}`).join(", ")}`);
  const ctx = Object.values(a.context).flat();
  if (ctx.length) lines.push(`- Context documents for the agents: ${ctx.map((p) => `\`${p}\``).join(", ")}`);
  lines.push(`- History: ${facts.git.commitCount} commits, ${facts.git.authors.length} authors, ${facts.git.conventions.pullRequestMerges} pull-request merges in the last 100 merges`);
  lines.push("", "Please check the roles in `.kworum/config.yml` and the commands in `.claude/testing.md` before merging.", "");
  lines.push("_Generated by `kw adopt`._");
  return lines.join("\n");
}

/** The Kworum SDLC GitHub Action (action.yml at the root of the product's repository). */
export const KWORUM_ACTION_REPO = "Struthers-Software-Alliance/kworum-sdlc";

/**
 * The action as the workflow uses it: pinned to the release of this kw, so a repository's checks
 * change only when a pull request moves the pin (`kw adopt --force` after updating kw).
 */
export const KWORUM_ACTION = `${KWORUM_ACTION_REPO}@v${KWORUM_VERSION}`;

/** The GitHub workflow that runs the action: merge sync, and the roadmap export if configured. */
/** Where the intake forms go: GitHub's issue forms. */
export const ISSUE_FORM_PATHS = { feature: ".github/ISSUE_TEMPLATE/feature.yml", bug: ".github/ISSUE_TEMPLATE/bug.yml" } as const;

/**
 * An intake form (a GitHub issue form). Triage reads the answers by their questions, so the
 * labels here are INTAKE_FORM's; the descriptions and placeholders are only help.
 */
export function renderIssueForm(type: "feature" | "bug"): string {
  const q = INTAKE_FORM;
  const field = (id: string, label: string, description: string, opts: { placeholder?: string; required?: boolean; input?: boolean } = {}) => ({
    type: opts.input ? "input" : "textarea",
    id,
    attributes: { label, description, ...(opts.placeholder ? { placeholder: opts.placeholder } : {}) },
    ...(opts.required ? { validations: { required: true } } : {}),
  });
  const criteria = field("criteria", q.feature.criteria, "What must be true when it is done, one per line. Leave it empty if you are not sure: the product owner will ask.", {
    placeholder: "- Given <the situation>, when <the action>, then <what should happen>.",
  });
  const other = field("other", q.feature.other, "Links, screenshots, constraints, who is waiting for it.");
  const form =
    type === "feature"
      ? {
          name: "Feature request",
          description: "Something new the product should do, or do differently",
          labels: ["type:feature"],
          body: [field("need", q.feature.need, "The need, and who has it. What they do today without it helps too.", { required: true }), criteria, other],
        }
      : {
          name: "Bug report",
          description: "Something that does not work as it should",
          labels: ["type:bug"],
          body: [
            field("happened", q.bug.happened, "What you saw, and any error message.", { required: true }),
            field("steps", q.bug.steps, "The steps that show it, one per line.", { placeholder: "1. Open …\n2. Click …" }),
            field("expected", q.bug.expected, "What you expected to happen."),
            field("environment", q.bug.environment, "Browser, device, operating system, app version: whichever matter.", { input: true }),
            criteria,
            other,
          ],
        };
  return [
    "# Written by Kworum SDLC (kw adopt). Triage reads the answers by these questions:",
    "# change the descriptions freely, but keep each label as it is.",
    stringify(form, { lineWidth: 0 }),
  ].join("\n");
}

/**
 * The CI workflow. A code repository of a product in several (ADR-014) validates its pull
 * requests and acts on its merges, deployments and tags; its home's workflow does the rest once
 * for the product (triage, comment commands, the gate check, reminders, the digest, the dashboard,
 * the project board).
 */
export function renderWorkflow(opts: { codeRepository?: boolean } = {}): string {
  return opts.codeRepository ? renderCodeWorkflow() : renderHomeWorkflow();
}

function renderCodeWorkflow(): string {
  return `# Kworum SDLC, in a code repository of a product whose work items and rules are in its home
# (extends in .kworum/config.yml). It checks this repository's pull requests (pr-validate), moves
# their work items on when they merge (review → testing), notes where to test them when they are
# deployed to the test environment, and releases them when they ship (release.trigger: a
# production deployment or a tag); an item with changes in other repositories too is released when
# the last of them ships. Triage, comment commands, the gate check, reminders, the digest and the
# dashboard run in the home's workflow. Nothing is pushed to the default branch.
name: Kworum SDLC

on:
  pull_request:
    types: [opened, synchronize, reopened, edited, ready_for_review, closed]
  pull_request_review:
    types: [submitted, dismissed]
  # Deployments made with a personal or app token. One made with a workflow's own GITHUB_TOKEN
  # may start no workflow: report it from the deploy workflow too (input deployment-environment);
  # the daily sweep also picks up the latest successful deployment to each environment.
  deployment_status:
  # A pushed tag releases what it includes when release.trigger is "tag" (ADR-012). A tag pushed
  # with a workflow's own GITHUB_TOKEN starts no workflow: push it with a personal or app token.
  push:
    tags: ["**"]
  release:
    types: [published] # a release published on the page, with a new tag
  schedule:
    - cron: "23 5 * * *" # daily sweep for missed events
  workflow_dispatch:

permissions:
  contents: write # release notes, and the roadmap's pull request (exports.roadmap)
  pull-requests: write
  deployments: read # the deployment sync reads them

jobs:
  # Merge and deployment sync and releases: one run at a time, none cancelled.
  kworum:
    if: >-
      github.event_name != 'pull_request_review'
      && (github.event_name != 'pull_request' || github.event.pull_request.merged)
      && (github.event_name != 'deployment_status' || github.event.deployment_status.state == 'success')
    concurrency:
      group: kworum-sdlc
      cancel-in-progress: false
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v7
      - uses: ${KWORUM_ACTION}
        with:
          # A token that reaches the product's home (its issues and .kworum/) and its other
          # repositories: this workflow's own token reaches only this repository (ADR-014).
          product-token: \${{ secrets.KWORUM_TOKEN }}
          # The home's workflow does these once for the product.
          gate-check: "false"
          triage: "false"
          nudges: "false"
          digest: "false"
          dashboard: "false"
          project: "false"
          commands: "false"

  # A pull request delivers accepted work, with its validation report, approved by someone other
  # than its author. Make this job a required check to enforce it.
  pr-validate:
    if: github.event_name == 'pull_request_review' || (github.event_name == 'pull_request' && github.event.action != 'closed')
    concurrency:
      group: kworum-pr-\${{ github.event.pull_request.number }}
      cancel-in-progress: true
    permissions:
      contents: read
      pull-requests: read
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v7
      - uses: ${KWORUM_ACTION}
        with:
          product-token: \${{ secrets.KWORUM_TOKEN }}
`;
}

function renderHomeWorkflow(): string {
  return `# Kworum SDLC: moves work items on when their pull requests merge (review → testing), when
# their changes are deployed (environments in .kworum/config.yml: the test environment says where
# to test) and when they are released (release.trigger: a production deployment or a tag),
# checks that every state change went through the SDLC gates (policy.gateCheck), and keeps the
# roadmap file's progress up to date (exports.roadmap), proposed in a pull request. Nothing is pushed to the default branch. People can also move work on from
# the issue page: a comment starting "/kw" ("/kw help" lists what they can do) runs as them. An
# issue opened on the page (or with an intake form) is triaged: recorded in intake, its author
# asked for what is missing. Each day it can post a digest of what waits for whom to the team's
# chat (policy.digest), and it publishes the dashboard (exports.dashboard). It keeps a GitHub
# project board in step with the items' state and priority (tracker.github.project).
name: Kworum SDLC

on:
  pull_request:
    types: [opened, synchronize, reopened, edited, ready_for_review, closed]
  pull_request_review:
    types: [submitted, dismissed]
  issues:
    types: [opened, labeled, unlabeled, edited, closed, reopened]
  issue_comment:
    types: [created]
  # Deployments made with a personal or app token. One made with a workflow's own GITHUB_TOKEN
  # may start no workflow: report it from the deploy workflow too (input deployment-environment);
  # the daily sweep also picks up the latest successful deployment to each environment.
  deployment_status:
  # A pushed tag releases what it includes when release.trigger is "tag" (ADR-012). A tag pushed
  # with a workflow's own GITHUB_TOKEN starts no workflow: push it with a personal or app token.
  push:
    tags: ["**"]
  release:
    types: [published] # a release published on the page, with a new tag
  schedule:
    - cron: "23 5 * * *" # daily sweep for missed events
  workflow_dispatch:

permissions:
  contents: write
  issues: write
  pull-requests: write
  deployments: read # the deployment sync reads them

jobs:
  # Merge and deployment sync, the gate check and the roadmap: one run at a time, none cancelled.
  kworum:
    if: >-
      github.event_name != 'pull_request_review'
      && github.event_name != 'issue_comment'
      && (github.event_name != 'pull_request' || github.event.pull_request.merged)
      && (github.event_name != 'deployment_status' || github.event.deployment_status.state == 'success')
    concurrency:
      group: kworum-sdlc
      cancel-in-progress: false
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v7
      - uses: ${KWORUM_ACTION}
        with:
          # The daily digest's chat webhook (policy.digest). Without the secret, the digest is
          # only written to the run's summary page.
          digest-webhook: \${{ secrets.KWORUM_DIGEST_WEBHOOK }}
          # A token that can use GitHub Projects, for the project board (tracker.github.project).
          project-token: \${{ secrets.KWORUM_PROJECT_TOKEN }}
          # A token that reads the product's other repositories, when it has some (repositories in
          # .kworum/config.yml): this workflow's own token reaches only this repository (ADR-014).
          product-token: \${{ secrets.KWORUM_TOKEN }}

  # A comment command ("/kw accept", "/kw help") on an issue, run as the person who wrote it,
  # through the same gates. Comments by bots, and on pull requests, are not commands.
  command:
    if: >-
      github.event_name == 'issue_comment'
      && !github.event.issue.pull_request
      && github.event.comment.user.type != 'Bot'
      && startsWith(github.event.comment.body, '/kw')
    permissions:
      contents: read
      issues: write
      pull-requests: read
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v7
      - uses: ${KWORUM_ACTION}
        with:
          project-token: \${{ secrets.KWORUM_PROJECT_TOKEN }}
          product-token: \${{ secrets.KWORUM_TOKEN }}

  # A pull request delivers accepted work, with its validation report, approved by someone other
  # than its author. Make this job a required check to enforce it.
  pr-validate:
    if: github.event_name == 'pull_request_review' || (github.event_name == 'pull_request' && github.event.action != 'closed')
    concurrency:
      group: kworum-pr-\${{ github.event.pull_request.number }}
      cancel-in-progress: true
    permissions:
      contents: read
      issues: read
      pull-requests: read
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v7
      - uses: ${KWORUM_ACTION}
        with:
          product-token: \${{ secrets.KWORUM_TOKEN }}
`;
}
