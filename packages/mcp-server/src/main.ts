#!/usr/bin/env node
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { loadRuntime, type Runtime } from "@kworum-sdlc/runtime";
import { createSdlcMcpServer } from "./index.js";

// Built lazily so the server starts (and can explain the problem) even before a repo is onboarded;
// a failure is not kept, so the next call tries again once the problem is fixed.
let runtime: Promise<Runtime> | null = null;
const server = createSdlcMcpServer(
  () =>
    (runtime ??= loadRuntime().catch((e: unknown) => {
      runtime = null;
      throw e;
    })),
);

await server.connect(new StdioServerTransport());
