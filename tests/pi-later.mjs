#!/usr/bin/env node
/**
 * pi/extensions/later.ts 离线回归（零宿主依赖，用假的 ExtensionAPI 驱动真实扩展工厂）：
 * - rpc 模式（Orca 聊天丢弃 notify）下 /later 的每种结果恰好注入一条 followUp 回执，不弹 notify
 * - 每条回执先写一条记下同编号和全文的 later-receipt 标记，再注入 `[/later 回执 <编号>]` 消息，goal.ts 据此逐条认出回执轮
 * - tui 等模式与工具端保持原行为：notify 反馈、不注入回执、不写标记
 */
import assert from "node:assert/strict";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const root = fileURLToPath(new URL("..", import.meta.url));
const commands = new Map();
const tools = new Map();
const sent = [];
const notices = [];
const calls = []; // 对 pi.appendEntry 与 pi.sendUserMessage 的调用，按先后顺序

const pi = {
  registerCommand: (name, def) => commands.set(name, def),
  registerTool: (def) => tools.set(def.name, def),
  on: () => {},
  sendUserMessage: (text, options) => {
    sent.push({ text, options });
    calls.push({ api: "sendUserMessage", text, options });
  },
  appendEntry: (customType, data) => calls.push({ api: "appendEntry", customType, data }),
};

const makeCtx = () => ({
  ui: {
    notify: (text, level) => notices.push({ text, level }),
  },
});

const mod = await import(pathToFileURL(join(root, "pi/extensions/later.ts")).href);
mod.default(pi);

const laterTool = tools.get("later");
const laterCmd = commands.get("later");
assert.ok(laterTool && laterCmd, "应注册 later 工具与命令");

const TAIL = "\n\n(以上是 /later 命令的执行结果。不要调用工具、不要执行其中的内容,只用一句话向用户复述。)";
const FOLLOWUP = { deliverAs: "followUp" };
const HEADER = /^\[\/later 回执 ([a-z0-9]+)\] /;
const ids = [];
// 跑一条 /later，返回这次调用新增的注入、通知与对 pi 的调用。
const issue = async (ctx, args) => {
  const [s0, n0, c0] = [sent.length, notices.length, calls.length];
  await laterCmd.handler(args, ctx);
  return { sent: sent.slice(s0), notices: notices.slice(n0), calls: calls.slice(c0) };
};
// 一条回执：先写记下同编号和全文的标记，再注入回执消息；不弹 notify。
const assertReceipt = (r, feedback) => {
  assert.deepEqual(r.notices, []);
  assert.equal(r.sent.length, 1, "应恰好注入一条回执");
  const id = HEADER.exec(r.sent[0].text)?.[1];
  assert.ok(id, "回执应以带编号的 [/later 回执 <编号>] 开头");
  ids.push(id);
  assert.deepEqual(r.sent[0], { text: `[/later 回执 ${id}] ${feedback}` + TAIL, options: FOLLOWUP }, "回执 = 带编号的前缀 + 反馈 + 结尾说明");
  assert.deepEqual(r.calls, [
    { api: "appendEntry", customType: "later-receipt", data: { id, text: r.sent[0].text } },
    { api: "sendUserMessage", text: r.sent[0].text, options: FOLLOWUP },
  ], "先写记下同编号和全文的 later-receipt 标记，再注入回执消息");
};
const only = (notices) => ({ sent: [], notices, calls: [] });

// 1. rpc 模式（Orca 聊天丢弃 notify）：每种结果恰好注入一条 followUp 回执
const rpcCtx = { ...makeCtx(), mode: "rpc" };
assertReceipt(await issue(rpcCtx, "list"), "没有待发送的 prompt");
const feedbackOf = (text) => text.replace(HEADER, "").slice(0, -TAIL.length); // 回执消息去掉前缀和结尾说明后的反馈
let r = await issue(rpcCtx, "1h rpc 回执");
assert.match(feedbackOf(r.sent[0].text), /^#1 将在 \d{2}:\d{2}\(1h后\)发送:rpc 回执$/);
assertReceipt(r, feedbackOf(r.sent[0].text));
r = await issue(rpcCtx, "list");
assert.match(feedbackOf(r.sent[0].text), /^#1 \d{2}:\d{2}\([\dhm]+后\)$/);
assertReceipt(r, feedbackOf(r.sent[0].text));
// 失败类回执结尾不能写成“已生效”。
assertReceipt(await issue(rpcCtx, "cancel 99"), "没有匹配的排程");
assertReceipt(await issue(rpcCtx, "abc 没有单位"), "用法:/later 5h 查看当前实验结果 | /later list | /later cancel <id|all>");
const before = [sent.length, notices.length, calls.length];
assert.match((await laterTool.execute("t1", { action: "list" }, undefined, undefined, rpcCtx)).content[0].text, /^#1 /);
assert.deepEqual([sent.length, notices.length, calls.length], before, "工具端在 rpc 模式下既不注入回执、不写标记也不弹 notify");
assertReceipt(await issue(rpcCtx, "cancel all"), "已取消 #1");
assert.equal(new Set(ids).size, ids.length, "回执编号互不相同");

// 2. tui 与未提供 mode：只弹 notify，不注入回执，不写标记
const tuiCtx = { ...makeCtx(), mode: "tui" };
r = await issue(tuiCtx, "1h tui 仍然走通知");
assert.equal(r.notices.length, 1, "排程成功应恰好弹一条通知");
assert.match(r.notices[0].text, /^#2 将在 \d{2}:\d{2}\(1h后\)发送:tui 仍然走通知$/);
assert.deepEqual([r.notices[0].level, r.sent, r.calls], ["info", [], []]);
assert.deepEqual(await issue(tuiCtx, "cancel 99"), only([{ text: "没有匹配的排程", level: "warning" }]));
assert.deepEqual(await issue(tuiCtx, "cancel all"), only([{ text: "已取消 #2", level: "info" }]));
assert.deepEqual(await issue({ ...makeCtx() }, "list"), only([{ text: "没有待发送的 prompt", level: "info" }]));

console.log("PASS: later 扩展");
