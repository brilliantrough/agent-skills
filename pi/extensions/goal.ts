// goal — 无人值守续跑：/goal <目标> 开启后，每轮结束若目标未声明完成，就自动发续跑消息，直到最后一条助手消息的最后一行是 `GOAL DONE`。
// 完成协议：最后一次代码编辑之后没有独立 Reviewer 的通过结论时，
// GOAL DONE 只换来一次“先复核”的续跑。止损：连续 3 轮没有工具调用暂停；中止、出错暂停；一次开启最多续跑 30 轮，
// /goal resume 重新计数。等待：本轮结束时仍有有效排程（later、后台任务、Pi 后台子代理或 T3 委派）
// 就不续跑，等唤醒开启下一轮，唤醒那一轮的结果照常判定；出错的调用一律不算。计时器只活在当前 pi 进程内（T3 Code 空闲 30 分钟后回收 pi），
// 重启后 waiting 复位为 active，下一条消息结束后继续。忙时登记的目标先存下首条消息，等当前这轮结束再发，不拿旧轮的结果判定新目标。
// 状态以 custom entry(agent-skills-goal) 存在会话分支里，/resume 后恢复。作为 agent-skills Pi 包(pi.extensions)自动加载。
import { readFile } from "node:fs/promises";
import { dirname } from "node:path";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";

type Status = "active" | "waiting" | "paused" | "done" | "stopped";
type Goal = {
  id: string;
  objective: string;
  status: Status;
  reason?: string;
  continues: number;
  idle: number;
  kickoff?: string;
  updatedAt: string;
};
type Call = { id?: string; name: string; args: any; isError?: boolean; resultText?: string; details?: any };

const TYPE = "agent-skills-goal";
const DONE = "GOAL DONE";
const MAX_CONTINUES = 30;
const MAX_IDLE = 3;
// 每次开启一个新 id：连续两次 /goal 落在同一毫秒时，审计窗口仍只含本次目标的调用
const newId = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
const PASS = "GOAL REVIEW PASS";
const reviewContract = `最后一次代码编辑后单独派独立复核（Pi：subagent({ agent: "verification-reviewer", task, async: false })；T3：delegate_task(role="review")，完成通知到后读一次 task_status）。要求 Reviewer 仅在通过时于报告末行单独写 ${PASS}。`;
const PROTOCOL = [
  `续跑协议：本轮结束后若目标未完成，扩展会自动发消息让你继续，直到你在最后单独一行写 \`${DONE}\`。`,
  reviewContract,
  "需要长时间等待时用 later / bg_run 排好唤醒再结束本轮，不要 sleep 或轮询；撞到硬边界就写明阻塞并结束，不要空转。",
].join("\n");

type NestedLive = { name?: string; args?: any; isError?: boolean; resultText?: string; details?: any };

// Pi 1.7 成功时显式返回 false；工具没执行或返回错误都不算。
const succeeded = (call: Call) => call.isError === false;
const callOf = (part: any): Call => ({ id: part.id, name: part.name, args: part.arguments ?? {} });
function parseNestedArgs(raw: unknown) {
  if (raw && typeof raw === "object") return raw;
  if (typeof raw === "string") {
    try {
      const parsed = JSON.parse(raw);
      return parsed && typeof parsed === "object" ? parsed : {};
    } catch {}
  }
  return {};
}
// 调用 ID 只在当前助手批次内有效。供应商可能在下一批重用同一个 ID。
function callBatches(
  entries: any[],
  nestedByMessage?: WeakMap<object, Map<string, NestedLive>>,
): Call[][] {
  let batch: Call[] = [];
  return entries.map(entry => {
    if (entry.type !== "message") return [];
    const m = entry.message;
    if (m.role === "assistant") {
      batch = m.content.filter((p: any) => p.type === "toolCall").map(callOf);
      return batch;
    }
    if (m.role === "user") batch = [];
    if (m.role === "toolResult") {
      const call = batch.find(c => c.id === m.toolCallId && c.name === m.toolName);
      if (call) {
        call.isError = m.isError;
        call.details = m.details;
        call.resultText = m.content?.find((p: any) => p.type === "text")?.text;
        const nested = Array.isArray(m.nestedCalls?.calls)
          ? m.nestedCalls.calls
          : Array.isArray(m.details?.calls)
            ? m.details.calls
            : undefined;
        if (nested) {
          const msgMap = nestedByMessage?.get(m);
          for (const nc of nested) {
            if (!nc?.name) continue;
            const candidate = nc.id ? msgMap?.get(nc.id) : undefined;
            const live = candidate && (!candidate.name || candidate.name === nc.name) ? candidate : undefined;
            const hasArgs = nc.arguments !== undefined || nc.args !== undefined;
            batch.push({
              id: nc.id,
              name: nc.name,
              args: hasArgs ? parseNestedArgs(nc.arguments ?? nc.args) : (live?.args ?? {}),
              isError: live?.isError !== undefined
                ? live.isError
                : nc.status === "ok"
                  ? false
                  : nc.status === "error" || nc.status === "cancelled"
                    ? true
                    : undefined,
              details: live?.details,
              resultText: live?.resultText,
            });
          }
        }
      }
    }
    return [];
  });
}

