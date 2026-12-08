/** Carry out a confirmed plan. Every effect goes through injected dependencies (testable). */
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { SdlcError, type HostingProvider } from "@kworum-sdlc/core";
import type { Runtime } from "@kworum-sdlc/runtime";
import { Git } from "./git.js";
import { describeStep, type SetupPlan } from "./plan.js";

export interface ApplyDeps {
  /** Needed when the plan creates a hosted repository. */
  hosting?: HostingProvider;
  /** Builds the SDLC runtime for the repository once its config has been written. */
  runtime: (root: string) => Runtime | Promise<Runtime>;
  log?: (line: string) => void;
}

export interface ApplyResult {
  repoUrl?: string;
  pullRequestUrl?: string;
  initiative?: string;
  labels?: string[];
  warnings: string[];
}

export async function applyPlan(plan: SetupPlan, deps: ApplyDeps): Promise<ApplyResult> {
  const log = deps.log ?? (() => {});
  const git = new Git(plan.root);
  const result: ApplyResult = { warnings: [] };
  let createdCloneUrl: string | undefined;

  for (const step of plan.steps) {
    log(`→ ${describeStep(step)}`);
    switch (step.kind) {
      case "git-init":
        mkdirSync(plan.root, { recursive: true });
        git.run(["init", "-b", step.branch]);
        break;
      case "clone": {
        const url = step.url ?? createdCloneUrl;
        if (!url) throw new Error("No repository URL to clone.");
        const parent = dirname(plan.root);
        mkdirSync(parent, { recursive: true });
        if (!existsSync(plan.root) || readdirSync(plan.root).length === 0) {
          new Git(parent).run(["clone", url, basename(plan.root)]);
        } else {
          // The folder already has files: clone beside it and move the repository metadata in.
          const tmp = mkdtempSync(join(parent, ".kworum-clone-"));
          try {
            new Git(tmp).run(["clone", "--no-checkout", url, "repo"]);
            renameSync(join(tmp, "repo", ".git"), join(plan.root, ".git"));
          } finally {
            rmSync(tmp, { recursive: true, force: true });
          }
        }
        git.run(["symbolic-ref", "HEAD", `refs/heads/${step.branch}`]);
        break;
      }
      case "branch":
        git.run(["switch", "-c", step.name, step.from]);
        break;
      case "write-files":
        for (const f of plan.files) {
          const path = join(plan.root, f.path);
          mkdirSync(dirname(path), { recursive: true });
          if (f.action === "append") {
            const existing = readFileSync(path, "utf8");
            writeFileSync(path, `${existing.replace(/\s*$/, "")}\n\n${f.content}`);
          } else {
            writeFileSync(path, f.content);
          }
        }
        break;
      case "commit":
        git.run(["add", "--", ...plan.files.map((f) => f.path)]);
        git.run(["commit", "-m", step.message]);
        break;
      case "create-remote": {
        if (!deps.hosting) throw new Error("No hosting provider to create the repository with.");
        const repo = await deps.hosting.createRepository({ owner: step.owner, name: step.repo, private: step.private, description: step.description });
        createdCloneUrl = repo.cloneUrl;
        result.repoUrl = repo.webUrl;
        break;
      }
      case "set-origin": {
        const url = step.url ?? createdCloneUrl;
        if (!url) throw new Error("No repository URL for origin.");
        git.run(["remote", "add", "origin", url]);
        break;
      }
      case "push":
        try {
          git.run(["push", "-u", "origin", step.branch]);
        } catch (e) {
          if (!/rejected|fetch first|non-fast-forward/i.test((e as Error).message)) throw e;
          throw new Error(`${(e as Error).message}\norigin already has a branch named ${step.branch} with other commits. For kw adopt, run "git fetch origin" and then kw adopt again: it picks a branch name that is free.`);
        }
        break;
      case "open-pr": {
        const rt = await deps.runtime(plan.root);
        if (!rt.service.repo) throw new Error("No repository provider configured to open the pull request.");
        const pr = await rt.service.repo.openPullRequest({ branch: step.branch, base: step.base, title: step.title, body: step.body, closes: [] });
        result.pullRequestUrl = pr.url ?? pr.display;
        break;
      }
      case "bootstrap-labels": {
        const rt = await deps.runtime(plan.root);
        result.labels = (await rt.service.tracker.bootstrap?.()) ?? [];
        break;
      }
      case "create-initiative": {
        const rt = await deps.runtime(plan.root);
        try {
          const { ref } = await rt.service.create({ type: "initiative", title: step.title, summary: step.summary, references: step.references });
          result.initiative = ref.display;
        } catch (e) {
          // e.g. the person running setup is not a product owner: not fatal.
          if (!(e instanceof SdlcError)) throw e;
          result.warnings.push(`The initiative issue was not created: ${e.reasons.join(" ") || e.message} A product owner can create it with /plan-initiative.`);
        }
        break;
      }
    }
  }
  return result;
}
