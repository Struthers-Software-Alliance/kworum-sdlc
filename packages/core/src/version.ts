/**
 * The Kworum SDLC version: the CLI, the MCP server, the plugin and the GitHub Action are released
 * together under it, as the tag v<version> (docs/releasing.md). Its one source is the `version`
 * in the repository's root package.json. The bundles in bin/ have it built in
 * (scripts/bundle.mjs); run from source or a tsc build, it is read from that file.
 */
import { readFileSync } from "node:fs";

declare const __KWORUM_VERSION__: string | undefined;

export const KWORUM_VERSION: string =
  typeof __KWORUM_VERSION__ === "string"
    ? __KWORUM_VERSION__
    : // packages/core/src or packages/core/dist, three folders below the root
      (JSON.parse(readFileSync(new URL("../../../package.json", import.meta.url), "utf8")) as { version: string }).version;