// 独立的三条边界：Pi 子代理等本目标内各自的完成通知；普通排程只看本用户轮；
// 最新助手答复不能沿用唤醒通知前的 DONE。重启或手动 resume 不等待旧进程的通知。
function lastTurn(entries: any[], batches: Call[][], waitFrom: number) {
  const isUser = (e: any) => e.type === "message" && e.message.role === "user";
  const notice = (e: any) => e.type === "custom_message" && e.customType === "subagent-notify";
  const completed = new Set(entries.slice(waitFrom).filter(notice).flatMap(e => (e.details?.runs ?? []).map((r: any) => r.runId)));
  const piWaiting = batches.slice(waitFrom).some(batch => batch.some(c => c.name === "subagent" && !c.args.action &&
    succeeded(c) && c.details?.asyncId && !completed.has(c.details.asyncId)));
  const turn = Math.max(waitFrom, entries.findLastIndex(isUser) + 1);
  const latest = Math.max(turn, entries.findLastIndex(notice) + 1);
  // 回执轮里的工具消息不是答复，最后一条答复只看真实的那一轮
  const last = entries.slice(latest).findLast(e => e.type === "message" && e.message.role === "assistant" && !e.receipt)?.message;
  const text = (last?.content ?? []).filter((p: any) => p.type === "text").map((p: any) => p.text).join("");
  return { waiting: piWaiting || schedulesWake(batches.slice(turn).flat()), acted: batches.slice(latest).some(b => b.length), text, stopReason: last?.stopReason };
}

