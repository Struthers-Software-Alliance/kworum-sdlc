/** Read-only scanning of a working tree: stack, test commands, CI and documents. */
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { basename, join, relative, sep } from "node:path";
import { parse as parseYaml } from "yaml";

const SKIP_DIRS = new Set([
  "node_modules", ".git", "dist", "build", "out", "bin", "obj", "vendor", "coverage",
  ".next", ".turbo", ".venv", "venv", "__pycache__", "target", ".idea", ".vscode",
]);

/** Repo-relative paths (forward slashes) of files up to `depth` directories deep. */
export function listFiles(root: string, depth = 3): string[] {
  const out: string[] = [];
  const walk = (dir: string, level: number) => {
    let entries: string[];
    try {
      entries = readdirSync(dir);
    } catch {
      return;
    }
    for (const name of entries) {
      const full = join(dir, name);
      let st;
      try {
        st = statSync(full);
      } catch {
        continue;
      }
      if (st.isDirectory()) {
        if (!SKIP_DIRS.has(name) && level < depth) walk(full, level + 1);
      } else {
        out.push(relative(root, full).split(sep).join("/"));
      }
    }
  };
  walk(root, 0);
  return out.sort();
}

const readText = (root: string, rel: string) => {
  try {
    return readFileSync(join(root, rel), "utf8");
  } catch {
    return "";
  }
};

// ------------------------------------------------------------------ stack

export interface TestCommand {
  command: string;
  /** Directory to run it in, relative to the root ("" = root). */
  cwd: string;
  /** What the script is for, when the name says (e2e, a11y…). */
  label: string;
}

export interface StackFacts {
  languages: string[];
  frameworks: string[];
  databases: string[];
  packageManager?: string;
  testFrameworks: string[];
  testCommands: TestCommand[];
  /** The name and description from the root manifest, if any. */
  manifest?: { name?: string; description?: string };
}

const JS_FRAMEWORKS: [RegExp, string][] = [
  [/^next$/, "Next.js"],
  [/^react$/, "React"],
  [/^vue$/, "Vue"],
  [/^svelte$|^@sveltejs\/kit$/, "Svelte"],
  [/^@angular\/core$/, "Angular"],
  [/^express$/, "Express"],
  [/^fastify$/, "Fastify"],
  [/^@nestjs\/core$/, "NestJS"],
  [/^hono$/, "Hono"],
];
const JS_DATABASES: [RegExp, string][] = [
  [/^(pg|postgres|pg-boss|@neondatabase\/serverless|@vercel\/postgres)$/, "PostgreSQL"],
  [/^(mysql2?|@planetscale\/database)$/, "MySQL"],
  [/^(mongodb|mongoose)$/, "MongoDB"],
  [/^(better-sqlite3|sqlite3)$/, "SQLite"],
  [/^(redis|ioredis)$/, "Redis"],
];
const JS_TEST: [RegExp, string][] = [
  [/^vitest$/, "Vitest"],
  [/^jest$/, "Jest"],
  [/^(@playwright\/test|playwright)$/, "Playwright"],
  [/^mocha$/, "Mocha"],
  [/^cypress$/, "Cypress"],
];

