/**
 * kw install: the prerequisites, then the CLI and the Claude Code plugin brought up to the latest
 * release. A fake runner stands in for git, gh, npm and claude, and records what was run.
 */
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { KWORUM_ACTION_REPO, KWORUM_PLUGIN, compareVersions, formatChecks, install, type Check, type RunResult, type Runner } from "@kworum-sdlc/setup";

const done = (stdout = ""): RunResult => ({ code: 0, stdout, stderr: "" });
const failed = (stderr: string): RunResult => ({ code: 1, stdout: "", stderr });

interface Machine {
  gh?: "missing" | "signed-out" | "no-access";
  claude?: "missing";
  latest?: string;
  plugin?: { version: string; enabled?: boolean } | null;
  marketplace?: boolean;
  npm?: RunResult;
}

/** A computer with these programs; `calls` lists every command run, as typed. */
function machine(m: Machine = {}): { run: Runner; calls: string[] } {
  const calls: string[] = [];
  const run: Runner = (cmd, args) => {
    const line = [cmd, ...args].join(" ");
    calls.push(line);
    if (cmd === "git") return done("git version 2.47.0");
    if (cmd === "gh") {
      if (m.gh === "missing") return failed("'gh' is not recognized as an internal or external command");
      if (line === "gh auth status") return m.gh === "signed-out" ? failed("You are not logged into any GitHub hosts.") : done();
      if (args[0] === "release" && args[1] === "view") return m.gh === "no-access" ? failed("HTTP 404: Not Found") : done(JSON.stringify({ tagName: m.latest ?? "v0.4.0" }));
      if (args[0] === "release" && args[1] === "download") {
        const dir = args[args.indexOf("-D") + 1]!;
        writeFileSync(join(dir, "kworum-sdlc-0.4.0.tgz"), "");
        return done();
      }
      return done();
    }
    if (cmd === "npm") return m.npm ?? done();
    if (cmd === "claude") {
      if (m.claude === "missing") return failed("'claude' is not recognized as an internal or external command");
      if (line === "claude plugin marketplace list --json") return done(JSON.stringify(m.marketplace === false ? [] : [{ name: "kworum-sdlc", repo: KWORUM_ACTION_REPO }]));
      if (line === "claude plugin list --json") return done(JSON.stringify(m.plugin ? [{ id: KWORUM_PLUGIN, ...m.plugin }] : []));
      return done();
    }
    return failed(`unknown ${cmd}`);
  };
  return { run, calls };
}

const named = (checks: Check[], name: string) => checks.filter((c) => c.name === name);
const changes = (calls: string[]) => calls.filter((c) => / (download|install|add|update)\b/.test(c) && !c.startsWith("gh release view"));

