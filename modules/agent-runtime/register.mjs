import { spawnSync } from "node:child_process";
import { existsSync, readFileSync, realpathSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { hostCommand } from "../../agent-runtime/paths.mjs";

const [script, selected, node] = process.argv.slice(2);
const name = "agent_runtime";
const home = homedir();

function cli(command, ...args) {
  const [bin, argv] = hostCommand(command, args);
  const result = spawnSync(bin, argv, { encoding: "utf8", windowsHide: true });
  if (result.error || result.status !== 0) throw new Error(`${command} mcp ${args[1]} 失败，请检查客户端和配置`);
  return result.stdout;
}

for (const host of selected.split(",")) {
  if (host !== "codex" && host !== "claude") continue;
  const args = [script, host];
  let existing;
  if (host === "codex") {
    existing = JSON.parse(cli(host, "mcp", "list", "--json")).find(entry => entry.name === name)?.transport;
  } else {
    const path = join(process.env.CLAUDE_CONFIG_DIR || home, ".claude.json");
    if (existsSync(path)) existing = JSON.parse(readFileSync(path, "utf8")).mcpServers?.[name];
  }
  if (existing !== undefined) {
    if (!existing?.command || !existsSync(existing.command) || realpathSync(existing.command) !== realpathSync(node) ||
        JSON.stringify(existing.args) !== JSON.stringify(args)) {
      throw new Error(`${host}: 保留已有 ${name}，请核对同名 MCP 配置`);
    }
    console.log(`unchanged: ${host} ${name}`);
    continue;
  }
  const scope = host === "claude" ? ["--scope", "user"] : [];
  cli(host, "mcp", "add", ...scope, name, "--", node, ...args);
  console.log(`${host}: 已注册 ${name}`);
}
