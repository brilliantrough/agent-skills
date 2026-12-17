#!/usr/bin/env node
/**
 * pi-subagents 角色模板与残留守卫（零宿主依赖）：
 * - templates/pi/agents/*.md 的 frontmatter 符合 pi-subagents 契约：name/description/tools/model 齐全，
 *   thinking 用 Pi 档位名（不再是旧插件的 effort），advertise: true 让父模型看到角色，
 *   tools 只用 Pi 内置工具名，两个 reviewer 不含 edit/write；explore/general 另可用套件 agent-bus 扩展的 agent_list/agent_send/agent_wait（子代理进程同样加载套件扩展）
 * - 套件资产内不再出现旧子代理插件及其工具名（docs/ 历史记录除外；旧包名只允许留在仍执行迁移的 pi-setup.sh、verify-subagents.sh 及两个回归夹具）
 * 扫描范围 = git 索引里的文件 + .git/info/exclude 管理的本仓私有资料（AGENTS.md、.agents/、.opencode/）。
 */
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { join, resolve } from "node:path";

const root = resolve(".");
const failures = [];
const check = (name, ok, detail = "") => {
  console.log(`   ${ok ? "ok " : "FAIL"} ${name}${ok || !detail ? "" : `：${detail}`}`);
  if (!ok) failures.push(name);
};

// ---- 角色模板 frontmatter ----
const TOOLS = ["read", "bash", "edit", "write", "grep", "find", "ls"];
const AGENT_BUS_TOOLS = ["agent_list", "agent_send", "agent_wait"]; // 仅 explore/general：reviewer 不收发 agent 间消息
const THINKING = ["off", "minimal", "low", "medium", "high", "xhigh", "max"];
const ROLES = ["explore", "general", "consolidation-reviewer", "verification-reviewer"];
const frontmatter = (text) => {
  const out = {};
  for (const line of (/^---\n([\s\S]*?)\n---\n/.exec(text)?.[1] ?? "").split("\n")) {
    const m = /^([A-Za-z]+):\s*(.*)$/.exec(line);
    if (m) out[m[1]] = m[2].trim();
  }
  return out;
};
for (const role of ROLES) {
  const file = `templates/pi/agents/${role}.md`;
  const fm = existsSync(file) ? frontmatter(readFileSync(file, "utf8")) : {};
  check(`${file}: 存在且 frontmatter 可解析`, existsSync(file) && Object.keys(fm).length > 0);
  check(`${file}: name 与文件名一致`, fm.name === role, String(fm.name));
  check(`${file}: description 非空`, Boolean(fm.description));
  check(`${file}: model 为 provider/id`, /^[a-z0-9-]+\/[a-z0-9.-]+$/.test(fm.model ?? ""), String(fm.model));
  check(`${file}: advertise: true`, fm.advertise === "true", String(fm.advertise));
  check(`${file}: 无旧插件字段 effort`, !("effort" in fm));
  check(`${file}: thinking 为 Pi 档位名`, !("thinking" in fm) || THINKING.includes(fm.thinking), String(fm.thinking));
  const tools = (fm.tools ?? "").split(/[,\s]+/).filter(Boolean);
  const allowed = [...TOOLS, ...(role === "explore" || role === "general" ? AGENT_BUS_TOOLS : [])];
  check(`${file}: tools 只用 Pi 内置工具${allowed.length > TOOLS.length ? "与套件 agent-bus 工具" : ""}`, tools.length > 0 && tools.every((t) => allowed.includes(t)), tools.join(","));
  if (role.endsWith("reviewer")) {
    const expectedThinking = role === "verification-reviewer" ? "high" : "max";
    check(`${file}: reviewer 只读，不含 edit/write`, !tools.includes("edit") && !tools.includes("write"));
    check(`${file}: reviewer 固定 thinking: ${expectedThinking}`, fm.thinking === expectedThinking, String(fm.thinking));
  }
}

// ---- 旧插件残留（拼出模式，避免本文件自命中）----
const P = ["j0" + "k3r", "subagent_" + "run", "subagent_" + "list_agents", "subagent_" + "status", "subagent_" + "result"];
const P2 = ["subagent_" + "cancel", "subagent_" + "send_message", "subagent_" + "continue", "subagents-" + "history", "PI_SUBAGENTS_" + "HISTORY"];
const RESIDUE = new RegExp([...P, ...P2].join("|"));
// 旧包名只允许出现在仍执行迁移的四处（含迁移段的两个回归夹具，随 deprecated 段一起退役）；工具名等其它残留任何文件都不许有
const MIGRATION_FILES = new Set(["pi-setup.sh", "scripts/verify-subagents.sh", "tests/setup-preflight.py", "tests/pi-setup-subagents-migration.sh"]);
const OLD_PACKAGE = new RegExp(P[0], "g");
const BINARY = /\.(png|jpe?g|gif|webp|bmp|ico|pdf|zip|gz|woff2?|ttf|sqlite|lock)$/;
const EXTRA_DIRS = ["AGENTS.md", "NOTES.local.md", ".agents", ".opencode"];
let files;
try {
  files = execFileSync("git", ["ls-files", "-z", "--cached"], { cwd: root, encoding: "utf8", maxBuffer: 64 << 20 })
    .split("\0")
    .filter(Boolean)
    .filter((f) => !f.startsWith("docs/"));
} catch (error) {
  console.error(`FAIL: 无法列出 git 索引：${error.message}`);
  process.exit(1);
}
// exclude 管理的目录不带 .gitignore，用文件系统遍历
for (const extra of EXTRA_DIRS) {
  const abs = join(root, extra);
  if (!existsSync(abs)) continue;
  if (statSync(abs).isFile()) {
    if (!files.includes(extra)) files.push(extra);
    continue;
  }
  const stack = [extra];
  while (stack.length) {
    const rel = stack.pop();
    for (const name of readdirSync(join(root, rel))) {
      const child = `${rel}/${name}`;
      const st = statSync(join(root, child));
      if (st.isDirectory()) {
        stack.push(child);
      } else if (st.size <= 2 << 20 && !BINARY.test(name)) {
        files.push(child);
      }
    }
  }
}
const hits = [];
for (const rel of new Set(files)) {
  const abs = join(root, rel);
  if (!existsSync(abs) || statSync(abs).size > 8 << 20 || BINARY.test(rel) || rel === "tests/pi-subagents-agents.mjs") continue;
  readFileSync(abs, "utf8").split("\n").forEach((line, i) => {
    if (RESIDUE.test(line) && !(MIGRATION_FILES.has(rel) && OLD_PACKAGE.test(line) && !RESIDUE.test(line.replace(OLD_PACKAGE, "")))) {
      hits.push(`${rel}:${i + 1}`);
    }
  });
}
check("套件资产无旧子代理插件残留", hits.length === 0, hits.slice(0, 12).join(" "));

console.log(failures.length === 0 ? "\nPASS: pi-subagents 角色模板与残留守卫" : `\n${failures.length} FAILURES`);
process.exit(failures.length === 0 ? 0 : 1);