export function scanStack(root: string, files = listFiles(root)): StackFacts {
  const facts: StackFacts = { languages: [], frameworks: [], databases: [], testFrameworks: [], testCommands: [] };
  const add = (list: string[], v: string) => {
    if (!list.includes(v)) list.push(v);
  };
  const has = (re: RegExp) => files.some((f) => re.test(f));

  // JavaScript / TypeScript
  // the root manifest first, then workspaces by depth
  const manifests = files
    .filter((f) => /(^|\/)package\.json$/.test(f) && f.split("/").length <= 3)
    .sort((a, b) => a.split("/").length - b.split("/").length || a.localeCompare(b));
  if (manifests.length) {
    facts.packageManager = has(/^bun\.lockb?$/) ? "bun" : has(/^pnpm-lock\.yaml$/) ? "pnpm" : has(/^yarn\.lock$/) ? "yarn" : "npm";
    add(facts.languages, has(/(^|\/)tsconfig\.json$/) ? "TypeScript" : "JavaScript");
    if (has(/^bunfig\.toml$/) || facts.packageManager === "bun") add(facts.testFrameworks, "bun test");
  }
  for (const m of manifests) {
    let pkg: { name?: string; description?: string; scripts?: Record<string, string>; dependencies?: Record<string, string>; devDependencies?: Record<string, string> };
    try {
      pkg = JSON.parse(readText(root, m));
    } catch {
      continue;
    }
    if (m === "package.json") facts.manifest = { name: pkg.name, description: pkg.description };
    const deps = Object.keys({ ...pkg.dependencies, ...pkg.devDependencies });
    if (deps.includes("typescript")) add(facts.languages, "TypeScript");
    for (const d of deps) {
      for (const [re, name] of JS_FRAMEWORKS) if (re.test(d)) add(facts.frameworks, name);
      for (const [re, name] of JS_DATABASES) if (re.test(d)) add(facts.databases, name);
      for (const [re, name] of JS_TEST) if (re.test(d)) add(facts.testFrameworks, name);
    }
    const cwd = m.includes("/") ? m.slice(0, m.lastIndexOf("/")) : "";
    for (const [script, body] of Object.entries(pkg.scripts ?? {})) {
      if (!/^test(:|$)/.test(script) || /watch/.test(script)) continue;
      // A root "test" script that only delegates (e.g. to bun/jest) is still the entry point.
      const pm = facts.packageManager ?? "npm";
      const command = script === "test" ? `${pm} test` : `${pm} run ${script}`;
      facts.testCommands.push({ command, cwd, label: script === "test" ? "tests" : script.slice(5) });
      if (/\bplaywright\b/.test(body)) add(facts.testFrameworks, "Playwright");
    }
  }

  // .NET
  const csprojs = files.filter((f) => f.endsWith(".csproj"));
  if (csprojs.length || has(/\.sln$/)) {
    add(facts.languages, "C#");
    let testProject = false;
    for (const p of csprojs) {
      const text = readText(root, p);
      if (/Microsoft\.NET\.Sdk\.Web/.test(text)) add(facts.frameworks, "ASP.NET Core");
      if (/Npgsql/.test(text)) add(facts.databases, "PostgreSQL");
      if (/EntityFrameworkCore\.SqlServer|Microsoft\.Data\.SqlClient/.test(text)) add(facts.databases, "SQL Server");
      for (const [re, name] of [[/xunit/i, "xUnit"], [/nunit/i, "NUnit"], [/MSTest/i, "MSTest"]] as const) {
        if (re.test(text)) {
          add(facts.testFrameworks, name);
          testProject = true;
        }
      }
    }
    if (testProject) facts.testCommands.push({ command: "dotnet test", cwd: "", label: "tests" });
  }

  // Python
  if (has(/^(pyproject\.toml|requirements[^/]*\.txt|setup\.py)$/)) {
    add(facts.languages, "Python");
    const text = ["pyproject.toml", "requirements.txt", "requirements-dev.txt"].map((f) => readText(root, f)).join("\n");
    for (const [re, name] of [[/django/i, "Django"], [/fastapi/i, "FastAPI"], [/flask/i, "Flask"]] as const) if (re.test(text)) add(facts.frameworks, name);
    if (/psycopg|asyncpg/i.test(text)) add(facts.databases, "PostgreSQL");
    if (/pytest/i.test(text)) {
      add(facts.testFrameworks, "pytest");
      facts.testCommands.push({ command: "pytest", cwd: "", label: "tests" });
    }
  }

  // Go
  if (has(/^go\.mod$/)) {
    add(facts.languages, "Go");
    facts.testCommands.push({ command: "go test ./...", cwd: "", label: "tests" });
  }

  // Databases from compose files
  for (const f of files.filter((f) => /(^|\/)(docker-)?compose[^/]*\.ya?ml$/.test(f))) {
    const text = readText(root, f);
    if (/image:\s*["']?postgres/i.test(text)) add(facts.databases, "PostgreSQL");
    if (/image:\s*["']?(mysql|mariadb)/i.test(text)) add(facts.databases, "MySQL");
    if (/image:\s*["']?mongo/i.test(text)) add(facts.databases, "MongoDB");
    if (/image:\s*["']?redis/i.test(text)) add(facts.databases, "Redis");
  }
  return facts;
}

// ------------------------------------------------------------------ CI

export interface CiFacts {
  system: "github-actions" | "azure-pipelines" | "none" | "other";
  workflows: { path: string; onPullRequest: boolean }[];
}

export function scanCi(root: string, files = listFiles(root)): CiFacts {
  const workflows = files
    .filter((f) => /^\.github\/workflows\/[^/]+\.ya?ml$/.test(f))
    .map((path) => {
      let on: unknown;
      try {
        const doc = parseYaml(readText(root, path)) as Record<string, unknown> | null;
        // YAML 1.1 parsers read a bare `on` key as `true`; the yaml package (1.2) keeps "on".
        on = doc?.on ?? doc?.true;
      } catch {
        on = undefined;
      }
      const triggers = typeof on === "string" ? [on] : Array.isArray(on) ? on : on && typeof on === "object" ? Object.keys(on) : [];
      return { path, onPullRequest: triggers.some((t) => t === "pull_request" || t === "pull_request_target") };
    });
  if (workflows.length) return { system: "github-actions", workflows };
  if (files.some((f) => /^azure-pipelines[^/]*\.ya?ml$/.test(f))) return { system: "azure-pipelines", workflows: [] };
  if (files.some((f) => /^(\.gitlab-ci\.yml|Jenkinsfile|\.circleci\/config\.yml)$/.test(f))) return { system: "other", workflows: [] };
  return { system: "none", workflows: [] };
}

// ------------------------------------------------------------------ documents

export type DocKind = "overview" | "architecture" | "requirements" | "design" | "other";

export interface DocFact {
  path: string;
  kind: DocKind;
  title: string;
}

/** Find documentation and guess what each document is for (the user confirms). */
export function scanDocs(root: string, files = listFiles(root)): DocFact[] {
  const docs: DocFact[] = [];
  for (const path of files) {
    if (!/\.(md|mdx|markdown|txt|adoc|rst)$/i.test(path)) continue;
    const name = basename(path).toLowerCase();
    if (/^(changelog|license|code_of_conduct|security|claude|agents)\b/.test(name)) continue;
    const inDocs = /^(docs?|documentation|design|architecture|spec|specs|adr|decisions)\//i.test(path);
    const isRootReadme = /^readme\.(md|mdx|markdown|txt|rst|adoc)$/i.test(path);
    if (!inDocs && !isRootReadme && path.includes("/")) continue; // skip READMEs scattered through the code
    if (!inDocs && !isRootReadme && !/^(architecture|design|overview|vision|requirements|spec|uses|prd|style-?guide|brand)/i.test(name)) continue;

    let kind: DocKind = "other";
    // A design system or style guide (how the product looks) before technical design (architecture).
    if (/design-?system|style-?guide|brand(ing)?\b|ui-?(kit|guide)|ux-?guide/i.test(name)) kind = "design";
    else if (/(^|\/)(adrs?|decisions)\//i.test(path) || /architect|design|system|adr-?\d/i.test(name)) kind = "architecture";
    else if (/requirement|product-?uses|^uses\.|user-?stor|prd|spec/i.test(name)) kind = "requirements";
    else if (isRootReadme || /overview|vision|intro|product|about/i.test(name)) kind = "overview";

    docs.push({ path, kind, title: titleOf(readText(root, path)) || basename(path) });
  }
  // the root README first, then by kind and path
  const order: DocKind[] = ["overview", "architecture", "requirements", "design", "other"];
  return docs.sort((a, b) => order.indexOf(a.kind) - order.indexOf(b.kind) || a.path.localeCompare(b.path));
}

function titleOf(text: string): string {
  return /^#\s+(.+)$/m.exec(text)?.[1]?.trim() ?? "";
}

/** First sentence of the first prose paragraph of a markdown document (a default description). */
export function firstParagraph(root: string, rel: string): string | undefined {
  const text = readText(root, rel).replace(/\r\n/g, "\n");
  for (const block of text.split(/\n\s*\n/)) {
    const b = block.trim();
    if (!b || /^(#|!\[|\[!\[|<|```|[-*|>])/.test(b)) continue;
    const plain = b
      .replace(/\s+/g, " ")
      .replace(/\[([^\]]+)\]\([^)]*\)/g, "$1") // links → text
      .replace(/(\*\*|__|\*|_|`)(.+?)\1/g, "$2"); // emphasis, code
    const sentence = /^(.+?[.!?])(\s|$)/.exec(plain)?.[1] ?? plain;
    if (sentence.length <= 160) return sentence;
    const cut = sentence.slice(0, 157);
    return `${cut.slice(0, Math.max(cut.lastIndexOf(" "), 80))}…`;
  }
  return undefined;
}

export const exists = (root: string, rel: string) => existsSync(join(root, rel));
