import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { createIeltsMcpServer } from "./register";

const server = createIeltsMcpServer();

server.connect(new StdioServerTransport()).catch(() => {
  console.error("IELTS MCP could not start.");
  process.exitCode = 1;
});
