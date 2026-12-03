#!/usr/bin/env node
/**
 * pi/extensions/goal.ts 离线回归（零宿主依赖，用假的 ExtensionAPI 驱动真实扩展工厂）：
 * - 开启：/goal <目标> 写入会话状态，首条消息挂 goal-run 正文与续跑协议；首词是 skill 名就挂该 skill
 * - 续跑与止损：有工具调用就续跑；连续 3 轮无动作暂停；/goal resume 重新计数；/goal stop 后不再续跑
 * - 等待：整轮的调用都算（排程后补一句话也算排程），只有成功的 later 且未被同轮成功的 cancel 撤销才等待；排程出错、取消出错不算；
 *   唤醒那一轮的结果照常判定；会话重启后 waiting 复位为 active
 * - 完成协议：最后一条助手消息最后一行是 GOAL DONE；改过代码且没有成功的复核记录时改为要求复核（出错的复核调用跨轮都不算，
 *   窗口从首条目标消息算起）；
 *   只改 .md 不要求复核；多条文本块按完整文本判定；最终消息没有文本时不沿用同轮较早的 DONE
 * - 忙时登记：首条消息等当前这轮结束再发（resume 保留待发消息，空闲时直接发），旧轮的结果与复核不判定新目标
 * - 中止：被中止的一轮让 goal 暂停
 */
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const root = fileURLToPath(new URL("..", import.meta.url));
const tmp = mkdtempSync(join(tmpdir(), "pi-goal-"));
const skillPath = join(tmp, "SKILL.md");
writeFileSync(skillPath, "---\nname: goal-run\n---\n<goal-run 正文>\n");

const handlers = {};
const commands = new Map();
const sent = [];
const entries = []; // 会话分支：appendEntry 写入的状态与测试推入的消息共用
const notices = [];
let status;
const pi = {
  registerCommand: (name, def) => commands.set(name, def),
  on: (event, handler) => (handlers[event] = handler),
  sendUserMessage: (text, options) => sent.push({ text, options }),
  appendEntry: (customType, data) =>
    entries.push({ type: "custom", customType, data, timestamp: new Date().toISOString() }),
  getCommands: () => ["goal-run", "goal-explore"].map(n => ({ name: `skill:${n}`, source: "skill", sourceInfo: { path: n === "goal-run" ? skillPath : join(root, "skills/base/goal-explore/SKILL.md") } })),
};
const ctx = (idle = true) => ({
  isIdle: () => idle,
  sessionManager: { getBranch: () => entries },
  ui: {
    notify: (text, level) => notices.push({ text, level }),
    setStatus: (_key, value) => (status = value),
  },
});
const user = (text) =>
  entries.push({
    type: "message",
    timestamp: new Date().toISOString(),
    message: { role: "user", content: [{ type: "text", text }] },
  });
let callSeq = 0;
const toolCall = (name, args, id = `call-${++callSeq}`) => ({ type: "toolCall", id, name, arguments: args });
const toolResult = (id, name, isError = false, text = isError ? "boom" : "ok", details = {}) =>
  entries.push({
    type: "message",
    timestamp: new Date().toISOString(),
    message: { role: "toolResult", toolCallId: id, toolName: name, isError, details, content: [{ type: "text", text }] },
  });
const pass = "结论：通过\nGOAL REVIEW PASS";
const verdict = (id, finalOutput = pass) => toolResult(id, "subagent", false, "Mission completed", { results: [{ agent: "verification-reviewer", exitCode: 0, finalOutput }] });
const t3 = "mcp__t3-code__delegate_task", statusTool = "mcp__t3-code__task_status";
const doneReview = { taskId: "review-A", status: "completed", workState: "result_available", summary: pass };
const LATER_OK = "#3 已排程:05:00(5h后)发送 —— 看结果";
const say = (text) => ({ type: "text", text });
const assistant = (...content) =>
  entries.push({
    type: "message",
    timestamp: new Date().toISOString(),
    message: { role: "assistant", content, stopReason: "stop" },
  });
const state = () => {
  const last = entries.filter((e) => e.customType === "agent-skills-goal").at(-1)?.data;
  return last && { status: last.status, continues: last.continues, idle: last.idle, reason: last.reason };
};
const command = (args, idle = true) => commands.get("goal").handler(args, ctx(idle));
const settle = (aborted = false) => handlers.agent_settled({ aborted }, ctx());
const step = (name) => console.log(`   ok ${name}`);

