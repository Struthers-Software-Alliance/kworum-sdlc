/**
 * kw install: check what Kworum needs on this computer (Node, git, the GitHub CLI signed in and
 * able to read the Kworum releases), then bring the kw CLI and the Claude Code plugin up to the
 * latest release, installing what is missing. Every command goes through a `Runner`, so tests
 * drive it without touching the computer. With `check`, it only reports what it would change.
 */
import { spawnSync } from "node:child_process";
import { mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { KWORUM_VERSION } from "@kworum-sdlc/core";
import type { Check, CheckStatus } from "./doctor.js";
import { KWORUM_ACTION_REPO } from "./render.js";

export interface RunResult {
  code: number;
  stdout: string;
  stderr: string;
}

/** Runs a program and waits for it. A program that is not installed gives a non-zero code. */
export type Runner = (cmd: string, args: readonly string[]) => RunResult;

/** The marketplace and plugin names, from .claude-plugin/marketplace.json and plugin.json. */
export const KWORUM_MARKETPLACE = "kworum-sdlc";
export const KWORUM_PLUGIN = `kw@${KWORUM_MARKETPLACE}`;
/** The oldest Node the CLI and the plugin run on (package.json engines). */
export const MIN_NODE = 22;

export interface InstallOptions {
  /** Only check, and say what an install would change. */
  check?: boolean;
  /** The repository the releases and the plugin come from (default: Kworum's own). */
  source?: string;
  /** Run programs (default: on this computer). */
  run?: Runner;
  /** This kw's version (default: the running one). */
  version?: string;
  /** Node's version (default: the running one). */
  node?: string;
  /** A folder to download the release package into (default: a new temporary folder). */
  downloadDir?: string;
}

/** Run a program on this computer. On Windows through the shell, so `npm.cmd` and the like are found. */
export const systemRunner: Runner = (cmd, args) => {
  const win = process.platform === "win32";
  const r = win
    ? spawnSync([cmd, ...args].map(winQuote).join(" "), { encoding: "utf8", shell: true, windowsHide: true })
    : spawnSync(cmd, [...args], { encoding: "utf8" });
  if (r.error) return { code: 127, stdout: "", stderr: r.error.message };
  return { code: r.status ?? 1, stdout: r.stdout ?? "", stderr: r.stderr ?? "" };
};

function winQuote(a: string): string {
  return /^[\w@%+=:,./\\*-]+$/.test(a) ? a : `"${a.replace(/"/g, '""')}"`;
}

/** Compare two versions by their major, minor and patch numbers ("v0.3.0" and "0.3.0" are equal). */
export function compareVersions(a: string, b: string): number {
  const parts = (v: string) => v.replace(/^v/, "").split(/[.+-]/).slice(0, 3).map((n) => Number.parseInt(n, 10) || 0);
  const [x, y] = [parts(a), parts(b)];
  for (let i = 0; i < 3; i++) if ((x[i] ?? 0) !== (y[i] ?? 0)) return (x[i] ?? 0) - (y[i] ?? 0);
  return 0;
}

const firstLine = (s: string) => s.trim().split(/\r?\n/)[0] ?? "";

export async function install(opts: InstallOptions = {}): Promise<Check[]> {
  const run = opts.run ?? systemRunner;
  const source = opts.source ?? KWORUM_ACTION_REPO;
  const current = opts.version ?? KWORUM_VERSION;
  const checks: Check[] = [];
  const add = (status: CheckStatus, name: string, detail: string, fix?: string) => checks.push({ status, name, detail, ...(fix ? { fix } : {}) });
  const ok = (cmd: string, ...args: string[]) => run(cmd, args).code === 0;

  // Prerequisites
  const node = opts.node ?? process.versions.node;
  if (compareVersions(node, `${MIN_NODE}.0.0`) >= 0) add("ok", "node", `Node ${node}.`);
  else add("fail", "node", `Node ${node} is older than ${MIN_NODE}, which kw and the plugin need.`, `Install Node ${MIN_NODE} or later (https://nodejs.org), then run kw install again.`);

  const git = run("git", ["--version"]);
  if (git.code === 0) add("ok", "git", `${firstLine(git.stdout)}.`);
  else add("fail", "git", "git is not installed: kw and the skills use it for branches and commits.", "Install git (https://git-scm.com/downloads), then run kw install again.");

  let latest: string | null = null;
  if (!ok("gh", "--version")) {
    add("fail", "gh", "The GitHub CLI (gh) is not installed: kw install downloads the releases with it.", "Install it (https://cli.github.com), run gh auth login, then kw install again.");
  } else if (!ok("gh", "auth", "status")) {
    add("fail", "gh", "The GitHub CLI is not signed in.", "Run gh auth login, then kw install again.");
  } else {
    const view = run("gh", ["release", "view", "-R", source, "--json", "tagName"]);
    try {
      latest = view.code === 0 ? (JSON.parse(view.stdout) as { tagName?: string }).tagName ?? null : null;
    } catch {
      latest = null;
    }
    if (latest) add("ok", "release", `The latest release of ${source} is ${latest}.`);
    else
      add(
        "fail",
        "release",
        `Cannot read the releases of ${source}${view.stderr.trim() ? `: ${firstLine(view.stderr)}` : ""}.`,
        `Check that your GitHub account can see ${source} (gh auth status shows which account gh uses), then run kw install again.`,
      );
  }

  // The CLI
  if (!latest) {
    add("warn", "cli", `kw ${current}: not compared with the latest release, which could not be read.`);
  } else if (compareVersions(current, latest) >= 0) {
    add("ok", "cli", compareVersions(current, latest) === 0 ? `kw ${current}, the latest.` : `kw ${current}, newer than the latest release (${latest}); left as it is.`);
  } else if (opts.check) {
    add("warn", "cli", `kw ${current}; ${latest} is out.`, "Run kw install to update it.");
  } else {
    const dir = opts.downloadDir ?? mkdtempSync(join(tmpdir(), "kworum-"));
    try {
      const dl = run("gh", ["release", "download", latest, "-R", source, "-p", "*.tgz", "-D", dir, "--clobber"]);
      const pkg = dl.code === 0 ? readdirSync(dir).find((f) => f.endsWith(".tgz")) : undefined;
      if (!pkg) {
        add("fail", "cli", `Could not download the ${latest} package${dl.stderr.trim() ? `: ${firstLine(dl.stderr)}` : ""}.`, `Download it by hand: gh release download ${latest} -R ${source} -p "*.tgz", then npm install -g ./<the file>.`);
      } else {
        const npm = run("npm", ["install", "-g", join(dir, pkg)]);
        if (npm.code === 0) add("ok", "cli", `kw updated from ${current} to ${latest}.`);
        else
          add(
            "fail",
            "cli",
            `npm could not install the ${latest} package${npm.stderr.trim() ? `: ${firstLine(npm.stderr)}` : ""}.`,
            "If npm needs administrator rights for global packages, run kw install from an administrator terminal (or with sudo), or set an npm prefix you can write to.",
          );
      }
    } finally {
      if (!opts.downloadDir) rmSync(dir, { recursive: true, force: true });
    }
  }

  // The Claude Code plugin
  if (!ok("claude", "--version")) {
    add("warn", "plugin", "Claude Code is not installed, so the plugin cannot be.", "Install Claude Code (https://claude.com/claude-code), then run kw install again.");
    return checks;
  }
  const json = <T>(r: RunResult): T | null => {
    try {
      return r.code === 0 ? (JSON.parse(r.stdout) as T) : null;
    } catch {
      return null;
    }
  };
  const markets = json<{ name: string }[]>(run("claude", ["plugin", "marketplace", "list", "--json"]));
  const plugins = json<{ id: string; version?: string; enabled?: boolean }[]>(run("claude", ["plugin", "list", "--json"]));
  if (!markets || !plugins) {
    add("fail", "plugin", "Claude Code did not list its plugins (claude plugin list --json).", `Update Claude Code (claude update), or install the plugin from Claude Code: /plugin marketplace add ${source}, then /plugin install ${KWORUM_PLUGIN}.`);
    return checks;
  }
  const hasMarket = markets.some((m) => m.name === KWORUM_MARKETPLACE);
  const plugin = plugins.find((p) => p.id === KWORUM_PLUGIN);
  const behind = !!plugin && !!latest && !!plugin.version && compareVersions(plugin.version, latest) < 0;
  const restart = "Restart Claude Code (or open a new session) to load it.";

  if (opts.check) {
    if (!plugin) add("warn", "plugin", `The ${KWORUM_PLUGIN} plugin is not installed.`, "Run kw install to install it.");
    else if (behind) add("warn", "plugin", `The plugin is ${plugin.version}; ${latest} is out.`, "Run kw install to update it.");
    else add("ok", "plugin", `The plugin is installed${plugin.version ? ` (${plugin.version})` : ""}.`);
  } else {
    const step = (args: string[], what: string): boolean => {
      const r = run("claude", args);
      if (r.code === 0) return true;
      add("fail", "plugin", `Could not ${what}${r.stderr.trim() ? `: ${firstLine(r.stderr)}` : ""}.`, `Run it yourself to see why: claude ${args.join(" ")}`);
      return false;
    };
    const market = hasMarket ? step(["plugin", "marketplace", "update", KWORUM_MARKETPLACE], "update the marketplace") : step(["plugin", "marketplace", "add", source], `add the ${source} marketplace`);
    if (market) {
      if (!plugin) {
        if (step(["plugin", "install", KWORUM_PLUGIN], `install ${KWORUM_PLUGIN}`)) add("ok", "plugin", `Installed ${KWORUM_PLUGIN}.`, restart);
      } else if (behind) {
        if (step(["plugin", "update", KWORUM_PLUGIN], `update ${KWORUM_PLUGIN}`)) add("ok", "plugin", `Updated the plugin from ${plugin.version} to ${latest}.`, restart);
      } else {
        add("ok", "plugin", `The plugin is installed${plugin.version ? ` (${plugin.version})` : ""}.`);
      }
    }
  }
  if (plugin && plugin.enabled === false) add("warn", "plugin", "The plugin is installed but turned off.", `Run claude plugin enable ${KWORUM_PLUGIN}.`);
  return checks;
}
