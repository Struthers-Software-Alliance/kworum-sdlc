// Bundle the MCP server and the CLI into single files in bin/, committed so the Claude Code
// plugin works straight from a git checkout (no npm install or build on the user's machine).
// Also writes the version from package.json, its one source, into the bundles and the plugin
// manifest (which Claude Code reads to tell an update). Run with `npm run bundle`; CI fails if
// the committed files are out of date.
import { readFileSync, writeFileSync } from "node:fs";
import { build } from "esbuild";

const { version } = JSON.parse(readFileSync("package.json", "utf8"));

const common = {
  bundle: true,
  platform: "node",
  target: "node22",
  format: "esm",
  // Some dependencies still call require() for Node built-ins.
  banner: { js: 'import { createRequire as __kworumCreateRequire } from "node:module"; const require = __kworumCreateRequire(import.meta.url);' },
  define: { __KWORUM_VERSION__: JSON.stringify(version) },
  minifyWhitespace: true,
  minifySyntax: true,
  legalComments: "external", // third-party license notices go to bin/*.LEGAL.txt
  logLevel: "warning",
};

await build({ ...common, entryPoints: ["packages/mcp-server/src/main.ts"], outfile: "bin/kw-mcp.mjs" });
await build({ ...common, entryPoints: ["packages/cli/src/main.ts"], outfile: "bin/kw.mjs" });

const manifest = ".claude-plugin/plugin.json";
writeFileSync(manifest, readFileSync(manifest, "utf8").replace(/("version":\s*)"[^"]*"/, `$1"${version}"`));
console.log(`bundled bin/kw-mcp.mjs and bin/kw.mjs, version ${version} (also in ${manifest})`);
