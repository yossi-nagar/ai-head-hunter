#!/usr/bin/env node
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { createServer } from "./server.js";

// stdio transport: Claude Desktop / Claude Code start this process and talk to it over stdin/stdout.
// Never console.log here — stdout is the protocol channel. Use console.error for logs.
const server = createServer();
await server.connect(new StdioServerTransport());
console.error("ai-head-hunter MCP server running on stdio");
