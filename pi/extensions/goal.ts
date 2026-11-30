// goal — 无人值守续跑：/goal <目标> 开启后，每轮结束若目标未声明完成，就自动发续跑消息，直到最后一条助手消息的最后一行是 `GOAL DONE`。
// 完成协议：目标期间改过代码却没有成功的独立复核记录（subagent(verification-reviewer) 或 delegate_task(role=review)）时，
// GOAL DONE 只换来一次“先复核”的续跑。止损：连续 3 轮没有工具调用暂停；中止、出错暂停；一次开启最多续跑 30 轮，
// /goal resume 重新计数。等待：本轮结束时仍有有效排程（成功的 later，未被同轮成功的 cancel 撤销；或 bg_run / bg_delegate / 异步 delegate_task）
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
type Call = { id?: string; name: string; args: any; isError?: boolean; resultText?: string };

const TYPE = "agent-skills-goal";
const DONE = "GOAL DONE";
const MAX_CONTINUES = 30;
const MAX_IDLE = 3;
// 每次开启一个新 id：连续两次 /goal 落在同一毫秒时，审计窗口仍只含本次目标的调用
const newId = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
const PROTOCOL = [
  `续跑协议：本轮结束后若目标未完成，扩展会自动发消息让你继续，直到你在最后单独一行写 \`${DONE}\`。`,
  '声明完成前按项目标准档完成验证与独立复核（Pi：subagent({ agent: "verification-reviewer", task, async: false })）。',
  "需要长时间等待时用 later / bg_run 排好唤醒再结束本轮，不要 sleep 或轮询；撞到硬边界就写明阻塞并结束，不要空转。",
].join("\n");

// 工具结果按 toolCallId 归到调用上；调用只有拿到 isError === false 的结果时才算成功
// （Pi 1.7 的 agent core 成功时显式写 isError: false；没有结果——模型输出调用后以错误结束、工具没执行——或出错的调用一律不算）。
const succeeded = (call: Call) => call.isError === false;
const callOf = (part: any): Call => ({ id: part.id, name: part.name, args: part.arguments ?? {} });
function withResults(calls: Call[], entries: any[]): Call[] {
  const results = new Map<string, { isError?: boolean; resultText?: string }>();
  for (const entry of entries) {
    const message = entry?.message;
    if (entry?.type !== "message" || message?.role !== "toolResult" || !message.toolCallId) continue;
    results.set(message.toolCallId, {
      isError: message.isError === true,
      resultText: (message.content ?? []).map((part: any) => (part.type === "text" ? part.text : "")).join(""),
    });
  }
  return calls.map((call) => ({ ...call, ...(call.id ? results.get(call.id) : {}) }));
}

// 本轮 = 最近一条用户消息之后：整轮的工具调用（按消息时间与 content 顺序，带各自结果）与最后一条助手消息的完整文本、停止原因。
function lastTurn(entries: any[]): { calls: Call[]; text: string; stopReason?: string } {
  const turn: any[] = [];
  let text = "";
  let stopReason: string | undefined;
  let sawLast = false;
  for (const entry of entries.slice().reverse()) {
    if (entry.type !== "message") continue;
    const message = entry.message;
    if (message.role === "user") break;
    turn.push(entry);
    if (message.role !== "assistant" || sawLast) continue;
    sawLast = true;
    stopReason = message.stopReason;
    for (const part of message.content ?? []) if (part.type === "text") text += part.text ?? "";
  }
  const calls = turn
    .reverse()
    .filter((entry) => entry.message.role === "assistant")
    .flatMap((entry) => (entry.message.content ?? []).filter((part: any) => part.type === "toolCall").map(callOf));
  return { calls: withResults(calls, turn), text, stopReason };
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
    if (name.endsWith("delegate_task") && args.mode !== "wait") wake = true;
  }
  return wake || scheduled.size > 0;
}

