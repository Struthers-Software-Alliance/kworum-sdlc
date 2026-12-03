// Bundle the MCP server and the CLI into single files in bin/, committed so the Claude Code
// plugin works straight from a git checkout (no npm install or build on the user's machine).
// Run with `npm run bundle`; CI fails if the committed files are out of date.
import { build } from "esbuild";

const common = {
  bundle: true,
  platform: "node",
  target: "node22",
  format: "esm",
  // Some dependencies still call require() for Node built-ins.
  banner: { js: 'import { createRequire as __kworumCreateRequire } from "node:module"; const require = __kworumCreateRequire(import.meta.url);' },
  minifyWhitespace: true,
  minifySyntax: true,
  legalComments: "external", // third-party license notices go to bin/*.LEGAL.txt
  logLevel: "warning",
};

await build({ ...common, entryPoints: ["packages/mcp-server/src/main.ts"], outfile: "bin/kworum-mcp.mjs" });
await build({ ...common, entryPoints: ["packages/cli/src/main.ts"], outfile: "bin/kworum.mjs" });
console.log("bundled bin/kworum-mcp.mjs and bin/kworum.mjs");
