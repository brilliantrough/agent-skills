#!/usr/bin/env node
/**
 * 隔离 Pi 宿主上的 agent 间通信真实路径（不联网、不发真实模型请求）：
 * - 需要显式 PI_HOST_DIR（隔离宿主，含 @earendil-works/pi-coding-agent）、PI_INTERCOM_PKG_DIR、PI_SUBAGENTS_PKG_DIR；缺任一 SKIP
 * - 临时 PI_CODING_AGENT_DIR 登记两个包与一个指向本进程 mock 的 provider；mock 按 model id 脚本化输出工具调用
 * - 两个 RPC 会话共用一个 agent dir（同一个 pi-intercom broker）。覆盖：
 *   P1 两个主会话仅显式全域列表互见；默认按父子关系列树
 *   P2 忙时投递：B 正在跑 `sleep 3` 时 A 发消息，B 的下一次模型请求里，消息头出现在该工具结果之后；queue 模式等 B 空闲后才送达
 *   契约：消息头形如 `[agent-message] from <title> (<id>, <role>) → <to>` + `Message-Id:`；RPC 下以用户消息注入（T3 可见），TUI 下为 custom 消息
 *   P3 后台子代理：A 经 pi-subagents 起一个子代理后，broker 上出现第三个会话，带 run id、role subagent:explore 与 parent
 *   P4 守卫：自发拒绝；未知目标不附跨树名单；同一发送者第 11 条被限频；回复链第 7 跳被拒
 */
import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const [hostRoot, intercomDir, subagentsDir] = [process.env.PI_HOST_DIR, process.env.PI_INTERCOM_PKG_DIR, process.env.PI_SUBAGENTS_PKG_DIR];
if (!hostRoot || !intercomDir || !subagentsDir) {
  console.log("SKIP: 需显式提供 PI_HOST_DIR、PI_INTERCOM_PKG_DIR、PI_SUBAGENTS_PKG_DIR");
  process.exit(0);
}
const root = fileURLToPath(new URL("..", import.meta.url));
const failures = [];
const check = (name, ok, detail = "") => {
  console.log(`   ${ok ? "ok " : "FAIL"} ${name}${ok || !detail ? "" : `：${detail}`}`);
  if (!ok) failures.push(name);
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const t0 = Date.now();
const elapsed = () => ((Date.now() - t0) / 1000).toFixed(1);

// ---- mock provider：按 model 脚本化；记录每次请求的 messages ----
const scripts = new Map(); // model -> [{tool}|{text}|{tool,argsFrom}]
const rules = new Map(); // model -> (messages) => step，脚本用尽后按规则回复
const requests = new Map(); // model -> [messages]
const requestTools = new Map(); // model -> [string[]]
const requestTimes = new Map(); // model -> [Date.now()]，与 requests 同序：用来判断等待类工具是否真的阻塞了
const sse = (res, deltas, finish) => {
  res.writeHead(200, { "content-type": "text/event-stream" });
  for (const delta of deltas) res.write(`data: ${JSON.stringify({ id: "x", object: "chat.completion.chunk", choices: [{ index: 0, delta }] })}\n\n`);
  res.write(`data: ${JSON.stringify({ id: "x", object: "chat.completion.chunk", choices: [{ index: 0, delta: {}, finish_reason: finish}] })}\n\n`);
  res.write("data: [DONE]\n\n");
  res.end();
};
const ruleSteps = new Map(); // model -> 已按规则回复的次数（给子代理分工用）
const server = createServer((req, res) => {
  let body = "";
  req.on("data", (c) => (body += c));
  req.on("end", async () => {
    if (!req.url?.endsWith("/chat/completions")) { res.writeHead(404); res.end(); return; }
    const parsed = JSON.parse(body);
    const model = parsed.model;
    (requests.get(model) ?? requests.set(model, []).get(model)).push(parsed.messages);
    (requestTools.get(model) ?? requestTools.set(model, []).get(model)).push(
      Array.isArray(parsed.tools) ? parsed.tools.map((t) => t?.function?.name ?? t?.name).filter(Boolean) : [],
    );
    (requestTimes.get(model) ?? requestTimes.set(model, []).get(model)).push(Date.now());
    // 规则计数按「模型 + 首条用户消息」分桶：两个子代理共用一个模型，各算各的
    const bucket = `${model}:${JSON.stringify(parsed.messages.find((m) => m.role === "user")?.content ?? "").slice(0, 60)}`;
    const step = (scripts.get(model) ?? []).shift() ?? rules.get(model)?.(parsed.messages, ruleSteps.get(bucket) ?? 0) ?? { text: "idle" };
    ruleSteps.set(bucket, (ruleSteps.get(bucket) ?? 0) + 1);
    const delay = step.delay ?? step.tools?.[0]?.delay ?? 0;
    if (delay) await new Promise((r) => setTimeout(r, delay));
    const calls = (step.tools ?? (step.tool ? [step] : [])).map((c, index) => ({ index, id: `call_${Math.random().toString(36).slice(2, 8)}`, type: "function", function: { name: c.tool, arguments: "" } }));
    if (!calls.length) { sse(res, [{ role: "assistant", content: step.text }], "stop"); return; }
    const seconds = (step.tools ?? [step]).map((c, index) => ({ tool_calls: [{ index, function: { arguments: JSON.stringify(c.argsFrom ? c.argsFrom(parsed.messages) : c.args ?? {}) } }] }));
    sse(res, [{ role: "assistant", tool_calls: calls }, ...seconds], "tool_calls");
  });
});
await new Promise((r) => server.listen(0, "127.0.0.1", r));
const port = server.address().port;

// ---- 回复规则：收到正文含 REPLY: 的 agent 消息就回一条（带 reply_to），上一个工具结果失败则停 ----
const plain0 = (m) => {
  if (typeof m?.content === "string") return m.content;
  return Array.isArray(m?.content) ? m.content.map(p => p?.text ?? "").join("\n") : "";
};
const lastText = (messages) => { const m = messages.at(-1); return typeof m?.content === "string" ? m.content : JSON.stringify(m?.content ?? ""); };
const toolTextsOf = (messages) => messages.filter((m) => m.role === "tool").map((m) => (typeof m.content === "string" ? m.content : JSON.stringify(m.content ?? ""))).join("\n");
const inbound = (messages) => messages.reverse().find((m) => m.role === "user" && /\[agent-message\] from /.test(lastText([m])) && /REPLY:/.test(lastText([m])));
const replyRule = (fallback) => {
  const replied = new Set(); // 同一条来信只回一次：工具结果回来后的下一次模型请求仍看得见它，不能当成新来信
  return (messages) => {
  const inboundMsg = inbound(messages);
  if (!inboundMsg) return { text: fallback };
  const text = lastText([inboundMsg]);
  const fromId = /from .+ \(([^,)]+), /.exec(text)?.[1];
  const msgId = /Message-Id: ([0-9a-f-]{36})/.exec(text)?.[1];
  if (replied.has(msgId)) return { text: fallback };
  replied.add(msgId);
  // 任一最近的 agent_send 失败（链上限、限频、目标不可达）就停止来回；总次数设硬上限，防止测试自身失控
  const recentTools = [...messages].reverse().filter((m) => m.role === "tool").slice(0, 3).map((m) => lastText([m])).join("\n");
  const sentCount = messages.filter((m) => m.role === "assistant" && JSON.stringify(m.tool_calls ?? "").includes("agent_send")).length;
  if (/失败/.test(recentTools) || sentCount >= 20) return { text: "stop" };
  return { tool: "agent_send", args: { to: fromId, text: "REPLY: back", reply_to: msgId } };
  };
};
rules.set("mock-b", replyRule("b-done"));
rules.set("mock-a", replyRule("a-done"));

// ---- 隔离 agent dir ----
const agentDir = mkdtempSync(join(tmpdir(), "pi-agent-bus-"));
const subagentsRoot = mkdtempSync(join(tmpdir(), "pi-agent-bus-subagents-")); // 本夹具独占的 pi-subagents 运行记录目录，避免读到同 UID 其它会话的运行
const cwd = join(agentDir, "cwd");
mkdirSync(join(agentDir, "agents"), { recursive: true });
mkdirSync(cwd, { recursive: true });
for (const role of ["explore", "general", "consolidation-reviewer", "verification-reviewer", "unslop-reviewer"]) {
  const src = join(root, "templates/pi/agents", `${role}.md`);
  if (existsSync(src)) writeFileSync(join(agentDir, "agents", `${role}.md`), readFileSync(src, "utf8").replace(/codex-newapi\/gpt-6\.[123]-(terra|sol|astra)/g, "mock/explore-child"));
}
// 一个同步放行的输入钩子：有输入钩子时宿主 prompt() 的受理路径与无钩子不同（await 钩子后再查 streaming），
// 空闲时并发到达的多条会在同一批微任务里各自尝试开启新一轮——没有串行化就会报 already processing
const hookPkg = join(agentDir, "hook-pkg");
mkdirSync(hookPkg);
writeFileSync(join(hookPkg, "package.json"), JSON.stringify({ name: "hook-pkg", pi: { extensions: ["./index.ts"] } }));
// before_agent_start 再拖 80ms：受理确认必须等到带本条 Message-Id 的 run 真正启动，不能靠「紧接着有 run 启动」
// 正文带 PREPEND-ME 的来信在进入上下文前被加一行前缀：头部不再在开头，接收方必须回 unconfirmed
writeFileSync(join(hookPkg, "index.ts"), 'export default function (pi) { pi.on("input", (event) => (event.text.includes("PREPEND-ME") ? { action: "transform", text: `[note] prepended by hook\\n${event.text}` } : { action: "continue" })); pi.on("before_agent_start", async () => { await new Promise((r) => setTimeout(r, 80)); }); }\n');
writeFileSync(join(agentDir, "settings.json"), JSON.stringify({ packages: [subagentsDir, intercomDir, root, hookPkg], retry: { enabled: false, maxRetries: 0 } }));
const modelDef = (id) => ({ id, name: id, reasoning: false, input: ["text"], cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }, contextWindow: 200000, maxTokens: 4096 });
writeFileSync(join(agentDir, "models.json"), JSON.stringify({ providers: { mock: { baseUrl: `http://127.0.0.1:${port}/v1`, apiKey: "dummy", api: "openai-completions", models: [modelDef("mock-a"), modelDef("mock-b"), modelDef("explore-child")] } } }));