// 本轮结束时是否还有有效排程：出错的调用不算；成功的 cancel(all) 清空，成功的 cancel(id) 撤销对应那条。
function schedulesWake(calls: Call[]): boolean {
  const scheduled = new Set<number>();
  let wake = false;
  for (const call of calls) {
    if (!succeeded(call)) continue;
    const { name, args, resultText } = call;
    if (name === "later") {
      const action = args.action ?? "schedule";
      if (action === "schedule") {
        // 结果形如「#3 已排程:…」；取不到 id 记为 -1，只能被 cancel(all) 清掉
        scheduled.add(Number(/^#(\d+)/.exec(resultText ?? "")?.[1] ?? -1));
      } else if (action === "cancel") {
        if (args.all === true) scheduled.clear();
        else if (args.id !== undefined) scheduled.delete(Number(args.id));
      }
      continue;
    }
    if (name === "bg_run" || name === "bg_delegate") {
      if (args.notifyOnCompletion !== false && args.triggerOnCompletion !== false) wake = true;
      continue;
    }
    if (name.endsWith("delegate_task")) {
      const task = t3Result(call);
      if (task?.workState === "working" || task?.workState === "waiting_for_children") wake = true;
    }
  }
  return wake || scheduled.size > 0;
}

// later 在 rpc 模式注入的回执不是用户的实质输入：later-receipt 标记记下编号和全文，对应一条完全相同的
// `[/later 回执 <编号>]` 用户消息。这条用户消息和 agent 的文字复述从判定里去掉；回执轮里的工具调用和结果
// 原地保留并打上 receipt 标记，照常计入动作、等待、复核和中止，只是不会被当成最后一条答复。
// from 之后去掉的回执数、保留的消息与通知数，以及这一轮最后一条消息是否是被去掉的回执消息或
// 没调过工具时的文字复述，一并返回。
function withoutReceipts(entries: any[], from: number) {
  const out: any[] = [];
  const receipts = new Map<string, string>(); // 编号 → 回执全文
  let skipping = false; // 正处在回执轮里，直到下一条用户消息或 custom_message
  let tooled = false; // 这一段回执轮里调过工具
  let dropped = 0;
  let kept = 0;
  let lastDropped = false;
  for (const [i, e] of entries.entries()) {
    if (e.type === "custom" && e.customType === "later-receipt") {
      if (typeof e.data?.id === "string" && typeof e.data.text === "string") receipts.set(e.data.id, e.data.text);
      continue;
    }
    let keptEntry: any = e;
    let removed = false; // 这一条被去掉：回执消息，或没调过工具时的文字复述
    if (e.type === "message" && e.message.role === "user") {
      const blocks = e.message.content ?? [];
      const text = String(blocks[0]?.text ?? "");
      const id = /^\[\/later 回执 ([a-z0-9]+)\]/.exec(text)?.[1];
      // 一个编号只配一条回执：全文必须一致，而且只能有这一个文本块
      skipping = blocks.length === 1 && blocks[0].type === "text" && id !== undefined && receipts.get(id) === text;
      if (skipping) receipts.delete(id);
      tooled = false;
      keptEntry = skipping ? undefined : e;
      removed = skipping;
      if (removed && i >= from) dropped++;
    } else if (skipping && e.type === "message" && e.message.role === "assistant") {
      // 回执轮里的助手消息只留工具调用；复述的文字不算答复
      const calls = (e.message.content ?? []).filter((b: any) => b.type === "toolCall");
      keptEntry = calls.length ? { ...e, receipt: true, message: { ...e.message, content: calls } } : undefined;
      if (calls.length) tooled = true;
      removed = !calls.length && !tooled;
    } else if (skipping && e.type === "custom_message") skipping = false;
    if (!keptEntry) {
      if (e.type !== "message") continue;
      if (i >= from) lastDropped = removed;
      continue;
    }
    // 本轮里回执之后又来了后台完成通知，说明被中止的是通知开出来的那一轮
    if ((e.type === "message" || e.customType === "subagent-notify") && i >= from) lastDropped = false;
    // 只有消息和后台完成通知算实质内容，压缩等会话元数据条目、别的扩展写的 custom_message 都不算
    if (i >= from && (e.type === "message" || e.customType === "subagent-notify")) kept++;
    out.push(keptEntry);
  }
  return { out, dropped, kept, lastDropped };
}

function t3Result(call: Call) {
  try { return JSON.parse(call.resultText ?? ""); } catch { return null; }
}

// 同一助手消息的工具可以并发，编辑与复核同批不能证明复核看到了最终版本。
function audit(batches: Call[][]) {
  const lastEdit = batches.findLastIndex(batch => batch.some(c =>
    (c.name === "edit" || c.name === "write") && !/\.md$/i.test(String(c.args.path ?? ""))));
  let passed = false;
  let reviewTask: string | undefined;
  for (const call of batches.slice(lastEdit + 1).flat()) {
    if (call.name === "subagent" && !call.args.action && call.args.agent === "verification-reviewer") {
      reviewTask = undefined;
      const child = call.details?.results?.[0];
      passed = succeeded(call) && child?.agent === "verification-reviewer" && child.exitCode === 0 && lastLine(child.finalOutput ?? "") === PASS;
    } else if ((call.name.endsWith("delegate_task") && call.args.role === "review") ||
        (call.name.endsWith("task_status") && reviewTask && call.args.taskId === reviewTask)) {
      const result = succeeded(call) && t3Result(call);
      if (call.name.endsWith("delegate_task")) reviewTask = result?.taskId;
      passed = !!reviewTask && result?.taskId === reviewTask && result.status === "completed" &&
        result.workState === "result_available" && lastLine(result.summary ?? "") === PASS;
    }
  }
  return { changed: lastEdit >= 0, passed };
}

const lastLine = (text: string) => text.trim().split("\n").at(-1)?.trim() ?? "";

function readGoal(entries: any[]): Goal | null {
  for (const entry of entries.slice().reverse()) {
    if (entry.type === "custom" && entry.customType === TYPE) return entry.data;
  }
  return null;
}

export default function goal(pi: ExtensionAPI) {
  let goal: Goal | null = null;
  let waitFrom = 0; // 当前进程、当前分支的显式重新开始点
  let rawAt = 0; // 上一次结算时原始分支的长度
  let resumePending = false; // 忙时执行 /goal resume：等当前这轮结算后再续跑
  let ui: any;
  const stagedNested = new Map<string, Map<string, NestedLive>>();
  const nestedParents = new Map<string, string>();
  const nestedByMessage = new WeakMap<object, Map<string, NestedLive>>();
  const clearStaged = () => {
    stagedNested.clear();
    nestedParents.clear();
  };
  const stageMap = (root: string) => {
    let map = stagedNested.get(root);
    if (!map) {
      map = new Map();
      stagedNested.set(root, map);
    }
    return map;
  };

  const render = () => {
    if (!goal || goal.status === "done" || goal.status === "stopped") return ui?.setStatus?.("goal", undefined);
    const label = { active: "进行中", waiting: "等待唤醒", paused: `暂停(${goal.reason})` }[goal.status];
    ui?.setStatus?.("goal", `🎯goal ${goal.continues}/${MAX_CONTINUES} · ${label}`);
  };
  const notify = (text: string, level: "info" | "warning") => ui?.notify?.(text, level);
  const save = (next: Omit<Goal, "updatedAt">): Goal => {
    goal = { ...next, updatedAt: new Date().toISOString() };
    pi.appendEntry(TYPE, goal);
    render();
    return goal;
  };
  const send = (text: string) => pi.sendUserMessage(text, { deliverAs: "followUp" });
  const pause = (current: Goal, reason: string, text: string) => {
    save({ ...current, status: "paused", reason });
    notify(text, "warning");
  };
  const continueRun = (current: Goal, text: string, idle: number) => {
    if (current.continues >= MAX_CONTINUES) {
      return pause(current, "续跑上限", `goal 已暂停：续跑满 ${MAX_CONTINUES} 轮。/goal resume 再给 ${MAX_CONTINUES} 轮，或 /goal done 结束`);
    }
    save({ ...current, status: "active", continues: current.continues + 1, idle });
    send(text);
  };

  const stripFrontmatter = (text: string) => text.replace(/^---\n[\s\S]*?\n---\n*/, "");
  // 首词是已加载的 skill 名就挂它（如 /goal goal-explore <目标>），否则默认挂 goal-run。
  function splitObjective(arg: string): { name: string; objective: string } {
    const first = arg.split(/\s+/)[0];
    return pi.getCommands().some((c) => c.name === `skill:${first}`)
      ? { name: first, objective: arg.slice(first.length).trim() }
      : { name: "goal-run", objective: arg };
  }
  async function kickoff(name: string, objective: string): Promise<string> {
    let skill = "";
    const path = pi.getCommands().find((c) => c.name === `skill:${name}`)?.sourceInfo?.path;
    if (path === undefined) notify(`未找到 skill ${name}，只按续跑协议执行`, "warning");
    else {
      try {
        const body = stripFrontmatter(await readFile(path, "utf8")).trim();
        skill = `\n\n<skill name="${name}" location="${path}">\nReferences are relative to ${dirname(path)}.\n\n${body}\n</skill>`;
      } catch (error) {
        notify(`skill ${name} 读取失败：${(error as Error).message}`, "warning");
      }
    }
    return `<goal>\n${objective}\n</goal>${skill}\n\n${PROTOCOL}`;
  }

  pi.registerCommand("goal", {
    description:
      "无人值守续跑：/goal <目标>（或 /goal <skill> <目标>，默认挂 goal-run）| /goal status | /goal stop | /goal resume | /goal done",
    handler: async (args: string, ctx: any) => {
      ui = ctx.ui;
      const arg = args.trim();
      const current = goal && goal.status !== "done" && goal.status !== "stopped" ? goal : null;
      if (arg === "status") {
        if (!current) return notify("没有进行中的目标", "info");
        return notify(
          `goal ${current.status}${current.reason ? `(${current.reason})` : ""} · 续跑 ${current.continues}/${MAX_CONTINUES} · 连续无动作 ${current.idle}/${MAX_IDLE}\n${current.objective}`,
          "info",
        );
      }
      if (arg === "stop") {
        if (!current) return notify("没有进行中的目标", "warning");
        save({ ...current, status: "stopped", kickoff: undefined });
        return notify("goal 已停止，不再续跑", "info");
      }
      if (arg === "resume") {
        if (!current) return notify("没有可恢复的目标；用 /goal <目标> 重新开启", "warning");
        waitFrom = withoutReceipts(ctx.sessionManager.getBranch(), 0).out.length;
        const resumed = save({ ...current, status: "active", continues: 0, idle: 0, reason: undefined });
        if (!ctx.isIdle()) { resumePending = true; return; }
        if (resumed.kickoff === undefined) return continueRun(resumed, nudge(resumed), 0);
        save({ ...resumed, kickoff: undefined });
        return send(resumed.kickoff);
      }
      if (arg === "done") {
        if (!current) return notify("没有进行中的目标", "warning");
        save({ ...current, status: "done", kickoff: undefined });
        return notify(`goal 已手动结束：续跑 ${current.continues} 轮（未经 ${DONE} 协议）`, "info");
      }
      if (!arg) {
        return notify("用法：/goal <目标> | /goal <skill> <目标> | /goal status | /goal stop | /goal resume | /goal done", "warning");
      }

      const { name, objective } = splitObjective(arg);
      const text = await kickoff(name, objective);
      clearStaged();
      // 忙时只登记，首条消息等当前这轮结束再发；旧轮的结果不参与新目标的判定
      save({ id: newId(), objective, status: "active", continues: 0, idle: 0, kickoff: ctx.isIdle() ? undefined : text });
      if (ctx.isIdle()) send(text);
      else notify("目标已登记，当前这轮结束后发送首条消息", "info");
    },
  });

  function nudge(current: Goal): string {
    return (
      `[goal 续跑 ${current.continues + 1}/${MAX_CONTINUES}] 目标「${current.objective.slice(0, 80)}」尚未声明完成。` +
      `对照计划与出口谓词继续推进；完成后最后一行写 ${DONE}；等待长任务先排 later / bg_run 再结束本轮；撞硬边界就写明阻塞并结束。`
    );
  }

  pi.on("agent_settled", async (event: { aborted: boolean }, ctx: any) => {
    const raw: any[] = ctx.sessionManager?.getBranch?.() ?? [];
    const { out: entries, dropped, kept, lastDropped } = withoutReceipts(raw, rawAt);
    // 这一轮新增的只有回执，没有新的消息或通知：不判定、不续跑。
    const receiptOnly = dropped > 0 && kept === 0;
    rawAt = raw.length;
    const resume = resumePending;
    resumePending = false;
    if (!goal || (goal.status !== "active" && goal.status !== "waiting")) return;
    ui = ctx.ui;
    if (goal.kickoff !== undefined) {
      const pending = goal.kickoff;
      save({ ...goal, status: "active", kickoff: undefined });
      return send(pending);
    }
    if (receiptOnly) return resume ? continueRun(goal, nudge(goal), 0) : undefined;
    // waiting 说明这一轮是唤醒开出来的，结果照常判定，之后按 active 处理
    const current: Goal = { ...goal, status: "active" };
    // 被中止的只是回执消息或它的复述时，真实那一轮已经正常结束，不按中止处理。
    const restatementAborted = event.aborted && lastDropped;
    if (event.aborted && !restatementAborted) return pause(current, "中止", "goal 已暂停：本轮被中止。/goal resume 继续，/goal stop 结束");

    const armed = entries.findIndex(e => e.type === "custom" && e.customType === TYPE && e.data?.id === current.id);
    const kickoff = entries.findIndex((e, i) => i > armed && e.type === "message" && e.message.role === "user" &&
      String(e.message.content?.[0]?.text ?? "").startsWith("<goal>"));
    if (kickoff < 0) return;
    const window = entries.slice(kickoff);
    if (stagedNested.size > 0) {
      for (const [parentId, map] of stagedNested) {
        const entry = window.findLast((e: any) =>
          e.type === "message" && e.message?.role === "toolResult" && e.message.toolCallId === parentId && !nestedByMessage.has(e.message));
        if (entry) nestedByMessage.set(entry.message, map);
      }
      clearStaged();
    }
    const batches = callBatches(window, nestedByMessage);
    const turn = lastTurn(window, batches, Math.max(0, waitFrom - kickoff));
    if (turn.stopReason === "error") return pause(current, "出错", "goal 已暂停：本轮以错误结束（重试已用尽）。/goal resume 继续");
    if (turn.waiting) return save({ ...current, status: "waiting", idle: 0 });

    if (lastLine(turn.text) === DONE) {
      const { changed, passed } = audit(batches);
      if (changed && !passed) {
        return continueRun(
          current,
          `[goal 续跑 ${current.continues + 1}/${MAX_CONTINUES}] 收到 ${DONE}，但最后一次代码编辑后没有独立复核通过记录。${reviewContract} 处理发现后再复核。`,
          0,
        );
      }
      save({ ...current, status: "done" });
      return notify(`goal 完成：续跑 ${current.continues} 轮，${changed ? "已独立复核" : "无代码改动"}`, "info");
    }

    const idle = turn.acted ? 0 : current.idle + 1;
    if (idle >= MAX_IDLE) {
      return pause(current, `连续 ${idle} 轮无动作`, `goal 已暂停：连续 ${idle} 轮没有工具调用。/goal resume 继续，/goal done 结束`);
    }
    continueRun(current, nudge(current), idle);
  });

  // 计时器随进程消亡：会话启动时读到 waiting，说明等的那次唤醒已经丢了，改为本轮结束后直接续跑。
  const restore = (ctx: any) => {
    ui = ctx.ui;
    clearStaged();
    const branch = ctx.sessionManager?.getBranch?.() ?? [];
    waitFrom = withoutReceipts(branch, 0).out.length;
    rawAt = branch.length;
    resumePending = false;
    const stored = readGoal(branch);
    goal = stored;
    if (stored?.status === "waiting") {
      goal = save({ ...stored, status: "active", reason: "唤醒随进程重启丢失" });
      notify("goal：等待中的唤醒随进程重启丢失，下一条消息结束后继续续跑", "warning");
      return;
    }
    render();
  };
  pi.on("tool_execution_start", (event: any) => {
    if (!event?.parentToolCallId || !event.toolCallId) return;
    const root = nestedParents.get(event.parentToolCallId) ?? event.parentToolCallId;
    nestedParents.set(event.toolCallId, root);
    stageMap(root).set(event.toolCallId, { name: event.toolName, args: event.args ?? {} });
  });
  pi.on("tool_execution_end", (event: any) => {
    if (!event?.parentToolCallId || !event.toolCallId) return;
    const root = nestedParents.get(event.toolCallId) ?? nestedParents.get(event.parentToolCallId) ?? event.parentToolCallId;
    nestedParents.delete(event.toolCallId);
    const map = stageMap(root);
    const prev = map.get(event.toolCallId);
    map.set(event.toolCallId, {
      ...prev,
      name: prev?.name ?? event.toolName,
      isError: Boolean(event.isError),
      details: event.result?.details,
      resultText: event.result?.content?.find((p: any) => p.type === "text")?.text,
    });
  });
  pi.on("message_end", (event: any) => {
    const m = event?.message;
    if (m?.role !== "toolResult" || !m.toolCallId) return;
    const map = stagedNested.get(m.toolCallId);
    if (!map) return;
    nestedByMessage.set(m, map);
    stagedNested.delete(m.toolCallId);
  });
  pi.on("session_start", (_event, ctx: any) => restore(ctx));
  pi.on("session_tree", (_event, ctx: any) => restore(ctx));
  pi.on("session_shutdown", () => {
    goal = null;
    clearStaged();
  });
}
