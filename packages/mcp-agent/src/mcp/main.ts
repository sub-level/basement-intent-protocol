import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { loadMcpServerConfig, redactRpcUrl } from "./config";
import { createBasementMcpServer, createToolDeps, secretsFromConfig } from "./server";

/**
 * stdio entry point. stdout carries only MCP JSON-RPC, so every log line goes to stderr, and no
 * log line includes the CoinGecko key or the full RPC URL.
 */
async function main(): Promise<void> {
  const config = loadMcpServerConfig();
  const deps = createToolDeps(config);
  const server = createBasementMcpServer(deps, secretsFromConfig(config));
  await server.connect(new StdioServerTransport());
  console.error(
    `basement-intent-protocol MCP server on stdio: cluster=${config.cluster} rpc_host=${redactRpcUrl(config.rpcUrl)} program=${deps.program.programId.toBase58()}`
  );
}

main().catch((err) => {
  console.error(`basement-intent-protocol MCP server failed to start: ${err instanceof Error ? err.message : String(err)}`);
  process.exit(1);
});