const codingAgentDir = [join(hostRoot, "node_modules/@earendil-works/pi-coding-agent"), join(hostRoot, "@earendil-works/pi-coding-agent"), hostRoot].find((d) => existsSync(join(d, "package.json")));
const cli = codingAgentDir && JSON.parse(readFileSync(join(codingAgentDir, "package.json"), "utf8")).bin?.pi;
if (!cli) { console.error(`FAIL: 在 PI_HOST_DIR=${hostRoot} 下未找到 pi 可执行入口`); process.exit(1); }

// ---- RPC 会话封装 ----
const sessions = [];
const startSession = async (name, model, { parent, dir = cwd, file } = {}) => {
  const child = spawn(process.execPath, [join(codingAgentDir, cli), "--mode", "rpc", ...(file ? ["--session", file] : ["--no-session"]), "--no-skills", "--no-prompt-templates", "--provider", "mock", "--model", model], { cwd: dir, env: { ...process.env, ...(parent ? { PI_SUBAGENT_CHILD: "1", PI_SUBAGENT_PARENT_SESSION: parent } : {}), PI_CODING_AGENT_DIR: agentDir, PI_SUBAGENTS_TEMP_ROOT: subagentsRoot, PI_INTERCOM_SCOPE_ID: "agent-bus-test" }, stdio: ["pipe", "pipe", "pipe"] });
  const s = { name, model, child, records: [], stderr: "", buffer: "", waiters: [] };
  child.stderr.on("data", (d) => (s.stderr += d));
  child.stdout.on("data", (d) => {
    s.buffer += d;
    let i = s.buffer.indexOf("\n");
    while (i >= 0) {
      const line = s.buffer.slice(0, i); s.buffer = s.buffer.slice(i + 1);
      if (line.trim()) { try { const rec = JSON.parse(line); s.records.push(rec); s.waiters = s.waiters.filter((w) => !w(rec)); } catch { s.stderr += `\n[非 JSON] ${line.slice(0, 160)}`; } }
      i = s.buffer.indexOf("\n");
    }
  });
  s.send = (rec) => child.stdin.write(`${JSON.stringify(rec)}\n`);
  s.waitFor = async (pred, ms) => { const hit = s.records.find(pred); if (hit) return hit; return new Promise((resolve) => { const w = (rec) => { if (pred(rec)) { resolve(rec); return true; } return false; }; s.waiters.push(w); setTimeout(() => resolve(undefined), ms); }); };
  sessions.push(s);
  await s.waitFor((r) => r.type !== undefined, 20000);
  return s;
};
// RPC 的 prompt 响应只是确认；一轮真正结束看 agent_end 事件数增加
const turn = async (s, id, ms = 60000) => {
  const before = s.records.filter((r) => r.type === "agent_end").length;
  s.send({ id, type: "prompt", message: id });
  for (let i = 0; i < ms / 100; i++) { if (s.records.filter((r) => r.type === "agent_end").length > before) return; await sleep(100); }
};
const settle = async (s, id) => { for (let i = 0; i < 400; i++) { if (s.records.some((r) => r.id === id && r.type === "response")) return; await sleep(100); } }
// tool_execution_end 每次调用会记多条（流式更新），按 toolCallId 去重
const uniqueResults = (s) => {
  const seen = new Map();
  for (const r of s.records) {
    if (r.type !== "tool_execution_end") continue;
    const key = r.toolCallId ?? JSON.stringify(r.result ?? r.content ?? "").slice(0, 120);
    seen.set(key, JSON.stringify(r.result ?? r.content ?? r));
  }
  return [...seen.values()];
};
// 新进程连上 broker 的耗时随机器负载变化：用一次 agent_list 探测代替固定 sleep，最多 30 秒
const waitConnected = async (s, model) => {
  const deadline = Date.now() + 30000;
  while (Date.now() < deadline) {
    const mark = s.records.length;
    scripts.set(model, [{ tool: "agent_list", args: { scope: "all" } }, { text: "probe-done" }]);
    await turn(s, "probe", Math.max(1000, deadline - Date.now()));
    const seen = uniqueResults({ records: s.records.slice(mark) }).join("\n");
    const id = /• bus-b(?: \(self\))?\\n  id: ([0-9a-f-]{36})/.exec(seen)?.[1];
    if (id) return id;
    await sleep(1500);
  }
  return false;
};

