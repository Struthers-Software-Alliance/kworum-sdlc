#!/usr/bin/env node
/**
 * The Kworum SDLC version. Its one source is `version` in the root package.json; the CLI, the MCP
 * server, the plugin and the GitHub Action are released together under it as the tag v<version>
 * (docs/releasing.md). `npm run bundle` writes it into bin/ and the plugin manifest.
 *
 *   node scripts/release.mjs <x.y.z>        set the version, and turn the changelog's Unreleased
 *                                           section into the section for it
 *   node scripts/release.mjs check          the version is x.y.z, the files made from it agree,
 *                                           and CHANGELOG.md has a section for it (CI runs this)
 *   node scripts/release.mjs notes [x.y.z]  print a version's changelog section (the release notes)
 */
import { execFileSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const path = (p) => join(root, p);
const read = (p) => readFileSync(path(p), "utf8");
const json = (p) => JSON.parse(read(p));
const SEMVER = /^\d+\.\d+\.\d+$/;
const version = () => json("package.json").version;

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
  const v = version();
  const lock = json("package-lock.json");
  const problems = [];
  if (!SEMVER.test(v)) problems.push(`package.json's version ${v} is not x.y.z.`);
  if (lock.version !== v || lock.packages[""]?.version !== v) problems.push(`package-lock.json has ${lock.version}, not ${v}: run "npm install".`);
  const plugin = json(".claude-plugin/plugin.json").version;
  if (plugin !== v) problems.push(`.claude-plugin/plugin.json has ${plugin}, not ${v}: run "npm run bundle".`);
  if (!notes(v)) problems.push(`CHANGELOG.md has no "## ${v}" section with notes: add the changes in it (docs/releasing.md).`);
  if (problems.length) {
    console.error(problems.join("\n"));
    return 1;
  }
  console.log(v);
  return 0;
}

function set(v) {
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
  writeFileSync(path("package.json"), read("package.json").replace(/("version":\s*)"[^"]*"/, `$1"${v}"`));
  // The lock file repeats the root's version; npm writes it in this layout.
  const lock = json("package-lock.json");
  lock.version = v;
  lock.packages[""].version = v;
  writeFileSync(path("package-lock.json"), `${JSON.stringify(lock, null, 2)}\n`);
  execFileSync(process.execPath, ["scripts/bundle.mjs"], { cwd: root, stdio: "inherit" });
  console.log(`Version ${v}. Check the changelog section and open a pull request (docs/releasing.md).`);
  return 0;
}

const [cmd, arg] = process.argv.slice(2);
if (cmd === "check") process.exit(check());
if (cmd === "notes") {
  const v = arg ?? version();
  const n = notes(v);
  if (!n) {
    console.error(`CHANGELOG.md has no "## ${v}" section.`);
    process.exit(1);
  }
  console.log(n);
  process.exit(0);
}
if (cmd && SEMVER.test(cmd.replace(/^v/, ""))) process.exit(set(cmd.replace(/^v/, "")));
console.error("Usage: node scripts/release.mjs <x.y.z> | check | notes [x.y.z]");
process.exit(2);
