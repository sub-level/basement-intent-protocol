#!/usr/bin/env node
"use strict";
// Runs the TypeScript MCP server over stdio. Workspace packages ship TypeScript sources, so tsx
// compiles them in-process; it writes nothing to stdout, which stays reserved for MCP messages.
require("tsx/cjs/api").register();
require("../src/mcp/main.ts");