describe("kw install", () => {
  it("compares versions by number", () => {
    expect(compareVersions("v0.10.0", "0.9.9")).toBeGreaterThan(0);
    expect(compareVersions("0.3.0", "v0.3.0")).toBe(0);
    expect(compareVersions("0.3.0", "0.4.0")).toBeLessThan(0);
  });

  it("changes nothing when everything is up to date", async () => {
    const { run, calls } = machine({ latest: "v0.4.0", plugin: { version: "0.4.0", enabled: true } });
    const checks = await install({ run, version: "0.4.0", node: "22.12.0", downloadDir: mkdtempSync(join(tmpdir(), "kw-install-")) });
    expect(checks.filter((c) => c.status !== "ok")).toEqual([]);
    expect(checks.map((c) => c.name)).toEqual(["node", "git", "release", "cli", "plugin"]);
    expect(named(checks, "cli")[0]!.detail).toBe("kw 0.4.0, the latest.");
    // Only the marketplace is refreshed.
    expect(changes(calls)).toEqual(["claude plugin marketplace update kworum-sdlc"]);
    expect(formatChecks(checks)).toContain("All good.");
  });

  it("installs the latest CLI and the plugin on a first run", async () => {
    const { run, calls } = machine({ latest: "v0.4.0", plugin: null, marketplace: false });
    const dir = mkdtempSync(join(tmpdir(), "kw-install-"));
    const checks = await install({ run, version: "0.3.0", node: "22.12.0", downloadDir: dir });
    expect(changes(calls)).toEqual([
      `gh release download v0.4.0 -R ${KWORUM_ACTION_REPO} -p *.tgz -D ${dir} --clobber`,
      `npm install -g ${join(dir, "kworum-sdlc-0.4.0.tgz")}`,
      `claude plugin marketplace add ${KWORUM_ACTION_REPO}`,
      `claude plugin install ${KWORUM_PLUGIN}`,
    ]);
    expect(named(checks, "cli")[0]).toMatchObject({ status: "ok", detail: "kw updated from 0.3.0 to v0.4.0." });
    expect(named(checks, "plugin")[0]).toMatchObject({ status: "ok", detail: `Installed ${KWORUM_PLUGIN}.`, fix: "Restart Claude Code (or open a new session) to load it." });
  });

  it("updates an older plugin, and says when it is turned off", async () => {
    const { run, calls } = machine({ latest: "v0.4.0", plugin: { version: "0.2.1", enabled: false } });
    const checks = await install({ run, version: "0.4.0", node: "24.1.0", downloadDir: mkdtempSync(join(tmpdir(), "kw-install-")) });
    expect(changes(calls)).toEqual(["claude plugin marketplace update kworum-sdlc", `claude plugin update ${KWORUM_PLUGIN}`]);
    expect(named(checks, "plugin").map((c) => [c.status, c.detail, c.fix])).toEqual([
      ["ok", "Updated the plugin from 0.2.1 to v0.4.0.", "Restart Claude Code (or open a new session) to load it."],
      ["warn", "The plugin is installed but turned off.", `Run claude plugin enable ${KWORUM_PLUGIN}.`],
    ]);
  });

  it("with --check, only says what it would change", async () => {
    const { run, calls } = machine({ latest: "v0.4.0", plugin: null });
    const checks = await install({ run, check: true, version: "0.3.0", node: "22.12.0" });
    expect(changes(calls)).toEqual([]);
    expect(checks.filter((c) => c.status === "warn").map((c) => [c.name, c.detail, c.fix])).toEqual([
      ["cli", "kw 0.3.0; v0.4.0 is out.", "Run kw install to update it."],
      ["plugin", `The ${KWORUM_PLUGIN} plugin is not installed.`, "Run kw install to install it."],
    ]);
  });

  it("says how to put each missing prerequisite right", async () => {
    const old = await install({ run: machine({ gh: "missing" }).run, version: "0.3.0", node: "20.11.0" });
    expect(old.filter((c) => c.status === "fail").map((c) => [c.name, c.detail, c.fix])).toEqual([
      ["node", "Node 20.11.0 is older than 22, which kw and the plugin need.", "Install Node 22 or later (https://nodejs.org), then run kw install again."],
      ["gh", "The GitHub CLI (gh) is not installed: kw install downloads the releases with it.", "Install it (https://cli.github.com), run gh auth login, then kw install again."],
    ]);
    expect(named(old, "cli")[0]).toMatchObject({ status: "warn", detail: "kw 0.3.0: not compared with the latest release, which could not be read." });

    const signedOut = await install({ run: machine({ gh: "signed-out" }).run, node: "22.12.0" });
    expect(named(signedOut, "gh")[0]).toMatchObject({ status: "fail", fix: "Run gh auth login, then kw install again." });

    const noAccess = await install({ run: machine({ gh: "no-access" }).run, node: "22.12.0", source: "acme/kworum-mirror" });
    expect(named(noAccess, "release")[0]).toMatchObject({
      status: "fail",
      detail: "Cannot read the releases of acme/kworum-mirror: HTTP 404: Not Found.",
      fix: "Check that your GitHub account can see acme/kworum-mirror (gh auth status shows which account gh uses), then run kw install again.",
    });
  });

  it("leaves the plugin to Claude Code's installer when Claude Code is missing, and says why npm failed", async () => {
    const { run } = machine({ claude: "missing", npm: failed("npm ERR! code EACCES\nnpm ERR! permission denied") });
    const checks = await install({ run, version: "0.3.0", node: "22.12.0", downloadDir: mkdtempSync(join(tmpdir(), "kw-install-")) });
    expect(named(checks, "cli")[0]).toMatchObject({ status: "fail", detail: "npm could not install the v0.4.0 package: npm ERR! code EACCES." });
    expect(named(checks, "plugin")[0]).toMatchObject({
      status: "warn",
      detail: "Claude Code is not installed, so the plugin cannot be.",
      fix: "Install Claude Code (https://claude.com/claude-code), then run kw install again.",
    });
  });
});
