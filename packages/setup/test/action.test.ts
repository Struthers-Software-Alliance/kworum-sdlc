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
    expect(files).toEqual(["bin/kw.mjs", "bin/kw.mjs", "bin/kw.mjs", "bin/kw.mjs", "bin/kw.mjs", "bin/kw.mjs", "scripts/roadmap-pr.sh"]);
    for (const f of files) expect(existsSync(join(root, f)), f).toBe(true);
  });

  it("uses only options the CLI knows", () => {
    const cli = readFileSync(join(root, "packages/cli/src/main.ts"), "utf8");
    const script = readFileSync(join(root, "scripts/roadmap-pr.sh"), "utf8");
    expect(script).toContain("kw export roadmap --if-configured --json");
    for (const command of ["pr-validate", "sync", "deployed", "gate-check", "nudge"]) expect(cli).toContain(`case "${command}": {`);
    for (const option of ["if-configured", "json", "pr", "environment", "sha", "url"]) expect(cli).toContain(`${option.includes("-") ? `"${option}"` : option}: { type:`);
  });
});