try {
  const mod = await import(pathToFileURL(join(root, "pi/extensions/goal.ts")).href);
  mod.default(pi);

  // ---- 开启 ----
  handlers.session_start({}, ctx());
  assert.equal(status, undefined, "空会话不显示状态");
  await command("status");
  assert.match(notices.at(-1).text, /没有进行中的目标/);
  await command("");
  assert.match(notices.at(-1).text, /用法：\/goal <目标>/);

  await command("修好登录 bug");
  assert.equal(sent.length, 1, "空闲时 /goal 立即发出首条消息");
  assert.ok(sent[0].text.startsWith("<goal>\n修好登录 bug\n</goal>"), sent[0].text);
  assert.ok(sent[0].text.includes(`<skill name="goal-run" location="${skillPath}">`), "默认挂 goal-run");
  assert.ok(sent[0].text.includes("<goal-run 正文>"), "skill 正文去掉 frontmatter 后挂入");
  assert.ok(sent[0].text.includes("GOAL DONE"), "首条消息带续跑协议");
  assert.equal(sent[0].options.deliverAs, "followUp", "sendUserMessage 自己开启新一轮，只需 followUp 投递");
  assert.deepEqual(state(), { status: "active", continues: 0, idle: 0, reason: undefined });
  assert.match(status, /goal 0\/30 · 进行中/);
  step("开启：状态、首条消息、状态栏");

  const example = readFileSync(join(root, "skills/base/goal-explore/SKILL.md"), "utf8").match(/Pi 用 `\/goal ([^`]+)`/)[1];
  await command(example);
  assert.match(sent.at(-1).text, /<skill name="goal-explore"/);
  await command("goal-run 做事");
  assert.ok(sent.at(-1).text.startsWith("<goal>\n做事\n</goal>"), "首词是 skill 名时只把其余部分当目标");
  step("首词为 skill 名");

  // ---- 续跑与止损 ----
  user(sent.at(-1).text);
  assistant(toolCall("bash", { command: "ls" }), say("进行中"));
  await settle();
  assert.ok(sent.at(-1).text.startsWith("[goal 续跑 1/30] 目标「做事」"), sent.at(-1).text);
  assert.deepEqual(state(), { status: "active", continues: 1, idle: 0, reason: undefined });
  step("有工具调用：续跑");

  for (const n of [1, 2]) {
    user(sent.at(-1).text);
    assistant(say("还在想"));
    await settle();
    assert.equal(state().idle, n, `第 ${n} 轮无动作`);
    assert.ok(sent.at(-1).text.startsWith(`[goal 续跑 ${n + 1}/30]`));
  }
  user(sent.at(-1).text);
  assistant(say("……"));
  const before = sent.length;
  await settle();
  assert.equal(sent.length, before, "连续 3 轮无动作后不再续跑");
  assert.equal(state().status, "paused");
  assert.equal(state().reason, "连续 3 轮无动作");
  assert.equal(notices.at(-1).level, "warning");
  assert.match(status, /暂停\(连续 3 轮无动作\)/);
  step("连续 3 轮无动作：暂停并提示");

  await command("resume");
  assert.equal(state().continues, 1, "resume 重新计数并立即续跑一次");
  assert.ok(sent.at(-1).text.startsWith("[goal 续跑 1/30]"));
  step("/goal resume");

  // ---- 等待：排程出错、取消出错/成功、排程后补话、真正等待与唤醒轮 ----
  user(sent.at(-1).text);
  assistant(toolCall("later", { action: "schedule", delay: "5h", prompt: "看结果" }, "later-err"));
  toolResult("later-err", "later", true);
  await settle();
  assert.equal(state().status, "active", "later 排程出错不算等待");
  assert.equal(state().continues, 2);
  user(sent.at(-1).text);
  assistant(toolCall("later", { action: "schedule", delay: "5h", prompt: "看结果" }, "later-ok"));
  toolResult("later-ok", "later", false, LATER_OK);
  assistant(toolCall("later", { action: "cancel", all: true }, "later-cancel-err"));
  toolResult("later-cancel-err", "later", true, "没有匹配的排程");
  assistant(say("已排程，等结果"));
  await settle();
  assert.equal(state().status, "waiting", "取消出错不撤销有效排程，仍进入等待");
  assert.equal(state().continues, 2);
  user("§7§ 唤醒");
  assistant(say("接着做"));
  await settle();
  assert.equal(state().continues, 3, "唤醒轮没完成就续跑");
  user(sent.at(-1).text);
  assistant(toolCall("later", { action: "schedule", delay: "5h", prompt: "看结果" }, "later-ok-2"));
  toolResult("later-ok-2", "later", false, LATER_OK);
  assistant(toolCall("later", { action: "cancel", all: true }, "later-cancel-all"));
  toolResult("later-cancel-all", "later", false, "已取消 #3");
  assistant(say("已排程"));
  await settle();
  assert.equal(state().status, "active", "同轮成功 cancel all 撤销排程");
  assert.equal(state().continues, 4);
  user(sent.at(-1).text);
  assistant(toolCall("later", { action: "schedule", delay: "5h", prompt: "看结果" }, "later-ok-3"));
  toolResult("later-ok-3", "later", false, LATER_OK);
  assistant(toolCall("later", { action: "cancel", id: 3 }, "later-cancel-3"));
  toolResult("later-cancel-3", "later", false, "已取消 #3");
  await settle();
  assert.equal(state().status, "active", "同轮成功 cancel(id) 撤销对应排程");
  assert.equal(state().continues, 5);
  user(sent.at(-1).text);
  assistant(toolCall("later", { action: "schedule", delay: "5h", prompt: "看结果" }, "same-1"), toolCall("later", { action: "cancel", id: 1 }, "same-2"));
  toolResult("same-1", "later", false, "#1 已排程:05:00(5h后)发送 —— 看结果");
  toolResult("same-2", "later", false, "已取消 #1");
  await settle();
  assert.equal(state().status, "active", "同一条消息内先排程后取消，按 content 顺序判定");
  assert.equal(state().continues, 6);
  user(sent.at(-1).text);
  assistant(toolCall("later", { action: "schedule", delay: "5h", prompt: "看结果" }, "later-noresult"));
  await settle();
  assert.equal(state().status, "active", "排程调用没有结果不算等待");
  assert.equal(state().continues, 7);
  user(sent.at(-1).text);
  assistant(toolCall("later", { action: "schedule", delay: "5h", prompt: "看结果" }, "later-wait"));
  toolResult("later-wait", "later", false, LATER_OK);
  assistant(say("已排程，等结果"));
  await settle();
  assert.equal(state().status, "waiting", "排程成功后即使再补一句话也算等待");
  assert.equal(sent.length, before + 7, "waiting 不发续跑消息");
  assert.match(status, /等待唤醒/);
  user("§7§ 看结果");
  assistant(say("实验跑完了\nGOAL DONE"));
  await settle();
  assert.equal(state().status, "done", "唤醒那一轮的 GOAL DONE 照常判定完成");
  assert.match(notices.at(-1).text, /goal 完成：续跑 7 轮，无代码改动/);
  step("排程出错/取消不算等待，整轮调用都算；唤醒轮结果照常判定");

  await command("再跑一轮");
  user(sent.at(-1).text);
  assistant(toolCall("later", { action: "schedule", delay: "5h", prompt: "继续" }, "later-2"));
  toolResult("later-2", "later");
  await settle();
  assert.equal(state().status, "waiting");
  handlers.session_shutdown();
  handlers.session_start({}, ctx());
  assert.equal(state().status, "active", "重启后 waiting 复位为 active");
  assert.equal(state().reason, "唤醒随进程重启丢失");
  assert.match(notices.at(-1).text, /唤醒随进程重启丢失/);
  await command("stop");
  step("会话重启");

  await command("等两个后台子代理");
  user(sent.at(-1).text);
  for (const id of ["left", "right"]) {
    assistant(toolCall("subagent", { agent: "explore", task: id, async: true }, id));
    toolResult(id, "subagent", false, "started", { asyncId: id });
  }
  const n = sent.length;
  for (const id of [undefined, "unrelated", "left", "right"]) {
    if (id === "left") user("补充要求，两位都回来再结束");
    if (id) entries.push({ type: "custom_message", customType: "subagent-notify", details: { runs: [{ runId: id, status: "completed" }] } });
    assistant(say(id === "right" ? "GOAL DONE" : "等待另一位"));
    await settle();
    assert.equal(state().status, id === "right" ? "done" : "waiting");
    assert.equal(sent.length, n, "没有多发续轮");
  }
  step("Pi 后台两条回执 → 不续轮 → 对应 custom 通知全部到齐");

  for (const [name, args, result] of [["later", { delay: "5h" }, LATER_OK], ["bg_run", {}, "started"], [t3, {}, JSON.stringify({ workState: "working" })]]) {
    await command(`保留 ${name} 等待`);
    user(sent.at(-1).text);
    assistant(toolCall(name, args, "schedule"));
    toolResult("schedule", name, false, result);
    entries.push({ type: "custom_message", customType: "subagent-notify", details: { runs: [{ runId: "other", status: "completed" }] } });
    assistant(say("后台还在跑"));
    await settle();
    assert.equal(state().status, "waiting", `${name} 排程没有被 Pi 通知消费`);
  }

  // ---- 完成协议 ----
  await command("修 bug");
  user(sent.at(-1).text);
  assistant(toolCall("edit", { path: "src/a.ts" }), say("全部完成\nGOAL DONE"));
  await settle();
  assert.match(sent.at(-1).text, /没有独立复核通过记录/);
  assert.equal(state().status, "active", "缺复核记录时 GOAL DONE 不算完成");
  user(sent.at(-1).text);
  assistant(toolCall("subagent", { agent: "verification-reviewer", task: "复核", async: false }, "rev-err"));
  toolResult("rev-err", "subagent", true);
  assistant(say("复核通过\nGOAL DONE"));
  await settle();
  assert.equal(state().status, "active", "出错的复核调用不算复核记录");
  assert.match(sent.at(-1).text, /没有独立复核通过记录/);
  user(sent.at(-1).text);
  assistant(say("上一轮其实复核过了\nGOAL DONE"));
  await settle();
  assert.equal(state().status, "active", "下一轮只写 DONE 不能把上一轮出错的复核算成功");
  assert.match(sent.at(-1).text, /没有独立复核通过记录/);
  user(sent.at(-1).text);
  assistant(toolCall("subagent", { agent: "verification-reviewer", task: "复核", async: false }, "rev-ok"));
  verdict("rev-ok");
  assistant(say("第一段结论"), say("复核通过\nGOAL DONE"));
  await settle();
  assert.equal(state().status, "done", "成功的复核调用 + 多条文本块的最后一行 DONE");
  assert.match(notices.at(-1).text, /goal 完成：续跑 3 轮，已独立复核/, "两轮被拦后续跑计数照加");
  assert.equal(status, undefined, "完成后清状态栏");
  step("GOAL DONE 须经成功的独立复核；多条文本块按完整文本判定");

  await command("同 ID 的新复核未执行");
  user(sent.at(-1).text);
  assistant(toolCall("subagent", { agent: "verification-reviewer" }, "reused"));
  verdict("reused");
  assistant(toolCall("edit", { path: "changed.ts" }));
  assistant(toolCall("subagent", { agent: "verification-reviewer" }, "reused"));
  assistant(say("GOAL DONE"));
  await settle();
  assert.equal(state().status, "active", "已有通过回执不能匹配后来复用 ID 却没有结果的调用");

  await command("写一份调研备忘");
  user(sent.at(-1).text);
  assistant(toolCall("write", { path: "docs/a.md", content: "x" }), say("备忘写好\nGOAL DONE"));
  await settle();
  assert.equal(state().status, "done", "只改 .md 不要求复核");
  assert.match(notices.at(-1).text, /无代码改动/);
  await command("改代码并走 T3 复核");
  user(sent.at(-1).text);
  assistant(toolCall("edit", { path: "b.ts" }), toolCall(t3, { role: "review", mode: "wait" }, "same-batch"));
  toolResult("same-batch", t3, false, JSON.stringify(doneReview));
  assistant(say("GOAL DONE"));
  await settle();
  assert.equal(state().status, "active", "与编辑同批的复核不能放行");
  user(sent.at(-1).text);
  assistant(toolCall(t3, { role: "review", mode: "wait" }, "t3-review"));
  toolResult("t3-review", t3, false, JSON.stringify(doneReview));
  assistant(toolCall("edit", { path: "b.ts" }));
  assistant(say("GOAL DONE"));
  await settle();
  assert.equal(state().status, "active", "复核之后又改过代码");
  user(sent.at(-1).text);
  assistant(toolCall("subagent", { agent: "verification-reviewer" }, "rev-no"));
  verdict("rev-no", "需修改，不通过");
  assistant(say(pass + "\nGOAL DONE"));
  await settle();
  assert.equal(state().status, "active", "子任务正常结束不等于通过；主代理不能代签");
  await command("改代码但复核调用没有结果");
  user(sent.at(-1).text);
  entries.push({
    type: "message",
    timestamp: new Date().toISOString(),
    message: { role: "assistant", content: [toolCall("edit", { path: "b2.ts" }, "edit-b2"), toolCall("subagent", { agent: "verification-reviewer", task: "复核", async: false }, "rev-noresult")], stopReason: "error" },
  });
  await settle();
  assert.equal(state().status, "paused", "模型输出复核调用后出错，本轮暂停");
  await command("resume");
  user(sent.at(-1).text);
  assistant(say("上一轮复核过了\nGOAL DONE"));
  await settle();
  assert.equal(state().status, "active", "没有执行成功的复核调用不算复核记录");
  assert.match(sent.at(-1).text, /没有独立复核通过记录/);
  await command("stop");
  await command("改代码并异步复核");
  user(sent.at(-1).text);
  assistant(toolCall("edit", { path: "c.ts" }, "edit-c"));
  toolResult("edit-c", "edit");
  assistant(toolCall(t3, { role: "review", task: "审", mode: "wait" }, "t3-async"));
  toolResult("t3-async", t3, false, JSON.stringify({ taskId: "review-A", status: "running", workState: "working", waitTimedOut: true }));
  await settle();
  assert.equal(state().status, "waiting", "异步 delegate_task 完成时会唤醒，本轮不续跑");
  user("复核通过");
  assistant(say("GOAL DONE"));
  await settle();
  assert.equal(state().status, "active", "启动回执及用户文字不能放行");
  user(sent.at(-1).text);
  assistant(toolCall(statusTool, { taskId: "wrong" }, "wrong-task"));
  toolResult("wrong-task", statusTool, false, JSON.stringify({ ...doneReview, taskId: "wrong" }));
  assistant(say("GOAL DONE"));
  await settle();
  assert.equal(state().status, "active", "不相关的已通过 T3 任务不算");
  user(sent.at(-1).text);
  assistant(toolCall(statusTool, { taskId: doneReview.taskId }, "terminal"));
  toolResult("terminal", statusTool, false, JSON.stringify(doneReview));
  assistant(say("GOAL DONE"));
  await settle();
  assert.equal(state().status, "done", "同一个 T3 任务的独立通过结论放行");
  await command("早写的 DONE 不算");
  user(sent.at(-1).text);
  assistant(say("先说 GOAL DONE"));
  assistant(toolCall("bash", { command: "ls" }));
  await settle();
  assert.equal(state().status, "active", "最终消息没有文本时不沿用同轮较早的 DONE");
  assert.ok(sent.at(-1).text.startsWith("[goal 续跑 1/30]"));
  await command("done");
  step("只改文档、T3 复核、异步复核、早写的 DONE");

  // ---- 中止、停止、忙时登记 ----
  await command("跑测试");
  user(sent.at(-1).text);
  await settle(true);
  assert.equal(state().status, "paused");
  assert.equal(state().reason, "中止");
  await command("resume");
  await command("stop");
  assert.equal(state().status, "stopped");
  const stopped = sent.length;
  await settle();
  assert.equal(sent.length, stopped, "stop 后不再续跑");
  step("中止暂停、stop 停止");

  await command("整理文档", false);
  assert.equal(state().status, "active");
  assert.equal(sent.length, stopped, "忙时只登记不发消息");
  assert.match(notices.at(-1).text, /当前这轮结束后发送首条消息/);
  await command("resume", false);
  assert.equal(state().status, "active", "忙时 resume 不丢待发首条消息");
  user("手头的活");
  assistant(toolCall("edit", { path: "old.ts" }), toolCall("subagent", { agent: "verification-reviewer", task: "旧轮复核", async: false }, "old-rev"));
  toolResult("old-rev", "subagent");
  assistant(say("旧轮收尾 GOAL DONE"));
  await settle();
  assert.equal(sent.length, stopped + 1, "旧轮结束后发出首条消息");
  assert.ok(sent.at(-1).text.startsWith("<goal>\n整理文档\n</goal>"), "发的是完整首条消息，不是续跑提示");
  assert.deepEqual(state(), { status: "active", continues: 0, idle: 0, reason: undefined }, "旧轮的 DONE 不判定新目标");
  user(sent.at(-1).text);
  assistant(toolCall("edit", { path: "new.ts" }), say("GOAL DONE"));
  await settle();
  assert.equal(state().status, "active", "旧轮的 reviewer 调用不计入新目标");
  assert.match(sent.at(-1).text, /没有独立复核通过记录/);
  user(sent.at(-1).text);
  assistant(toolCall("subagent", { agent: "verification-reviewer", task: "新复核", async: false }, "new-rev"));
  verdict("new-rev");
  assistant(say("GOAL DONE"));
  await settle();
  assert.equal(state().status, "done");
  step("忙时登记：resume 不丢首条消息，旧轮结果与旧轮复核都不计入新目标");

  await command("空闲时带待发消息 resume", false);
  await command("resume", true);
  assert.ok(sent.at(-1).text.startsWith("<goal>\n空闲时带待发消息 resume\n</goal>"), "空闲 resume 发出完整首条消息");
  assert.equal(state().continues, 0);
  await command("stop");
  step("空闲时 resume 发送待发首条消息");

  console.log("\nPASS: goal 扩展");
} finally {
  rmSync(tmp, { recursive: true, force: true });
}
