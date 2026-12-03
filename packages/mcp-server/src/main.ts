#!/usr/bin/env node
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { createRuntime, type Runtime } from "@kworum-sdlc/runtime";
import { createSdlcMcpServer } from "./index.js";

// Built lazily so the server starts (and can explain the problem) even before a repo is onboarded.
let runtime: Runtime | null = null;
const server = createSdlcMcpServer(() => (runtime ??= createRuntime()));

await server.connect(new StdioServerTransport());
