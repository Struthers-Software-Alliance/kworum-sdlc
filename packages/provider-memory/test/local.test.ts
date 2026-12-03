/** Local use of the memory provider next to a real checkout (filesRoot). */
import { execFileSync } from "node:child_process";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { MemoryProvider } from "@kworum-sdlc/provider-memory";

function checkout(): string {
  const root = mkdtempSync(join(tmpdir(), "sdlc-mem-"));
  const git = (...args: string[]) => execFileSync("git", args, { cwd: root, stdio: "ignore" });
  git("init", "-q", "-b", "main");
  writeFileSync(join(root, "README.md"), "x\n");
  git("add", "README.md");
  git("-c", "user.name=alice", "-c", "user.email=alice@example.com", "commit", "-q", "-m", "init");
  git("branch", "feature/issue-1-csv-export");
  return root;
}

describe("memory provider with a local checkout", () => {
  it("opens a pull request for a branch that exists only in the checkout", async () => {
    const mem = new MemoryProvider({ filesRoot: checkout() });
    const pr = await mem.openPullRequest({ branch: "feature/issue-1-csv-export", title: "#1: CSV export", body: "b", closes: [] });
    expect(pr.display).toBe("!1");
    await expect(mem.openPullRequest({ branch: "feature/issue-2-nope", title: "#2: nope", body: "b", closes: [] })).rejects.toThrow(
      "No branch feature/issue-2-nope",
    );
  });

  it("without a checkout, knows only the branches it created", async () => {
    const mem = new MemoryProvider();
    await expect(mem.openPullRequest({ branch: "feature/issue-1-csv-export", title: "#1: CSV export", body: "b", closes: [] })).rejects.toThrow(
      "No branch",
    );
  });
});
