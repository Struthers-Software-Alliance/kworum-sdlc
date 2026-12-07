/** The GitHub Action the generated workflow uses (action.yml at the repository root). */
import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { parse as parseYaml } from "yaml";

const root = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "..");

describe("action.yml", () => {
  const action = parseYaml(readFileSync(join(root, "action.yml"), "utf8"));

  it("is a composite action whose steps run files that exist", () => {
    expect(action.runs.using).toBe("composite");
    const runs: string[] = action.runs.steps.flatMap((s: { run?: string }) => (s.run ? [s.run] : []));
    const files = runs.flatMap((r) => [...r.matchAll(/\$GITHUB_ACTION_PATH\/([\w./-]+)/g)].map((m) => m[1]!));
    expect(files).toEqual([...Array(10).fill("bin/kw.mjs"), "scripts/roadmap-pr.sh", "scripts/dashboard.sh", "bin/kw.mjs"]);
    for (const f of files) expect(existsSync(join(root, f)), f).toBe(true);
  });

  it("uses only options the CLI knows", () => {
    const cli = readFileSync(join(root, "packages/cli/src/main.ts"), "utf8");
    const script = readFileSync(join(root, "scripts/roadmap-pr.sh"), "utf8");
    expect(script).toContain("kw export roadmap --if-configured --json");
    const dashboard = readFileSync(join(root, "scripts/dashboard.sh"), "utf8");
    expect(dashboard).toContain("kw export dashboard --if-configured --json");
    expect(dashboard).toContain("kw dashboard >>");
    expect(cli).toContain('if (args[0] === "dashboard") {');
    for (const command of ["command", "pr-validate", "sync", "deployed", "gate-check", "triage", "tagged", "nudge", "digest", "dashboard", "project"]) expect(cli).toContain(`case "${command}": {`);
    for (const option of ["if-configured", "json", "pr", "environment", "sha", "url", "by", "all", "tag"]) expect(cli).toContain(`${option.includes("-") ? `"${option}"` : option}: { type:`);
  });

  it("runs a comment command as its author, with the comment kept out of the script", () => {
    const step = action.runs.steps.find((s: { name?: string }) => s.name === "Comment command");
    expect(step.if).toContain("github.event_name == 'issue_comment'");
    expect(step.if).toContain("github.event.comment.user.type != 'Bot'");
    expect(step.env).toMatchObject({ AUTHOR: "${{ github.event.comment.user.login }}", BODY: "${{ github.event.comment.body }}" });
    expect(step.run).not.toContain("github.event");
    expect(step.run).toContain('command "$ISSUE" --by "$AUTHOR"');
    // the sweep's steps never run for a comment
    for (const name of ["Sync merged pull requests", "Propose roadmap progress"]) {
      expect(action.runs.steps.find((s: { name?: string }) => s.name === name).if, name).toContain("github.event_name != 'issue_comment'");
    }
  });

  it("releases by a pushed tag, with the tag kept out of the script", () => {
    const step = action.runs.steps.find((s: { name?: string }) => s.name === "Release by tag");
    expect(step.if).toContain("(github.event_name == 'push' || github.event_name == 'release') && startsWith(github.ref, 'refs/tags/')");
    expect(step.env).toMatchObject({ TAG: "${{ github.ref_name }}", SHA: "${{ github.sha }}" });
    expect(step.run).toBe('node "$GITHUB_ACTION_PATH/bin/kw.mjs" tagged --tag "$TAG" --sha "$SHA"');
    expect(action.inputs.releases.default).toBe("true");
  });

  it("triages an issue when it is opened, and sweeps for missed ones on a schedule", () => {
    const step = action.runs.steps.find((s: { name?: string }) => s.name === "Triage incoming issues");
    expect(step.if).toContain("github.event.action == 'opened'");
    expect(step.if).toContain("github.event_name == 'schedule'");
    expect(step.env.ISSUE).toContain("github.event.issue.number");
    expect(step.run).toBe('node "$GITHUB_ACTION_PATH/bin/kw.mjs" triage ${ISSUE:+"$ISSUE"}');
    expect(action.inputs.triage.default).toBe("true");
  });

  it("posts the digest and publishes the dashboard on the daily sweep, with the webhook kept a secret", () => {
    const step = (name: string) => action.runs.steps.find((s: { name?: string }) => s.name === name);
    for (const name of ["Digest", "Publish the dashboard"]) {
      expect(step(name).if, name).toContain("github.event_name == 'schedule' || github.event_name == 'workflow_dispatch'");
    }
    expect(step("Digest").env.KWORUM_DIGEST_WEBHOOK).toBe("${{ inputs.digest-webhook }}");
    expect(step("Digest").run).not.toContain("KWORUM_DIGEST_WEBHOOK");
    expect(step("Digest").run).toContain('digest | tee -a "$GITHUB_STEP_SUMMARY"');
    expect(action.inputs["digest-webhook"].default).toBe("");
    expect(action.inputs.digest.default).toBe("true");
    expect(action.inputs.dashboard.default).toBe("true");
  });

  it("syncs the project board with its own token, one issue on an issue event and every item otherwise", () => {
    const step = action.runs.steps.find((s: { name?: string }) => s.name === "Sync the project board");
    expect(step.env.KWORUM_PROJECT_TOKEN).toBe("${{ inputs.project-token }}");
    expect(step.env.ISSUE).toContain("github.event_name == 'issues' || github.event_name == 'issue_comment'");
    expect(step.run).toBe('node "$GITHUB_ACTION_PATH/bin/kw.mjs" project sync --if-configured ${ISSUE:+"$ISSUE"}');
    expect(step.if).toContain("github.event_name != 'pull_request_review'");
    expect(action.inputs["project-token"].default).toBe("");
    expect(action.inputs.project.default).toBe("true");
  });
});