// 首条目标消息之后、助手调用过且没出错的工具：改过代码的 DONE 必须带独立复核记录。
// 窗口从首条目标消息（以 <goal> 开头的用户消息）算起，忙时登记前后的旧轮调用不计入。
function audit(entries: any[], id: string): { codeEdits: number; reviews: number } {
  const armedAt = entries.findIndex((entry) => entry.type === "custom" && entry.customType === TYPE && entry.data?.id === id);
  const start = entries.findIndex(
    (entry, i) =>
      i > armedAt && entry.type === "message" && entry.message?.role === "user" && String(entry.message.content?.[0]?.text ?? "").startsWith("<goal>"),
  );
  const window = start < 0 ? [] : entries.slice(start);
  const calls = withResults(
    window.flatMap((entry) =>
      entry.type === "message" && entry.message?.role === "assistant"
        ? (entry.message.content ?? []).filter((part: any) => part.type === "toolCall").map(callOf)
        : [],
    ),
    window,
  );
  const count = { codeEdits: 0, reviews: 0 };
  for (const call of calls) {
    // 改动没拿到结果也按改过算（宁可多复核一次）；复核必须明确成功
    if ((call.name === "edit" || call.name === "write") && !/\.md$/i.test(String(call.args.path ?? ""))) count.codeEdits++;
    if (!succeeded(call)) continue;
    if ((call.name === "subagent" && call.args.agent === "verification-reviewer") || (call.name.endsWith("delegate_task") && call.args.role === "review")) {
      count.reviews++;
    }
  }
  return count;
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
  let ui: any;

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
        const resumed = save({ ...current, status: "active", continues: 0, idle: 0, reason: undefined });
        if (!ctx.isIdle()) return;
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
    if (!goal || (goal.status !== "active" && goal.status !== "waiting")) return;
    ui = ctx.ui;
    if (goal.kickoff !== undefined) {
      const pending = goal.kickoff;
      save({ ...goal, status: "active", kickoff: undefined });
      return send(pending);
    }
    // waiting 说明这一轮是唤醒开出来的，结果照常判定，之后按 active 处理
    const current: Goal = { ...goal, status: "active" };
    const entries: any[] = ctx.sessionManager?.getBranch?.() ?? [];
    if (event.aborted) return pause(current, "中止", "goal 已暂停：本轮被中止。/goal resume 继续，/goal stop 结束");

    const turn = lastTurn(entries);
    if (turn.stopReason === "error") return pause(current, "出错", "goal 已暂停：本轮以错误结束（重试已用尽）。/goal resume 继续");
    if (schedulesWake(turn.calls)) return save({ ...current, status: "waiting", idle: 0 });

    const { codeEdits, reviews } = audit(entries, current.id);
    if (lastLine(turn.text) === DONE) {
      if (codeEdits > 0 && reviews === 0) {
        return continueRun(
          current,
          `[goal 续跑 ${current.continues + 1}/${MAX_CONTINUES}] 收到 ${DONE}，但本次目标期间改过代码且没有独立复核记录：` +
            '先按 verification skill 调用 subagent({ agent: "verification-reviewer", task, async: false })（T3 下也可 delegate_task(role="review")），' +
            `处理其结论后再在最后一行写 ${DONE}；角色不可用就如实披露后结束。`,
          0,
        );
      }
      save({ ...current, status: "done" });
      return notify(`goal 完成：续跑 ${current.continues} 轮，${codeEdits === 0 ? "无代码改动" : "已独立复核"}`, "info");
    }

    const idle = turn.calls.length === 0 ? current.idle + 1 : 0;
    if (idle >= MAX_IDLE) {
      return pause(current, `连续 ${idle} 轮无动作`, `goal 已暂停：连续 ${idle} 轮没有工具调用。/goal resume 继续，/goal done 结束`);
    }
    continueRun(current, nudge(current), idle);
  });

  // 计时器随进程消亡：会话启动时读到 waiting，说明等的那次唤醒已经丢了，改为本轮结束后直接续跑。
  const restore = (ctx: any) => {
    ui = ctx.ui;
    const stored = readGoal(ctx.sessionManager?.getBranch?.() ?? []);
    goal = stored;
    if (stored?.status === "waiting") {
      goal = save({ ...stored, status: "active", reason: "唤醒随进程重启丢失" });
      notify("goal：等待中的唤醒随进程重启丢失，下一条消息结束后继续续跑", "warning");
      return;
    }
    render();
  };
  pi.on("session_start", (_event, ctx: any) => restore(ctx));
  pi.on("session_tree", (_event, ctx: any) => restore(ctx));
  pi.on("session_shutdown", () => {
    goal = null;
  });
}
