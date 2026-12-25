#!/usr/bin/env node
/**
 * 隔离 Pi 宿主上的 pi-subagents 真实路径（不联网、不发模型请求）：
 * - 需要显式 PI_HOST_DIR 指向隔离复制出来的宿主目录（含 @earendil-works/pi-coding-agent，或该包本身），
 *   PI_SUBAGENTS_PKG_DIR 指向已装好依赖的 pi-subagents 包目录；缺任一则 SKIP
 * - 临时 PI_CODING_AGENT_DIR 只登记该包、套件五个角色模板和一个不可达的 provider
 * - 覆盖：RPC 模式加载无 extension_error；/subagents 系列命令已注册；
 *         `/subagents` 的角色选择器列出五个用户角色，三个 reviewer 的 thinking 为 high；进程正常退出
 */
import { spawn } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const hostRoot = process.env.PI_HOST_DIR;
const pkgDir = process.env.PI_SUBAGENTS_PKG_DIR;
if (!hostRoot || !pkgDir) {
  console.log("SKIP: 需显式提供 PI_HOST_DIR（隔离宿主）与 PI_SUBAGENTS_PKG_DIR（含依赖的 pi-subagents 包）");
  process.exit(0);
}
// fileURLToPath：Windows 上 URL.pathname 是 /D:/… 形式，再 join 会得到 D:\D:\… 的无效路径
const root = fileURLToPath(new URL("..", import.meta.url));
const failures = [];
const check = (name, ok, detail = "") => {
  console.log(`   ${ok ? "ok " : "FAIL"} ${name}${ok || !detail ? "" : `：${detail}`}`);
  if (!ok) failures.push(name);
};

const agentDir = mkdtempSync(join(tmpdir(), "pi-subagents-host-"));
const cwd = join(agentDir, "cwd");
mkdirSync(join(agentDir, "agents"), { recursive: true });
mkdirSync(cwd, { recursive: true });
for (const role of ["explore", "general", "consolidation-reviewer", "verification-reviewer", "unslop-reviewer"]) {
  copyFileSync(join(root, "templates/pi/agents", `${role}.md`), join(agentDir, "agents", `${role}.md`));
}
writeFileSync(
  join(agentDir, "settings.json"),
  JSON.stringify({ packages: [pkgDir], retry: { enabled: false, maxRetries: 0 } }),
);
writeFileSync(
  join(agentDir, "models.json"),
  JSON.stringify({
    providers: {
      probe: {
        baseUrl: "http://127.0.0.1:9/v1",
        apiKey: "dummy",
        api: "openai-completions",
        models: [
          {
            id: "probe-model",
            name: "probe",
            reasoning: false,
            input: ["text"],
            cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
            contextWindow: 200000,
            maxTokens: 8192,
          },
        ],
      },
    },
  }),
);

const codingAgentDir = [
  join(hostRoot, "node_modules/@earendil-works/pi-coding-agent"),
  join(hostRoot, "@earendil-works/pi-coding-agent"),
  hostRoot,
].find((dir) => existsSync(join(dir, "package.json")));
const cli = codingAgentDir && JSON.parse(readFileSync(join(codingAgentDir, "package.json"), "utf8")).bin?.pi;
if (!cli) {
  console.error(`FAIL: 在 PI_HOST_DIR=${hostRoot} 下未找到 pi 可执行入口（package.json bin.pi）`);
  process.exit(1);
}

const child = spawn(
  process.execPath,
  [join(codingAgentDir, cli), "--mode", "rpc", "--no-session", "--no-skills", "--no-prompt-templates", "--provider", "probe", "--model", "probe-model"],
  { cwd, env: { ...process.env, PI_CODING_AGENT_DIR: agentDir }, stdio: ["pipe", "pipe", "pipe"] },
);
const records = [];
let stderr = "";
let buffer = "";
child.stderr.on("data", (d) => (stderr += d));
child.stdout.on("data", (d) => {
  buffer += d;
  let i = buffer.indexOf("\n");
  while (i >= 0) {
    const line = buffer.slice(0, i);
    buffer = buffer.slice(i + 1);
    if (!line.trim()) continue;
    try {
      records.push(JSON.parse(line));
    } catch {
      stderr += `\n[非 JSON 输出] ${line.slice(0, 200)}`;
    }
    i = buffer.indexOf("\n");
  }
});
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const waitFor = async (pred, ms) => {
  const until = Date.now() + ms;
  while (Date.now() < until) {
    const hit = records.find(pred);
    if (hit) return hit;
    await sleep(100);
  }
  return undefined;
};
const send = (record) => child.stdin.write(`${JSON.stringify(record)}\n`);

