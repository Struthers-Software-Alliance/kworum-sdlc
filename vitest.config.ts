import { defineConfig } from "vitest/config";
import { fileURLToPath } from "node:url";

const pkg = (name: string) => fileURLToPath(new URL(`./packages/${name}/src/index.ts`, import.meta.url));

export default defineConfig({
  resolve: {
    alias: {
      "@kworum-sdlc/core": pkg("core"),
      "@kworum-sdlc/provider-memory": pkg("provider-memory"),
      "@kworum-sdlc/provider-github": pkg("provider-github"),
      "@kworum-sdlc/conformance": pkg("conformance"),
      "@kworum-sdlc/runtime": pkg("runtime"),
      "@kworum-sdlc/setup": pkg("setup"),
      "@kworum-sdlc/mcp-server": pkg("mcp-server"),
    },
  },
  test: {
    include: ["packages/*/test/**/*.test.ts"],
    // The setup tests run real git commands, which are slow on Windows under a parallel run.
    testTimeout: 20_000,
  },
});
