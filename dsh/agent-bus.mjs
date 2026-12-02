import { randomUUID } from "node:crypto";
import { createUserMessage } from "@deepseek-ai/dsh-llm";
import { defineTool } from "@deepseek-ai/dsh-tools";

export const name = "agent-skills-agent-bus";
export const inject = ["agents", "tools"];

const RATE_WINDOW = 60_000;
const RATE_LIMIT = 10;
const CHAIN_LIMIT = 6;
const TEXT_LIMIT = 8_000;
const FAILURE = "agent_send 失败：";

const textBlocks = (text) => [{ type: "text", text }];

function chainDepth(session, replyTo) {
  if (!replyTo) return 1;
  // 收到的消息和发出的回执都已记入会话日志，恢复会话后仍能接续回复链。
  for (const { type, data } of session.snapshotEvents()) {
    const message = type === "user/message" && data.source.kind === "agent-message" ? data.source
      : type === "tool/result" ? data.meta?.agentBus : undefined;
    if (message?.messageId === replyTo) return message.chain + 1;
  }
  return 1;
}

export function apply(ctx) {
  const sent = [];
  const fail = (reason) => new Error(FAILURE + reason);

  function caller(exec) {
    const agent = exec.agent;
    if (!agent || ctx.agents.get(agent.id) !== agent) throw new Error(`${exec.name} 失败：调用方不是在线 agent`);
    return agent;
  }

  function describe(agent) {
    const { origin, agentPreset, parentSession } = agent.session.header;
    const child = origin === "subagent";
    const label = child ? agentPreset ?? "subagent" : "primary";
    const title = ctx.get("sessionTitle")?.get(agent.session)?.title ?? `${label}@${agent.id.slice(0, 8)}`;
    return { agent, title, role: child ? `subagent:${label}` : label, parent: child ? parentSession : undefined };
  }

  function targetFor(to, sender) {
    const byId = ctx.agents.get(to);
    if (byId) return describe(byId);
    const live = ctx.agents.list().map(describe);
    const key = to.toLowerCase();
    const byLabel = (matches) => live.filter(({ agent, title }) => [agent.id, title].some((label) => matches(label.toLowerCase())));
    const exact = byLabel((label) => label === key);
    const candidates = exact.length || !key ? exact : byLabel((label) => label.startsWith(key));
    if (candidates.length === 1) return candidates[0];
    const lines = (entries) => entries.map(({ agent, title }) => `• ${title} (${agent.id})`).join("\n");
    if (candidates.length) throw fail(`「${to}」匹配多个 agent，请用完整 id：\n${lines(candidates)}`);
    throw fail(`没有匹配「${to}」的 agent。可用：\n${lines(live.filter(({ agent }) => agent !== sender))}`);
  }

  ctx.tools.register(defineTool({
    name: "agent_list",
    description: "List the live agents you can message in this DSH runtime, including their IDs, titles, roles, parent IDs, and status.",
    parameters: {},
    output: { schema: { type: "string" }, render: (_args, text) => textBlocks(text) },
    async execute(_args, exec) {
      const self = caller(exec);
      return ctx.agents.list().map(describe).map(({ agent, title, role, parent }) =>
        `• ${title}${agent === self ? " (self)" : ""}\n  id: ${agent.id}\n  role: ${role}${parent ? ` · parent: ${parent}` : ""}\n  status: ${agent.status ?? "?"} · model: ${agent.options.model ?? "?"}`
      ).join("\n");
    },
  }));

  ctx.tools.register(defineTool({
    name: "agent_send",
    description: "Send a message to a live agent by ID or title from agent_list. Steer (default) delivers at the next step; queue delivers at the next turn. Both wake an idle agent. The message carries your identity; use its Message-Id as reply_to when replying. For coordination, not routine final reports. Limits: 8000 characters, 10 messages per minute, 6 reply hops.",
    parameters: {
      to: { type: "string", required: true, description: "Target ID or title from agent_list" },
      text: { type: "string", required: true, description: "Plain-text message body" },
      mode: { type: "string", enum: ["steer", "queue"] },
      reply_to: { type: "string", description: "Message-Id of the message being replied to" },
    },
    output: {
      schema: { type: "object", additionalProperties: false, properties: {
        messageId: { type: "string", required: true },
        chain: { type: "integer", required: true },
        receipt: { type: "string", required: true },
      } },
      render: (_args, value) => textBlocks(value.receipt),
      presentationMeta: (_args, { messageId, chain }) => ({ agentBus: { messageId, chain } }),
    },
    projectContent(_exec, result) {
      if (result.isError && result.error.message.startsWith(FAILURE)) return textBlocks(result.error.message);
    },
    async execute({ to, text, mode = "steer", reply_to: replyTo }, exec) {
      const sender = caller(exec);
      const target = targetFor(to, sender);
      if (target.agent === sender) throw fail("不能给自己发消息");
      if (!text.trim()) throw fail("消息为空");
      if (text.length > TEXT_LIMIT) throw fail(`消息过长（${text.length} > ${TEXT_LIMIT} 字符）`);
      if (replyTo && /[\r\n]/.test(replyTo)) throw fail("reply_to 必须是单行 Message-Id");
      const now = performance.now();
      for (let i = sent.length - 1; i >= 0; i--) if (now - sent[i].time >= RATE_WINDOW) sent.splice(i, 1);
      if (sent.filter(({ id }) => id === sender.id).length >= RATE_LIMIT) {
        throw fail(`发送过于频繁（每分钟最多 ${RATE_LIMIT} 条），稍后再试`);
      }
      const chain = chainDepth(sender.session, replyTo);
      if (chain > CHAIN_LIMIT) throw fail(`回复链已达 ${CHAIN_LIMIT} 跳上限，停止来回`);

      const { title, role } = describe(sender);
      const messageId = randomUUID();
      const content = [
        `[agent-message] from ${title} (${sender.id}, ${role}) → ${target.agent.id}`,
        `Message-Id: ${messageId}`,
        `Chain: ${chain}${replyTo ? ` (in-reply-to ${replyTo})` : ""}`,
        "",
        text,
      ].join("\n");
      const message = createUserMessage({ content: textBlocks(content), source: {
        kind: "agent-message", form: "relay", senderSessionId: sender.id, messageId, chain,
      } });
      exec.signal.throwIfAborted();
      if (mode === "queue") target.agent.followup(message);
      else target.agent.steer(message);
      sent.push({ id: sender.id, time: now });
      const boundary = mode === "queue" ? "下一轮" : "下一步";
      return { messageId, chain, receipt: `已发送给 ${target.title}（message ${messageId}） · chain ${chain} · 已加入对方队列（${boundary}）` };
    },
  }));
}
