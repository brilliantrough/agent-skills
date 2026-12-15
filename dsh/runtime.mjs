import { existsSync, realpathSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { createUserMessage } from "@deepseek-ai/dsh-llm";
import { defineTool } from "@deepseek-ai/dsh-tools";

export const name = "agent-skills-runtime-dsh";
export const inject = ["agents", "commands", "tools"];
const textBlocks = text => [{ type: "text", text }];
const output = { schema: { type: "string" }, render: (_args, text) => textBlocks(text) };

function recipient(agent) {
  const session = agent?.session;
  if (!session?.header.cwd || session.header.origin === "subagent") throw new Error("共享提醒需要有工作目录的主会话");
  return { host: "dsh", sessionID: session.id, projectRoot: realpathSync(session.header.cwd) };
}

export async function apply(ctx) {
  // 未选共享调度时由 pi2dsh 提供 later，即使别的宿主安装了服务也不接管。
  if (existsSync(new URL("./pi/later.ts", import.meta.url))) return;
  const runtime = join(process.env.XDG_DATA_HOME || join(homedir(), ".local/share"), "agent-skills/agent-runtime");
  const { callRuntimeTool, pollInbox } = await import(pathToFileURL(join(runtime, "lib/client.mjs")).href);
  const { parseCommandArgs, trustTarget } = await import(pathToFileURL(join(runtime, "gpu-watch/core.mjs")).href);
  const monitors = new Map();
  function monitor(agent) {
    const { session } = agent;
    if (monitors.has(agent) || session.header.origin === "subagent" || !session.header.cwd || !existsSync(session.header.cwd)) return;
    const controller = new AbortController();
    const { signal } = controller;
    monitors.set(agent, controller);
    void pollInbox(recipient(agent), signal, async (event, renew) => {
      const source = { kind: "agent-runtime", eventID: event.id };
      const { promise, resolve, reject } = Promise.withResolvers();
      const off = ctx.on("session/event", (target, entry) => {
        if (target === session && entry.type === "user/message" && entry.data.source?.kind === source.kind &&
            entry.data.source.eventID === event.id) resolve();
      });
      const cancel = () => reject(new Error("DSH 会话已关闭"));
      signal.addEventListener("abort", cancel, { once: true });
      const timer = setInterval(() => renew().catch(reject), 20_000);
      try {
        agent.followup(createUserMessage({ content: textBlocks(event.text), source }));
        await promise;
      } finally {
        clearInterval(timer);
        signal.removeEventListener("abort", cancel);
        off();
      }
    });
  }
  ctx.on("agent/created", ({ agent }) => monitor(agent));
  ctx.on("agent/disposed", ({ agent }) => {
    monitors.get(agent)?.abort();
    monitors.delete(agent);
  });
  ctx.on("dispose", () => { for (const controller of monitors.values()) controller.abort(); });
  for (const agent of ctx.agents.list()) monitor(agent);

  async function call(tool, args, { agent, signal }) {
    signal.throwIfAborted();
    return (await callRuntimeTool(tool, args, recipient(agent))).content;
  }
  ctx.tools.register(defineTool({
    name: "later",
    description: "为当前会话排程（delay 如 30m，prompt 为提醒正文）、列出或取消提醒。",
    parameters: {
      action: { type: "string", enum: ["schedule", "list", "cancel"] },
      delay: { type: "string" }, prompt: { type: "string" },
      id: { type: "integer" }, all: { type: "boolean" },
    },
    output,
    execute: (args, exec) => call("later", args, exec),
  }));
  ctx.tools.register(defineTool({
    name: "gpu_watch",
    description: "按当前项目规则监测空卡或单次检查。自定义探针必须先由用户信任。",
    parameters: {
      action: { type: "string", enum: ["start", "check", "stop", "status"], required: true },
      target: { type: "string" }, probe: { type: "string" }, interval: { type: "string" },
    },
    output,
    execute: (args, exec) => call("gpu_watch", args, exec),
  }));
  ctx.commands.register({
    name: "later",
    description: "管理当前 DSH 会话的共享提醒",
    input: { hint: "<delay> <prompt> | list | cancel <id|all>" },
    async handler(exec) {
      const line = exec.rawInput.trim();
      const [, delay, prompt] = line.match(/^(\S+)\s+([\s\S]+)$/) ?? [];
      let input;
      if (line === "list") input = { action: "list" };
      else if (delay === "cancel") input = prompt === "all" ? { action: "cancel", all: true } : { action: "cancel", id: Number(prompt) };
      else if (delay) input = { delay, prompt, scheduledBy: "user" };
      else return { kind: "error", text: "用法：/later <delay> <prompt>、/later list 或 /later cancel <id|all>" };
      return { kind: "success", text: await call("later", input, exec) };
    },
  });
  ctx.commands.register({
    name: "gpu-watch",
    description: "管理当前 DSH 会话的空卡监测；仅用户命令可授权探针",
    input: { hint: "status | on [target] [interval] | trust [target|probe path] | now [target] | off" },
    async handler(exec) {
      const { sub, ...args } = parseCommandArgs(exec.rawInput);
      if (sub === "help") return { kind: "error", text: "用法：/gpu-watch status|on|trust|now|off" };
      if (sub === "trust") {
        const { projectRoot: cwd } = recipient(exec.agent);
        return { kind: "success", text: trustTarget({ cwd, ...args }).text };
      }
      return { kind: "success", text: await call("gpu_watch", { action: sub, ...args }, exec) };
    },
  });
}
