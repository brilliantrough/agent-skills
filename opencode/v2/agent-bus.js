import { randomUUID } from "node:crypto";

const RATE_LIMIT = 10;
const RATE_WINDOW = 60_000;
const CHAIN_MAX = 6;
const QUEUE_CAP = 20;
const TEXT_MAX = 8_000;
const TOOL_OPTIONS = { codemode: false };

const singleLine = (text) => text.replace(/[\r\n]+/g, " ").trim();
const title = (session) => singleLine(session.title ?? "") || `primary@${session.id.slice(0, 8)}`;
const role = (session, agent = session.agent) => session.parentID ? `subagent:${singleLine(agent ?? "") || "unknown"}` : "primary";
const labels = (sessions) => sessions.map((session) => `• ${title(session)} (${session.id})`).join("\n");

async function listSessions(session) {
  const sessions = new Map();
  let cursor;
  do {
    const page = await session.list({ archived: false, cursor });
    for (const item of page.data) sessions.set(item.id, item);
    cursor = page.cursor.next;
  } while (cursor);
  return sessions;
}

async function replyDepth(session, sessionID, replyTo) {
  if (!replyTo) return 1;
  for (const message of await session.context({ sessionID })) {
    if (message.type === "synthetic" && message.id === `msg_${replyTo}` && Number.isInteger(message.metadata?.agentBusChain)) {
      return message.metadata.agentBusChain + 1;
    }
    if (message.type !== "assistant") continue;
    const match = message.content.find((part) => part.type === "tool" && part.name === "agent_send" &&
      part.state.status === "completed" && !part.state.metadata?.isError && part.state.metadata?.messageId === replyTo);
    if (match) return match.state.metadata.chain + 1;
  }
  return 1;
}

export default {
  id: "agent-skills.agent-bus",
  async setup({ tool, session, event }) {
    const sent = new Map();
    const queued = new Map();

    const registration = await tool.transform((editor) => {
      editor.add({
        name: "agent_list",
        description: "List the unarchived OpenCode sessions you can message, including primary agents and nested subagents, with their id, title, role, parent, status and model.",
        input: { type: "object", additionalProperties: false },
        options: TOOL_OPTIONS,
        async execute(_, { sessionID, agent }) {
          const sessions = await listSessions(session);
          if (!sessions.has(sessionID)) sessions.set(sessionID, await session.get({ sessionID }));
          const rows = Array.from(sessions.values(), (item) => {
            const self = item.id === sessionID;
            const status = (item.time?.busy ?? -Infinity) > (item.time?.idle ?? -Infinity) ? "busy" : "idle";
            const model = item.model ? `${item.model.providerID}/${item.model.id}` : "?";
            const parent = item.parentID ? ` · parent: ${item.parentID}` : "";
            return `• ${title(item)}${self ? " (self)" : ""}\n  id: ${item.id}\n  role: ${role(item, self ? agent : undefined)}${parent}\n  status: ${status} · model: ${model}`;
          });
          return { content: rows.join("\n") };
        },
      });

      editor.add({
        name: "agent_send",
        description: "Send an agent message to another OpenCode session by its id (see agent_list) or title. Default steer: delivered before its next model step without stopping its current tool. Queue: delivered after its current work ends. Use for coordination; when replying, pass the incoming Message-Id as reply_to to limit the chain to six hops.",
        input: {
          type: "object",
          properties: {
            to: { type: "string", description: "Target agent id or title from agent_list" },
            text: { type: "string", description: "Message body, up to 8000 characters" },
            mode: { type: "string", enum: ["steer", "queue"], description: "Delivery mode; defaults to steer" },
            reply_to: { type: "string", description: "Message-Id of the agent message being replied to" },
          },
          required: ["to", "text"],
          additionalProperties: false,
        },
        options: TOOL_OPTIONS,
        async execute({ to, text, mode = "steer", reply_to }, { sessionID, agent, progress }) {
          const details = { mode };
          const fail = async (message) => {
            // V2 preserves progress metadata on the failed tool state.
            await progress({ ...details, isError: true });
            throw Object.assign(new Error(`agent_send 失败：${message}`), { details, isError: true });
          };
          const address = to.trim();
          if (address === sessionID) return fail("不能给自己发消息");
          if (!text.trim()) return fail("消息为空");
          if (text.length > TEXT_MAX) return fail(`消息过长（${text.length} > ${TEXT_MAX} 字符）`);

          let inboxID;
          try {
            const sessions = await listSessions(session);
            const from = sessions.get(sessionID) ?? await session.get({ sessionID });
            const peers = Array.from(sessions.values()).filter((item) => item.id !== sessionID);
            let target = sessions.get(address);
            if (!target) {
              const key = singleLine(address).toLowerCase();
              if (key === title(from).toLowerCase()) return fail("不能给自己发消息");
              const matches = peers.filter((item) => title(item).toLowerCase() === key);
              if (matches.length > 1) return fail(`「${to}」匹配多个 agent，请用完整 id：\n${labels(matches)}`);
              if (!matches.length) return fail(`没有匹配「${to}」的 agent。可用：\n${labels(peers)}`);
              target = matches[0];
            }

            const replyTo = singleLine(reply_to ?? "");
            const chain = await replyDepth(session, sessionID, replyTo);
            details.chain = chain;
            if (chain > CHAIN_MAX) return fail(`回复链已达 ${CHAIN_MAX} 跳上限，停止来回`);
            const now = Date.now();
            const recent = (sent.get(sessionID) ?? []).filter((time) => now - time < RATE_WINDOW);
            if (recent.length >= RATE_LIMIT) return fail(`发送过于频繁（每分钟最多 ${RATE_LIMIT} 条），稍后再试`);
            if (mode === "queue" && queued.size >= QUEUE_CAP) {
              return fail(`本地排队已满（${QUEUE_CAP}）`);
            }

            const messageId = randomUUID();
            details.messageId = messageId;
            inboxID = `msg_${messageId}`;
            const who = title(target);
            const description = `[agent-message] from ${title(from)} (${from.id}, ${role(from, agent)}) → ${target.id}`;
            const message = [description, `Message-Id: ${messageId}`, `Chain: ${chain}${replyTo ? ` (in-reply-to ${replyTo})` : ""}`, "", text].join("\n");
            sent.set(sessionID, [...recent, now]);
            // Reserve before native admission: an idle target can consume the item before synthetic returns.
            if (mode === "queue") queued.set(inboxID, target.id);
            await session.synthetic({
              sessionID: target.id, id: inboxID, text: message, description, delivery: mode, metadata: { agentBusChain: chain },
            });
            return {
              content: `已发送给 ${who}（message ${messageId}） · chain ${chain} · 已进入对方收件箱（${mode}）`,
              details, metadata: details,
            };
          } catch (error) {
            queued.delete(inboxID);
            return fail(error instanceof Error ? error.message : String(error));
          }
        },
      });
    });

    const abort = new AbortController();
    const watch = (async () => {
      const types = ["session.inbox.delivered", "session.inbox.cancelled", "session.deleted"];
      for await (const item of event.subscribe({ types, signal: abort.signal })) {
        if (item.type === "session.deleted") {
          sent.delete(item.data.sessionID);
          for (const [id, targetID] of queued) {
            if (targetID === item.data.sessionID) queued.delete(id);
          }
        } else {
          queued.delete(item.data.inboxID);
        }
      }
    })().catch((error) => { if (!abort.signal.aborted) console.error("[agent-bus] inbox event capture failed", error); });
    return async () => { abort.abort(); await watch; await registration.dispose(); };
  },
};
