#!/usr/bin/env node
/**
 * The Kworum SDLC version, kept in one place per manifest. The CLI, the MCP server, the plugin and
 * the GitHub Action are released together as the tag v<version> (docs/releasing.md).
 *
 *   node scripts/release.mjs check          every manifest, and the docs' install commands, carry
 *                                           the same version, and CHANGELOG.md has a section for
 *                                           it (CI runs this)
 *   node scripts/release.mjs <x.y.z>        set the version everywhere, and turn the changelog's
 *                                           Unreleased section into the section for it
 *   node scripts/release.mjs notes [x.y.z]  print a version's changelog section (the release notes)
 */
import { readFileSync, readdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const path = (p) => join(root, p);
const read = (p) => readFileSync(path(p), "utf8");
const json = (p) => JSON.parse(read(p));
const writeJson = (p, v) => writeFileSync(path(p), `${JSON.stringify(v, null, 2)}\n`);

const VERSION_TS = "packages/core/src/version.ts";
const VERSION_RE = /export const KWORUM_VERSION = "([^"]+)";/;
const SEMVER = /^\d+\.\d+\.\d+$/;
const workspaces = readdirSync(path("packages")).map((d) => `packages/${d}/package.json`);
/** Docs whose install commands name the release: `kworum-sdlc#v<version>`. */
const DOCS = ["README.md", "docs/getting-started.md", "docs/troubleshooting.md"];
const DOC_PIN = /kworum-sdlc#v(\d+\.\d+\.\d+)/g;

/** Every place the version is written, and what each says. */
function versions() {
  const lock = json("package-lock.json");
  const out = [
    ["package.json", json("package.json").version],
    ...workspaces.map((p) => [p, json(p).version]),
    ["package-lock.json", lock.version],
    ...["", ...workspaces.map((p) => dirname(p))].map((k) => [`package-lock.json (${k || "root"})`, lock.packages[k]?.version]),
    [".claude-plugin/plugin.json", json(".claude-plugin/plugin.json").version],
    [VERSION_TS, read(VERSION_TS).match(VERSION_RE)?.[1]],
    ...DOCS.flatMap((p) => [...read(p).matchAll(DOC_PIN)].map((m) => [`${p} (install command)`, m[1]])),
  ];
  return out;
}

const changelog = () => read("CHANGELOG.md").replace(/\r\n/g, "\n");
const heading = (v) => new RegExp(`^## ${v.replace(/\./g, "\\.")}(?: |$)`, "m");

/** A version's section of the changelog, without its heading. */
function notes(v) {
  const text = changelog();
  const start = text.search(heading(v));
  if (start < 0) return undefined;
  const body = text.slice(start).split("\n").slice(1);
  const end = body.findIndex((l) => l.startsWith("## "));
  return (end < 0 ? body : body.slice(0, end)).join("\n").trim();
}

function check() {
  const all = versions();
  const expected = all[0][1];
  const wrong = all.filter(([, v]) => v !== expected);
  const problems = wrong.map(([p, v]) => `${p} has ${v ?? "no version"}, not ${expected} (package.json).`);
  if (!SEMVER.test(expected)) problems.push(`package.json's version ${expected} is not x.y.z.`);
  if (wrong.length) problems.push(`Run "node scripts/release.mjs ${expected}" to set every version (docs/releasing.md).`);
  if (!notes(expected)) problems.push(`CHANGELOG.md has no "## ${expected}" section with notes: add the changes in it (docs/releasing.md).`);
  if (problems.length) {
    console.error(problems.join("\n"));
    return 1;
  }
  console.log(expected);
  return 0;
}

function set(v) {
  if (!SEMVER.test(v)) {
    console.error(`The version is x.y.z, such as 0.3.0: not ${v}.`);
    return 2;
  }
  const text = changelog();
  if (!heading(v).test(text)) {
    const unreleased = /^## Unreleased\n/m;
    if (!unreleased.test(text) || !notes("Unreleased")) {
      console.error('CHANGELOG.md has nothing under "## Unreleased" to release: list the changes there first.');
      return 1;
    }
    // No date: the release is made when the pull request merges, and GitHub dates it.
    writeFileSync(path("CHANGELOG.md"), text.replace(unreleased, `## Unreleased\n\n## ${v}\n`));
  }
  // Only the version string changes, so each manifest keeps its own layout.
  for (const p of ["package.json", ...workspaces, ".claude-plugin/plugin.json"]) {
    writeFileSync(path(p), read(p).replace(/("version":\s*)"[^"]*"/, `$1"${v}"`));
  }
  const lock = json("package-lock.json");
  lock.version = v;
  for (const k of ["", ...workspaces.map((p) => dirname(p))]) if (lock.packages[k]) lock.packages[k].version = v;
  writeJson("package-lock.json", lock);
  writeFileSync(path(VERSION_TS), read(VERSION_TS).replace(VERSION_RE, `export const KWORUM_VERSION = "${v}";`));
  for (const p of DOCS) writeFileSync(path(p), read(p).replace(DOC_PIN, `kworum-sdlc#v${v}`));
  console.log(`Version ${v}. Check the changelog section, run "npm run build && npm run bundle", and open a pull request (docs/releasing.md).`);
  return 0;
}

const [cmd, arg] = process.argv.slice(2);
if (cmd === "check") process.exit(check());
if (cmd === "notes") {
  const v = arg ?? json("package.json").version;
  const n = notes(v);
  if (!n) {
    console.error(`CHANGELOG.md has no "## ${v}" section.`);
    process.exit(1);
  }
  console.log(n);
  process.exit(0);
}
if (cmd && SEMVER.test(cmd.replace(/^v/, ""))) process.exit(set(cmd.replace(/^v/, "")));
console.error("Usage: node scripts/release.mjs check | <x.y.z> | notes [x.y.z]");
process.exit(2);
