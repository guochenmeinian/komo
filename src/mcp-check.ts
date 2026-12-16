import { configuredMcpServers } from "./mcp-config.js";
import { loadMcp } from "./mcp.js";

const name = process.argv[2];
const configured = configuredMcpServers();
const selected = name ? configured.servers.filter((server) => server.name === name) : configured.servers;
if (!selected.length && !configured.errors.length) {
  configured.errors.push(name ? `没有已启用的 MCP 服务：${name}` : "请先通过 KOMO_MCP_CONFIG 指定要检查的 MCP 配置");
}
const mcp = await loadMcp(selected);
try {
  for (const connection of mcp.connections) {
    console.log(`${connection.name} · ${connection.tools.length} 个工具`);
    for (const tool of connection.tools) console.log(`  ${tool.name}`);
  }
  const errors = [...configured.errors, ...mcp.errors];
  for (const error of errors) console.error(error);
  if (errors.length || !selected.length) process.exitCode = 1;
} finally {
  await mcp.close();
}