try {
  // 给 A、B 起名：/alias；子代理与并发发送方都按名字找它们
  const a = await startSession("A", "mock-a");
  const b = await startSession("B", "mock-b");
  a.send({ id: "alias-a", type: "prompt", message: "/alias bus-a" });
  await settle(a, "alias-a");
  b.send({ id: "alias-b", type: "prompt", message: "/alias bus-b" });
  await settle(b, "alias-b");
  await sleep(1500); // 等 broker、登记与身份交换稳定
  check("RPC 模式加载套件包，无 extension_error", [...a.records, ...b.records].every((r) => r.type !== "extension_error"), (a.stderr + b.stderr).slice(-400));
  const commands = await (async () => { a.send({ id: "commands", type: "get_commands" }); return a.waitFor((r) => r.id === "commands" && r.type === "response", 10000); })();
  check("P5：/agent 面板命令已注册", ((commands?.data?.commands ?? commands?.data ?? []).map((c) => (typeof c === "string" ? c : c.name))).includes("agent"), "");

  const bID = await waitConnected(a, "mock-a");
  if (!bID) throw new Error("全域名单缺少 B 的完整 ID");

  // B 进入忙状态：两次 sleep（第一次承接 steer，本轮结束后才承接 queue）
  scripts.set("mock-b", [{ tool: "bash", args: { command: "sleep 3" } }, { tool: "bash", args: { command: "sleep 3" } }]);
  b.send({ id: "busy", type: "prompt", message: "go" });
  await b.waitFor((r) => r.type === "tool_execution_start", 15000);
  check("B 正在执行工具（忙）", true);

  // A：agent_list → steer → 两条 queue（同一轮并行发出）
  scripts.set("mock-a", [
    { tool: "agent_list", args: {} },
    { tool: "agent_send", args: { to: bID, text: "hello from A" } },
    { tools: [
      { tool: "agent_send", args: { to: bID, text: "queued hello 1", mode: "queue" } },
      { tool: "agent_send", args: { to: bID, text: "queued hello 2", mode: "queue" } },
    ] },
    { text: "a-done" },
  ]);
  await turn(a, "go");
  await sleep(1000);
  const toolTexts = (s) => uniqueResults(s).join("\n");
  const aText = toolTexts(a);
  const defaultRoster = a.records.findLast((r) => r.type === "tool_execution_end" && r.toolName === "agent_list")?.result?.content?.[0]?.text ?? "";
  check("默认名单只见本树，不混入同一 cwd 的另一主会话", defaultRoster.includes("bus-a") && !defaultRoster.includes("bus-b"), defaultRoster.slice(0, 300));
  check("P1：显式全域名单看到 bus-b，带 id 与 role primary", /bus-b[\s\S]*?id: [0-9a-f-]{8,}[\s\S]*?role: primary/.test(aText), aText.slice(0, 300));
  check("P1：agent_list 把自己标为 (self)", /\(self\)/.test(aText), aText.slice(0, 300));
  check("P1：agent_send 返回回执（RPC 下注入为用户消息，对方忙：已请求投递、未确认排队）", /已发送给 bus-b（message [0-9a-f-]{36}） · chain 1 · 对方忙，已请求其宿主按 steer 投递（未确认排队），下一个工具边界读取/.test(aText), aText.slice(0, 400));
  check("P2：两条 queue 都回执「本轮结束后读取」", (aText.match(/对方忙，已请求其宿主按 queue 投递（未确认排队），本轮结束后读取/g) ?? []).length === 2, aText.slice(0, 500));

  // B 的下一次模型请求：steer 的消息在 slow 工具结果之后；queue 的两条不在这次请求里
  for (let i = 0; i < 200 && (requests.get("mock-b")?.length ?? 0) < 2; i++) await sleep(100);
  const text = (m) => (typeof m.content === "string" ? m.content : JSON.stringify(m.content ?? []));
  const second = (requests.get("mock-b") ?? [])[1] ?? [];
  const toolIdx = second.findIndex((m) => m.role === "tool"); // sleep 3 无输出，按角色识别工具结果
  const headerIdx = second.findIndex((m) => /agent-message/.test(text(m)) && /hello from A/.test(text(m)));
  check("P2：B 忙时收到 steer 消息，且在其下一次模型请求里", headerIdx >= 0, JSON.stringify(second.map((m) => m.role)).slice(0, 200));
  check("P2：消息出现在工具结果之后（steer 语义）", toolIdx >= 0 && headerIdx > toolIdx, `toolIdx=${toolIdx} headerIdx=${headerIdx}`);
  const header = headerIdx >= 0 ? text(second[headerIdx]) : "";
  check("契约：消息头含 `[agent-message] from <title> (<id>, <role>) → <to>` 与 Message-Id", /\[agent-message\] from .+ \(.+, .+\) → .+/.test(header) && /Message-Id: [0-9a-f-]{36}/.test(header), header.slice(0, 200));
  check("契约：RPC 模式下以带头用户消息进入上下文（T3 界面不显示，仅进模型）", headerIdx >= 0 && second[headerIdx].role === "user", header.slice(0, 200));
  check("契约：queue 的消息没混进这次请求（B 仍忙）", !/queued hello/.test(second.map(text).join("\n")), "");
  // 以原轮为界：原轮的三次请求（两次 sleep、一次收尾）都不含 queue 消息，之后才送达
  for (let i = 0; i < 300 && (requests.get("mock-b")?.length ?? 0) < 3; i++) await sleep(100);
  const originalTurn = (requests.get("mock-b") ?? []).slice(0, 3).map((ms) => ms.map(text).join("\n"));
  check("P2：queue 消息不在原轮的任何一次请求里（本轮结束后才读）", originalTurn.length === 3 && !originalTurn.some((s) => /queued hello/.test(s)), originalTurn.map((s) => /queued hello/.test(s)).join(","));

  // queue：B 本轮结束后开启新一轮，两条按顺序到达
  // Pi 的 followUp：本轮结束后第一条开启新一轮，第二条等那一轮结束——顺序保持，但可能落在不同请求里
  for (let i = 0; i < 400 && !(requests.get("mock-b") ?? []).some((ms) => /queued hello 2/.test(ms.map(text).join("\n"))); i++) await sleep(100);
  const bAll = (requests.get("mock-b") ?? []).map((ms) => ms.map(text).join("\n"));
  const firstAt = bAll.findIndex((s) => /queued hello 1/.test(s));
  const secondAt = bAll.findIndex((s) => /queued hello 2/.test(s));
  check("P2：两条 queue 在本轮结束后按顺序送达（可跨请求）", firstAt >= 2 && secondAt >= firstAt, `first@${firstAt} second@${secondAt} requests=${bAll.length}`);

  // 发送方退出不丢 queue：C 对忙的 B 发一条 queue 后立刻退出，B 本轮结束后仍收到
  const c = await startSession("C", "mock-c");
  check("P2：C 连上 broker", await waitConnected(c, "mock-c"), ""); // 先等 C 就绪，再把 B 弄忙，否则慢启动的 C 会遇到已空闲的 B
  scripts.set("mock-b", [{ tool: "bash", args: { command: "sleep 3" } }]);
  b.send({ id: "busy2", type: "prompt", message: "go2" });
  await b.waitFor((r) => r.type === "tool_execution_start", 15000);
  scripts.set("mock-c", [{ tool: "agent_send", args: { to: bID, text: "c-queued", mode: "queue" } }, { text: "c-done" }]);
  await turn(c, "go");
  check("P2：C 对忙的 B 发 queue 收到回执", /已发送给 bus-b[\s\S]*本轮结束后读取/.test(toolTexts(c)), toolTexts(c).slice(0, 200));
  c.child.kill();
  await sleep(500);
  for (let i = 0; i < 300 && !(requests.get("mock-b") ?? []).some((ms, i) => /c-queued/.test(ms.map(text).join("\n")) && i >= 3); i++) await sleep(100);
  check("P2：发送方退出后 queue 消息仍送达（排队在接收方原生队列）", (requests.get("mock-b") ?? []).slice(3).some((ms) => /c-queued/.test(ms.map(text).join("\n"))), `requests=${(requests.get("mock-b") ?? []).length}`);

  // P4 守卫：自发、未知目标、回复链
  scripts.set("mock-a", [
    { tool: "agent_send", argsFrom: (ms) => ({ to: /\(self\)[\s\S]*?id: ([0-9a-f-]{36})/.exec(toolTextsOf(ms))?.[1] ?? "", text: "self ping" }) },
    { tool: "agent_send", args: { to: "nobody-here", text: "ping" } },
    { tool: "agent_send", args: { to: "..", text: "no parent" } },
    { tool: "agent_send", args: { to: bID, text: "REPLY: start chain" } },
    { tool: "agent_send", args: { to: bID, text: "ping", reply_to: "a\nb" } },
  ]);
  await turn(a, "guards");
  await sleep(1500);
  const guardText = toolTexts(a);
  check("P4：自发被拒", /agent_send 失败：不能给自己发消息/.test(guardText), guardText.slice(0, 300));
  check("P4：未知目标不泄漏跨树名单", uniqueResults(a).some(t => t.includes("目标不存在") && !t.includes(bID) && !t.includes("bus-b")), guardText.slice(-400));
  check("根节点不允许发给 ..", guardText.includes("当前是根会话，没有父级"));
  check("P4：多行 reply_to 被拒（与 DSH 一致）", /reply_to 必须是单行 Message-Id/.test(guardText), guardText.slice(0, 300));
  for (let i = 0; i < 1800 && !/回复链已达 6 跳上限/.test(toolTexts(a)); i++) await sleep(100);
  check("P4：回复链第 7 跳被拒（180s 内）", /agent_send 失败：回复链已达 6 跳上限/.test(toolTexts(a)), `${elapsed()}s ${toolTexts(a).slice(-300)}`);
  if (process.env.PI_AGENT_BUS_DEBUG) {
    const pick = (r) => (/chain \d|失败：[^"]{0,30}|已排入其原生队列[^"·]*|对方空闲[^"·]*|未确认[^"·]*|未收到对方回执/.exec(JSON.stringify(r.result ?? r.content ?? "")) ?? [""])[0];
    console.log(`   [debug] chain trace A: ${a.records.filter((r) => r.type === "tool_execution_end").map((r) => `${elapsed()}s ${pick(r)}`).filter((x) => /chain|失败/.test(x)).join(" | ")}`);
  }

  // P4 并行限频：新发送方 D 同一轮并行 11 条，恰好 10 成功 1 拒绝
  const d = await startSession("D", "mock-d");
  check("P4：D 连上 broker", await waitConnected(d, "mock-d"), "");
  scripts.set("mock-d", [{ tools: Array.from({ length: 11 }, (_, i) => ({ tool: "agent_send", args: { to: bID, text: `burst ${i}` } })) }, { text: "d-done" }]);
  await turn(d, "burst");
  await sleep(1000);
  const dOk = uniqueResults(d).filter((t) => /已发送给 bus-b（message/.test(t)).length;
  const dNo = uniqueResults(d).filter((t) => /发送过于频繁/.test(t)).length;
  check("P4：同一轮并行 11 条：10 成功、1 被限频", dOk === 10 && dNo === 1, `ok=${dOk} rejected=${dNo}`);

  // P2 空闲目标同时收到 5 条 queue：第一条开启新一轮，其余进原生队列；全部送达，接收方不报 already processing
  for (let i = 0; i < 300 && (requests.get("mock-b") ?? []).filter((ms, idx) => idx > 3 && ms.some((m) => /burst \d/.test(text(m)))).length < 10; i++) await sleep(100);
  const isBusy = (s) => s.records.filter((r) => r.type === "agent_start" || r.type === "agent_settled").at(-1)?.type === "agent_start";
  for (let i = 0; i < 300 && isBusy(b); i++) await sleep(100);
  check("P2：burst 后 B 已空闲", !isBusy(b), "");
  const idleAt = requests.get("mock-b").length;
  const e = await startSession("E", "mock-e"); // 新发送方：D 上一分钟的额度已用完
  check("P2：E 连上 broker", await waitConnected(e, "mock-e"), "");
  scripts.set("mock-e", [{ tools: Array.from({ length: 5 }, (_, i) => ({ tool: "agent_send", args: { to: bID, text: `idle-q ${i}`, mode: "queue" } })) }, { text: "e-done" }]);
  await turn(e, "idle burst");
  await sleep(1000);
  const d2Texts = uniqueResults(e).filter((r) => /message [0-9a-f-]{36}/.test(r));
  const started = d2Texts.filter((r) => /已进入对方上下文/.test(r)).length;
  const requested = d2Texts.filter((r) => /未确认排队/.test(r)).length;
  // 串行受理：第一条开启新一轮；对方那一轮很快结束的话，后面的也会各自开启新一轮——都算受理，不能出现未确认或未回执，也不能让对方报 already processing
  check("P2：空闲目标并发 5 条 queue 全部受理（开启新一轮或已请求投递，至少一条开启新一轮，且 started 都对应带本条 Message-Id 的 run）", started >= 1 && started + requested === 5, `started=${started} requested=${requested} ${d2Texts.map((r) => /· (对方[^"\n]*|已发出[^"\n]*|已交给[^"\n]*)/.exec(r)?.[1] ?? r.slice(0, 60)).join(" | ")}`);
  for (let i = 0; i < 600 && new Set((requests.get("mock-b") ?? []).slice(idleAt).flatMap((ms) => ms.map(text)).join("\n").match(/idle-q \d/g) ?? []).size < 5; i++) await sleep(100);
  check("P2：5 条都进入对方上下文", new Set((requests.get("mock-b") ?? []).slice(idleAt).flatMap((ms) => ms.map(text)).join("\n").match(/idle-q \d/g) ?? []).size === 5, `unique=${new Set((requests.get("mock-b") ?? []).slice(idleAt).flatMap((ms) => ms.map(text)).join("\n").match(/idle-q \d/g) ?? []).size}`);
  // 头部前被加了文字的来信：B 空闲时按完整头部逐字确认，确认不到就回 unconfirmed（忙时只会回 requested，所以放在空闲段测）
  for (let i = 0; i < 300 && isBusy(b); i++) await sleep(100);
  scripts.set("mock-e", [{ tool: "agent_send", args: { to: bID, text: "PREPEND-ME ping" } }, { text: "e2-done" }]);
  await turn(e, "prepend");
  await sleep(2000);
  const prependResult = uniqueResults(e).filter((r) => /message [0-9a-f-]{36}/.test(r)).at(-1) ?? "";
  check("契约：头部前被加了文字的来信不算送达（按完整头部逐字确认，回 unconfirmed）", /未确认开启新一轮/.test(prependResult), prependResult.slice(0, 200));
  check("P2：接收方没有报 already processing a prompt（stderr 与 RPC extension_error 都查）", !/already processing/i.test(b.stderr) && !b.records.some((r) => r.type === "extension_error"), `${b.stderr.slice(-200)} ${JSON.stringify(b.records.filter((r) => r.type === "extension_error").slice(0, 2)).slice(0, 300)}`);

  // P4 顺序限频：A 已发 1+2+1+2 条，再顺序发到满 10 条后第 11 条被拒
  scripts.set("mock-a", Array.from({ length: 9 }, () => ({ tool: "agent_send", args: { to: bID, text: "ping" } })));
  await turn(a, "spam");
  await sleep(1000);
  check("P4：同一发送者第 11 条被限频", /agent_send 失败：发送过于频繁（每分钟最多 10 条）/.test(toolTexts(a)), toolTexts(a).slice(-300));

  // P3：两个后台子代理（深度 1）——child-one 向父 A 和兄弟 child-two 发消息；子代理模型先 sleep 保证进程存活
  rules.set("explore-child", (messages, n) => {
    const task = text(messages.find((m) => m.role === "user") ?? {});
    if (/fg-probe/.test(task)) {
      if (n === 0) return { tool: "agent_list", args: {} };
      return { text: "fg-probe done" };
    }
    if (/fg-review/.test(task)) {
      return { text: "fg-review done" };
    }
    if (/child-one/.test(task)) {
      if (n === 0) return { tool: "bash", args: { command: "sleep 4" } };
      if (n === 1) return { tool: "agent_send", argsFrom: () => ({ to: "..", text: "hello from child-one" }) };
      if (n === 2) return { tool: "agent_list", args: {} };
      if (n === 3) return { tool: "agent_send", args: { to: "explore: child-two", text: "sibling ping" } };
      // 等兄弟回信：等待期间 pong 以 steer 进入上下文，agent_wait 应在来信到达时返回而不是等到超时
      if (n === 4) return { tool: "agent_wait", args: { timeout_s: 30 } };
      if (n === 5) return { tool: "agent_send", args: { to: "..", text: "child-one woke: pong received" } };
      if (n === 6) return { tool: "bash", args: { command: "sleep 2" } };
      if (n === 7) return { tool: "agent_wait", args: { timeout_s: 5 }, delay: 4000 }; // 模型「生成」4 秒期间 child-two 的 late ping 进入宿主 steer 队列：在途来信应让等待立即返回
      return { text: "child-one done" };
    }
    // M3 演练：ALICE 绑定名册 → 同步点状态 → 接口变更上报 → 等裁决 → 应用后再发状态；BOB 等裁决 → 状态
    if (/ALICE/.test(task)) {
      if (n === 0) return { tool: "agent_list", args: {} };
      if (n === 1) return { tool: "agent_send", args: { to: "bus-a", text: "STATUS ALICE · start · done: roster bound · next: needs interface X decision · blockers: none" } };
      if (n === 2) return { tool: "agent_send", args: { to: "bus-a", text: "DECISION-REQUEST ALICE · context: interface X must change · options: A keep / B change · recommendation: B · impact: BOB waits one round" } };
      if (n === 3) return { tool: "agent_wait", args: { timeout_s: 30 } };
      if (n === 4) return { tool: "agent_send", args: { to: "bus-a", text: "STATUS ALICE · interface frozen · done: applied DECISION · next: none · blockers: none" } };
      return { text: "ALICE done" };
    }
    if (/BOB/.test(task)) {
      if (n === 0) return { tool: "agent_wait", args: { timeout_s: 30 } };
      if (n === 1) return { tool: "agent_send", args: { to: "bus-a", text: "STATUS BOB · interface frozen · done: got DECISION · next: none · blockers: none" } };
      return { text: "BOB done" };
    }
    // child-two：sleep 结束后的请求里带着 ping → 按呼号回 pong → 再等 5 秒没有新来信 → 超时返回后照常收尾
    if (n === 0) return { tool: "bash", args: { command: "sleep 20" } };
    if (n === 1) return { tool: "agent_send", args: { to: "explore: child-one", text: "sibling pong" } };
    if (n === 2) return { tool: "agent_wait", args: { timeout_s: 5 } };
    if (n === 3) return { tool: "agent_send", args: { to: "explore: child-one", text: "late ping" } };
    return { text: "child-two done" };
  });
  scripts.set("mock-a", [{ tools: [
    { tool: "subagent", args: { agent: "explore", task: "child-one: say hi", async: true } },
    { tool: "subagent", args: { agent: "explore", task: "child-two: say hi", async: true } },
  ] }, { text: "a2-wait" }]);
  await turn(a, "spawn");
  // 子代理期间给 A 的任何入站消息都用规则回文本，不打断脚本
  for (let i = 0; i < 300 && !(requests.get("mock-a") ?? []).some((ms, i) => i >= 6 && ms.some((m) => /hello from child-one/.test(text(m)))); i++) await sleep(100);
  if (process.env.PI_AGENT_BUS_DEBUG) {
    const childReqs = requests.get("explore-child") ?? [];
    for (const ms of childReqs.slice(0, 8)) {
      const lastMsg = ms.at(-1);
      console.log(`   [debug] child req: roles=${ms.map((m) => m.role).join(",")} | last: ${text(lastMsg).slice(0, 220).replace(/\n/g, " ⏎ ")}`);
    }
  }
  scripts.set("mock-a", [{ tool: "agent_list", args: {} }, { text: "a2-done" }]);
  await turn(a, "list now");
  await sleep(500);
  const lists = a.records.filter((r) => r.type === "tool_execution_end").map((r) => JSON.stringify(r.result ?? r.content ?? r));
  if (process.env.PI_AGENT_BUS_DEBUG) console.log(`   [debug] subagent result: ${(lists.find((t) => /Run fan-out|Mission/.test(t)) ?? "").slice(0, 500)}`);
  const last = lists.at(-1) ?? "";
  const roster = (last.match(/id: [A-Za-z0-9#-]{8,}/g) ?? []).length;
  check("P3：默认名单含自身和两个后台子代理，不含其他主会话", roster === 3 && !last.includes("bus-b"), `${roster} sessions: ${last.slice(0, 300)}`);
  check("P3：子代理身份带 run id、role subagent:explore 与 parent", /role: subagent:explore · parent: /.test(last) && /id: [0-9a-f]{8}-[0-9a-f-]{27}/.test(last), last.slice(0, 600));
  for (let i = 0; i < 400 && !(requests.get("mock-a") ?? []).some((ms, i) => i >= 6 && ms.some((m) => /hello from child-one/.test(text(m)) && /subagent:explore/.test(text(m)))); i++) await sleep(100);
  check("P3：子代理运行中向父 A 发信，A 在后续请求里收到带头消息", (requests.get("mock-a") ?? []).slice(6).some((ms) => ms.some((m) => /hello from child-one/.test(text(m)) && /\(.*, subagent:explore\)/.test(text(m)))), `requests=${(requests.get("mock-a") ?? []).length}`);
  // filter 返回快照，循环里要现算
  const childTwoReqs = () => (requests.get("explore-child") ?? []).filter((ms) => /child-two/.test(text(ms.find((m) => m.role === "user") ?? {})));
  for (let i = 0; i < 400 && !childTwoReqs().some((ms) => ms.some((m) => /sibling ping/.test(text(m)))); i++) await sleep(100);
  check("P3：兄弟互发——child-two 在 sleep 后的请求里收到 child-one 的消息", childTwoReqs().some((ms) => ms.some((m) => /sibling ping/.test(text(m)) && /subagent:explore/.test(text(m)))), `child-two requests=${childTwoReqs().length}`);
  // P1／P4：子代理侧等待原语与按呼号回信
  const childOneReqs = () => (requests.get("explore-child") ?? []).filter((ms) => /child-one/.test(text(ms.find((m) => m.role === "user") ?? {})));
  for (let i = 0; i < 300 && !childOneReqs().some((ms) => ms.some((m) => m.role === "tool" && /child-one woke|woke: pong/.test(text(m)))); i++) await sleep(100);
  for (let i = 0; i < 200 && !childTwoReqs().some((ms) => ms.some((m) => m.role === "assistant" && /child-two done/.test(text(m)))); i++) await sleep(100);
  const oneTools = childOneReqs().flatMap((ms) => ms.filter((m) => m.role === "tool").map((m) => text(m)));
  const waitOne = oneTools.find((t) => /收到来信|超时|agent_wait/.test(t)) ?? "";
  check("P1：子代理 agent_wait 在兄弟回信到达时返回完整来信（头部与正文，非超时）", /收到来信/.test(waitOne) && /sibling pong/.test(waitOne) && !/超时/.test(waitOne), waitOne.slice(0, 200) || `tools: ${oneTools.slice(-3).join(" | ").slice(0, 300)}`);
  check("P4：子代理按呼号（任务首词）找到兄弟并回信，对方请求里带 pong", childOneReqs().some((ms) => ms.some((m) => /sibling pong/.test(text(m)) && /subagent:explore/.test(text(m)))), `child-one requests=${childOneReqs().length}`);
  // child-two 的 agent_wait 结果会被套件的近期纠错扩展折成占位符，拿不到正文：改用时间判断——发起到下一次请求的间隔 ≥ 超时时长，且随后照常收尾
  const twoIdx = (requests.get("explore-child") ?? []).map((_, i) => i).filter((i) => /child-two/.test(text(requests.get("explore-child")[i].find((m) => m.role === "user") ?? {})));
  const gapTwo = twoIdx.length >= 4 ? (requestTimes.get("explore-child") ?? [])[twoIdx[3]] - (requestTimes.get("explore-child") ?? [])[twoIdx[2]] : -1; // 发起 agent_wait 的请求 → 其后的请求
  // 「继续收尾」看 pi-subagents 的运行记录：子代理自己的最终回复不会出现在它的任何请求里，从 status.json + 会话文件读
  const runOutcome = (marker) => {
    const root = join(subagentsRoot, "async-subagent-runs");
    if (!existsSync(root)) return null;
    for (const dir of readdirSync(root)) {
      const statusFile = join(root, dir, "status.json");
      if (!existsSync(statusFile)) continue;
      try {
        const status = JSON.parse(readFileSync(statusFile, "utf8"));
        if (!status.sessionFile || !existsSync(status.sessionFile)) continue;
        if (!(Number(status.startedAt) >= t0)) continue; // 运行记录目录跨次运行累积，只看本次夹具启动后的
        const entries = readFileSync(status.sessionFile, "utf8").split("\n").filter(Boolean).map((l) => { try { return JSON.parse(l); } catch { return null; } }).filter(Boolean);
        const firstUser = entries.find((e) => e.message?.role === "user");
        if (!firstUser || !marker.test(lastText([firstUser.message]))) continue;
        const lastAssistant = [...entries].reverse().find((e) => e.message?.role === "assistant");
        return { state: status.state, last: lastAssistant ? lastText([lastAssistant.message]) : "" };
      } catch { /* 下一个 */ }
    }
    return null;
  };
  let outcomeTwo = runOutcome(/child-two/);
  for (let i = 0; i < 200 && outcomeTwo?.state !== "complete"; i++) { await sleep(100); outcomeTwo = runOutcome(/child-two/); }
  check("P1：agent_wait 超时返回空（阻塞满 5s），子代理继续收尾", gapTwo >= 4500 && outcomeTwo?.state === "complete" && /child-two done/.test(outcomeTwo.last ?? ""), `gap=${gapTwo}ms | state=${outcomeTwo?.state} last=${(outcomeTwo?.last ?? "").slice(0, 60)}`);
  for (let i = 0; i < 200 && !(requests.get("mock-a") ?? []).slice(6).some((ms) => ms.some((m) => /child-one woke/.test(text(m)))); i++) await sleep(100);
  check("P1：唤醒后的子代理把结果回报父 A", (requests.get("mock-a") ?? []).slice(6).some((ms) => ms.some((m) => /child-one woke/.test(text(m)) && /subagent:explore/.test(text(m)))), "");
  // P1 在途来信：等待前刚到、还在宿主队列里的 steer，agent_wait 立即返回（不等满超时），正文随后进入上下文
  const oneIdx = () => (requests.get("explore-child") ?? []).map((_, i) => i).filter((i) => /child-one/.test(text(requests.get("explore-child")[i].find((m) => m.role === "user") ?? {})));
  for (let i = 0; i < 400 && oneIdx().length < 9; i++) await sleep(100);
  const lateIdx = oneIdx();
  const gapLate = lateIdx.length >= 9 ? (requestTimes.get("explore-child") ?? [])[lateIdx[8]] - (requestTimes.get("explore-child") ?? [])[lateIdx[7]] : -1;
  const lateSeen = childOneReqs().some((ms) => ms.some((m) => /late ping/.test(text(m)) && /subagent:explore/.test(text(m))));
  // 间隔 = mock 的 4s「生成」延迟 + 工具耗时：等待立即返回时约 4s；若等满超时会是 9s
  check("P1：等待前已在宿主队列里的来信让 agent_wait 立即返回（不等满 5s 超时），正文随后进入上下文", gapLate >= 3500 && gapLate < 6500 && lateSeen, `gap=${gapLate}ms lateSeen=${lateSeen} idx=${lateIdx.length}`);

  // M3 隔离演练：两人小队 + primary 只做裁决——ALICE 上报接口变更 → primary 裁决并广播 → 两名成员被唤醒并回到同步点
  const drillHandled = new Set();
  const savedRule = rules.get("mock-a");
  rules.set("mock-a", (messages) => {
    const inboundMsg = [...messages].reverse().find((m) => m.role === "user" && /subagent:explore\)/.test(lastText([m])) && /DECISION-REQUEST/.test(lastText([m])));
    if (!inboundMsg) return { text: "a-drill" };
    const msgId = /Message-Id: ([0-9a-f-]{36})/.exec(lastText([inboundMsg]))?.[1];
    if (drillHandled.has(msgId)) return { text: "a-drill" };
    drillHandled.add(msgId);
    return { tools: ["ALICE", "BOB"].map((who) => ({ tool: "agent_send", args: { to: `explore: ${who}`, text: `DECISION primary · chosen: B · because: unblocks both · effective: immediately · in-reply-to ${msgId}` } })) };
  });
  // 先等 P3 的两个子代理退出，避免 pi-subagents 的并发上限把演练排队
  for (let i = 0; i < 300 && (runOutcome(/child-one/)?.state !== "complete" || runOutcome(/child-two/)?.state !== "complete"); i++) await sleep(100);
  const drillStart = (requests.get("mock-a") ?? []).length;
  const beforeIds = new Set((requests.get("mock-a") ?? []).slice(0, drillStart).flatMap((ms) => ms.map(plain0)).flatMap((s) => s.match(/Message-Id: [0-9a-f-]{36}/g) ?? []));
  scripts.set("mock-a", [{ tools: [
    { tool: "subagent", args: { agent: "explore", task: "ALICE: drill", async: true } },
    { tool: "subagent", args: { agent: "explore", task: "BOB: drill", async: true } },
  ] }, { text: "a-drill-spawn" }]);
  await turn(a, "drill");
  let outcomeAlice = runOutcome(/ALICE/), outcomeBob = runOutcome(/BOB/);
  for (let i = 0; i < 1200 && (outcomeAlice?.state !== "complete" || outcomeBob?.state !== "complete"); i++) { await sleep(100); if (i % 5 === 0) { outcomeAlice = runOutcome(/ALICE/); outcomeBob = runOutcome(/BOB/); } }
  rules.set("mock-a", savedRule);
  await sleep(500);
  // 注入的用户消息 content 是 text 部件数组：取真实换行的正文（头部三行 + 空行之后）；每次请求都重复整段历史，按 Message-Id 去重并排除演练前的来信
  const drillInbound = [...new Map((requests.get("mock-a") ?? []).slice(drillStart).flatMap((ms) => ms.filter((m) => m.role === "user").map(plain0)).filter((s) => /\[agent-message\] from .*subagent:explore\)/.test(s)).map((s) => [/Message-Id: ([0-9a-f-]{36})/.exec(s)?.[1] ?? s, s])).values()]
    .filter((s) => !beforeIds.has(/Message-Id: ([0-9a-f-]{36})/.exec(s)?.[0] ?? ""))
    .map((s) => s.split("\n").slice(4).join(" ").trim());
  const statuses = drillInbound.filter((s) => /^STATUS /.test(s));
  const escalations = drillInbound.filter((s) => /^DECISION-REQUEST /.test(s));
  const others = drillInbound.filter((s) => !/^(STATUS|DECISION-REQUEST) /.test(s));
  check("P5：小队演练——成员只在同步点发状态（ALICE 两条、BOB 一条），其余直连协调不绕 primary", statuses.length === 3 && statuses.every((s) => /^(STATUS ALICE · start|STATUS ALICE · interface frozen|STATUS BOB · interface frozen)/.test(s)), `${statuses.length} statuses: ${statuses.map((s) => s.slice(0, 32)).join(" | ")}`);
  check("P5：接口变更以 DECISION-REQUEST 上报，且只上报一次", escalations.length === 1 && /recommendation: B/.test(escalations[0] ?? ""), `${escalations.length} escalations`);
  check("P7：primary 收到的小队消息只有同步点状态与例外上报", others.length === 0, others.map((s) => s.slice(0, 60)).join(" | "));
  const drillReqs = (who) => (requests.get("explore-child") ?? []).filter((ms) => new RegExp(who).test(text(ms.find((m) => m.role === "user") ?? {})));
  const aliceTools = drillReqs("ALICE").flatMap((ms) => ms.filter((m) => m.role === "tool").map((m) => text(m)));
  const bobTools = drillReqs("BOB").flatMap((ms) => ms.filter((m) => m.role === "tool").map((m) => text(m)));
  check("P5：裁决广播唤醒两名等待中的成员（agent_wait 返回收到来信，随后请求里带 DECISION）", /收到来信/.test(aliceTools.find((x) => /收到来信|超时/.test(x)) ?? "") && /收到来信/.test(bobTools.find((x) => /收到来信|超时/.test(x)) ?? "") && drillReqs("ALICE").some((ms) => ms.some((m) => /DECISION primary · chosen: B/.test(text(m)))) && drillReqs("BOB").some((ms) => ms.some((m) => /DECISION primary · chosen: B/.test(text(m)))), `alice: ${(aliceTools.find((x) => /收到来信|超时/.test(x)) ?? "").slice(0, 60)} | bob: ${(bobTools.find((x) => /收到来信|超时/.test(x)) ?? "").slice(0, 60)}`);
  check("P5：两名成员在裁决后都完成", outcomeAlice?.state === "complete" && outcomeBob?.state === "complete", `alice=${outcomeAlice?.state} bob=${outcomeBob?.state}`);

  // 前台子代理回归：explore(async:false) 满足严格 tools 列表不报 unavailable 且调 agent_list 立刻收到 async:true 指引；verification-reviewer(async:false) 不暴露 agent_* 工具
  const fgMark = a.records.length;
  scripts.set("mock-a", [{ tool: "subagent", args: { agent: "explore", task: "fg-probe: check foreground tools", async: false } }, { text: "fg-explore-parent-done" }]);
  await turn(a, "fg-explore");
  const fgExploreResult = uniqueResults({ records: a.records.slice(fgMark) }).at(-1) ?? "";
  const fgProbeTools = (requests.get("explore-child") ?? [])
    .filter((ms) => /fg-probe/.test(text(ms.find((m) => m.role === "user") ?? {})))
    .flatMap((ms) => ms.filter((m) => m.role === "tool").map((m) => text(m)))
    .join("\n");
  check(
    "P6：前台 explore (async:false) 不报 agent_* unavailable 且调 agent_list 立刻退回异步指引",
    !/these child tools were unavailable/i.test(fgExploreResult) &&
      /fg-probe done/.test(fgExploreResult) &&
      /async: true/.test(fgProbeTools) &&
      /前台子代理/.test(fgProbeTools),
    JSON.stringify({ fgExploreResult: fgExploreResult.slice(0, 200), fgProbeTools: fgProbeTools.slice(0, 200) }),
  );

  const revMark = a.records.length;
  scripts.set("mock-a", [{ tool: "subagent", args: { agent: "verification-reviewer", task: "fg-review: check tools filter", async: false } }, { text: "fg-rev-parent-done" }]);
  await turn(a, "fg-review");
  const fgReviewResult = uniqueResults({ records: a.records.slice(revMark) }).at(-1) ?? "";
  const exploreReqsAll = requests.get("explore-child") ?? [];
  const exploreToolListsAll = requestTools.get("explore-child") ?? [];
  const revIdx = exploreReqsAll.findIndex((ms) => /fg-review/.test(text(ms.find((m) => m.role === "user") ?? {})));
  const revExposedTools = revIdx >= 0 ? (exploreToolListsAll[revIdx] ?? []) : [];
  check(
    "P6：前台 verification-reviewer (async:false) 成功完成且不暴露 agent_* 工具",
    revIdx >= 0 &&
      /fg-review done/.test(fgReviewResult) &&
      !revExposedTools.some((t) => /^agent_(list|send|wait)$/.test(t)),
    JSON.stringify({ revIdx, fgReviewResult: fgReviewResult.slice(0, 200), revExposedTools }),
  );

  if (process.env.PI_AGENT_BUS_DEBUG) {
    for (const ms of requests.get("explore-child") ?? []) {
      const tools = ms.filter((m) => m.role === "tool").map((m) => text(m).slice(0, 160).replace(/\n/g, " ⏎ "));
      if (tools.length) console.log(`   [debug] child tools: ${tools.join(" || ")}`);
    }
  }

  // 实际 RPC 进程，显式设置与后台 runner 相同的 launch parent；run id、Pi session id 各不相同。
  const state = async (s) => {
    const id = randomUUID(); s.send({ id, type: "get_state" });
    return (await s.waitFor(r => r.id === id && r.type === "response", 5000))?.data?.sessionId;
  };
  const childAt = async (p, model, name) => {
    const parent = await state(p);
    if (!parent) throw new Error("缺少启动者的 Pi session id");
    const run = randomUUID(), dir = join(agentDir, run), file = join(dir, `async-${run}.jsonl`);
    mkdirSync(dir);
    writeFileSync(file, `${JSON.stringify({ type: "session", version: 3, id: randomUUID(), timestamp: new Date().toISOString(), cwd: dir })}\n`);
    const s = await startSession(name, model, { parent, dir, file });
    s.send({ id: "alias", type: "prompt", message: `/alias ${name}` }); await settle(s, "alias");
    return s;
  };
  const invoke = async (s, tool, args) => {
    const mark = s.records.length;
    scripts.set(s.model, [{ tool, args }, { text: "done" }]);
    await turn(s, randomUUID(), 15000);
    return s.records.slice(mark).find(r => r.type === "tool_execution_end" && r.toolName === tool)?.result?.content?.[0]?.text ?? "";
  };
  const received = (s, body) => (requests.get(s.model) ?? []).some(ms => ms.some(m => m.role === "user" && plain0(m).startsWith("[agent-message]") && plain0(m).endsWith(`\n\n${body}`)));
  const aChild = await childAt(a, "mock-left", "审查测试"), bChild = await childAt(b, "mock-right", "审查测试");
  const leaf = await childAt(aChild, "mock-leaf", "leaf");
  const left = await invoke(a, "agent_list", {}), right = await invoke(b, "agent_list", {});
  check("同 cwd 的独立根隔离，子进程在不同 cwd 仍按树归组", left.includes("leaf") && !right.includes("leaf") && [left, right].every(x => x.includes('to: "审查测试"')));
  for (const [sender, dest, marker] of [[a, aChild, "A-only"], [b, bChild, "B-only"], [leaf, aChild, "direct-parent"]]) {
    const receipt = await invoke(sender, "agent_send", { to: sender === leaf ? ".." : "审查测试", text: marker });
    check(`${marker} 送到正确上下文`, receipt.includes("已发送给") && received(dest, marker));
  }
  check("同名不串树、孙节点不越过直接父", !received(aChild, "B-only") && !received(bChild, "A-only") && !received(a, "direct-parent"));
  const twin = await childAt(a, "mock-twin", "审查测试");
  check("同树重名列 ID 并拒投", (await invoke(a, "agent_send", {to:"审查测试",text:"ambiguous"})).includes("同树名称不唯一") && !received(aChild, "ambiguous"));
  leaf.send({id:"rename-leaf",type:"prompt",message:"/alias 审查测试"}); await settle(leaf, "rename-leaf");
  const leafID = /审查测试 \(self\)\n  id: ([0-9a-f-]{36})/.exec(await invoke(leaf, "agent_list", {}))?.[1];
  if (!leafID) throw new Error("缺少叶节点的公开身份");
  const exited = new Promise(resolve => aChild.child.once("exit", resolve)); aChild.child.kill(); await exited;
  check("父离线时不退回根", (await invoke(leaf, "agent_send", {to:"..",text:"orphan"})).includes("直属父级不在线") && !received(a, "orphan"));

  const afterExit = await invoke(a, "agent_list", {});
  check("父离线：不列孤儿，不把剩余同名者的标题当唯一地址", afterExit.includes("审查测试") && !afterExit.includes(leafID) && !afterExit.includes('to: "审查测试"'));
  const blocked = await invoke(a, "agent_send", {to:"审查测试",text:"gap-name"});
  check("父离线后仍能按完整 ID 投递给叶节点", (await invoke(a, "agent_send", {to:leafID,text:"gap-id"})).includes("已发送给") && received(leaf,"gap-id"));
  check("父离线后按名不投递给任何同名者", blocked.includes("完整 id") && !blocked.includes(leafID) && !received(leaf,"gap-name") && !received(twin,"gap-name"));

  for (const s of sessions) { s.child.stdin.end(); }
  await sleep(1500);
} finally {
  for (const s of sessions) s.child.kill();
  const brokerPidFile = join(agentDir, "intercom", "broker.pid");
  if (existsSync(brokerPidFile)) {
    const pid = Number.parseInt(readFileSync(brokerPidFile, "utf8").trim(), 10);
    if (Number.isSafeInteger(pid) && pid > 0) {
      try { process.kill(pid); } catch {}
    }
  }
  server.close();
  await sleep(300);
  rmSync(agentDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  rmSync(subagentsRoot, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
}
console.log(failures.length === 0 ? "\nPASS: 隔离宿主 agent-bus" : `\n${failures.length} FAILURES`);
process.exit(failures.length === 0 ? 0 : 1);