try {
  await waitFor((r) => r.type === "extension_ui_request" || records.length > 0, 20000);
  send({ id: "commands", type: "get_commands" });
  const commands = await waitFor((r) => r.id === "commands" && r.type === "response", 10000);
  const names = (commands?.data?.commands ?? commands?.data ?? []).map((c) => (typeof c === "string" ? c : c.name));
  check("RPC 模式加载 pi-subagents，无 extension_error", !records.some((r) => r.type === "extension_error"), stderr.slice(0, 300));
  check("/subagents 与 /subagents-guide 已注册", names.includes("subagents") && names.includes("subagents-guide"), names.filter((n) => /subagent/.test(n)).join(" "));

  send({ id: "list", type: "prompt", message: "/subagents" });
  const select = await waitFor((r) => r.type === "extension_ui_request" && r.method === "select", 10000);
  const options = select?.options ?? [];
  send({ type: "extension_ui_response", id: select?.id, value: null });
  check("/subagents 弹出角色选择器", Boolean(select), JSON.stringify(records.filter((r) => r.type.startsWith("extension")).slice(-2)).slice(0, 300));
  for (const [role, model] of [
    ["explore", "codex-newapi/gpt-6.1-terra"],
    ["general", "codex-newapi/gpt-6.3-astra"],
    ["consolidation-reviewer", "codex-newapi/gpt-6.3-astra"],
    ["verification-reviewer", "codex-newapi/gpt-6.3-astra"],
    ["unslop-reviewer", "codex-newapi/gpt-6.3-astra"],
  ]) {
    const option = options.find((o) => o.startsWith(`${role} [user]`));
    check(`角色 ${role} 被发现，模型 ${model}`, option?.includes(`· ${model} —`) ?? false, option ?? "未列出");
  }
  check("内置角色也在列（插件默认功能未裁剪）", options.some((o) => o.includes("[builtin]")), String(options.length));

  // 选择器标签只显示模型；thinking 档位要看 /subagents-models 的角色块
  send({ id: "models", type: "prompt", message: "/subagents-models" });
  await waitFor((r) => r.id === "models" && r.type === "response", 10000);
  send({ id: "entries", type: "get_entries" });
  const entries = (await waitFor((r) => r.id === "entries" && r.type === "response", 10000))?.data?.entries ?? [];
  const blocks = new Map();
  const report = entries
    .filter((e) => e.type === "custom_message" && e.customType === "subagent-slash-result")
    .map((e) => e.content ?? "")
    .join("\n");
  for (const block of report.split(/\n(?=[a-z][a-z0-9-]*\n  model:)/)) {
    const name = /^([a-z][a-z0-9-]*)\n/.exec(block)?.[1];
    if (name) {
      blocks.set(name, {
        model: /\n    ([^\n]+)\n  source:/.exec(block)?.[1]?.trim(),
        source: /\n  source: ([^\n]+)/.exec(block)?.[1]?.trim(),
        thinking: /\n  thinking: ([^\n]+)/.exec(block)?.[1]?.trim(),
      });
    }
  }
  const roles = ["explore", "general", "consolidation-reviewer", "verification-reviewer", "unslop-reviewer"];
  check("五个用户角色来自本机角色文件", roles.every((r) => blocks.get(r)?.source === "user agent config"), JSON.stringify([...blocks]));
  check("reviewer 的 thinking 符合模板",
    blocks.get("consolidation-reviewer")?.thinking === "high" &&
    blocks.get("verification-reviewer")?.thinking === "high" &&
    blocks.get("unslop-reviewer")?.thinking === "high",
    JSON.stringify([...blocks]));
  check("verification-reviewer 的模型为 gpt-6.3-astra", blocks.get("verification-reviewer")?.model?.startsWith("codex-newapi/gpt-6.3-astra") ?? false, blocks.get("verification-reviewer")?.model);

  child.stdin.end();
  const code = await Promise.race([new Promise((r) => child.on("exit", r)), sleep(8000).then(() => "timeout")]);
  check("关闭 stdin 后进程正常退出", code === 0 || code === null, `exit=${code} ${stderr.slice(0, 200)}`);
} finally {
  child.kill();
  await sleep(300);
  rmSync(agentDir, { recursive: true, force: true });
}

console.log(failures.length === 0 ? "\nPASS: 隔离宿主 pi-subagents" : `\n${failures.length} FAILURES`);
process.exit(failures.length === 0 ? 0 : 1);
