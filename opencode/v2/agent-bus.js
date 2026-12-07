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

const PAGE = 50;
const isID = (value) => value.startsWith("ses_");
async function getSession(session, id, subject = "会话") {
  const item = await session.get({ sessionID: id }).catch(() => undefined);
  if (!item || item.time?.archived != null) throw new Error(`${subject}不存在、已归档或暂不可访问`);
  return item;
}

async function tree(session, from) {
  let root = from;
  const ancestors = new Set();
  while (root.parentID) {
    if (ancestors.has(root.id)) throw new Error("父级关系无法确认");
    ancestors.add(root.id);
    // Archiving a parent does not archive its children or remove their parentID.
    root = await session.get({ sessionID: root.parentID }).catch(() => undefined);
    if (!root) throw new Error("父级关系无法确认");
  }
  const nodes = new Map([[root.id, root]]);
  const visible = () => [...nodes.values()].slice(0, PAGE).filter(item => item.time?.archived == null);
  for (const node of nodes.values()) {
    let cursor;
    do {
      const page = await session.list({ parentID: node.id, limit: PAGE, cursor })
        .catch(() => { throw new Error("本树名单读取失败，请重试"); });
      for (const child of page.data) {
        if (child.parentID !== node.id) throw new Error("本树查询结果不一致");
        nodes.set(child.id, child);
        if (nodes.size > PAGE) return { rows: visible(), truncated: true };
      }
      cursor = page.cursor.next;
    } while (cursor);
  }
  return { rows: visible(), truncated: false };
}

async function replyDepth(session, sessionID, replyTo, chainById) {
  if (!replyTo) return 1;
  if (chainById?.has(replyTo)) return chainById.get(replyTo) + 1;
  for (const message of await session.context({ sessionID })) {
    if (message.type === "synthetic" && message.id === `msg_${replyTo}` && Number.isInteger(message.metadata?.agentBusChain)) {
      return message.metadata.agentBusChain + 1;
    }
    if (message.type !== "assistant") continue;
    const match = message.content.find((part) => part.type === "tool" && (part.name === "agent_send" || part.name === "agent_wait") &&
      part.state.status === "completed" && !part.state.metadata?.isError && part.state.metadata?.messageId === replyTo &&
      Number.isInteger(part.state.metadata?.chain));
    if (match) return match.state.metadata.chain + 1;
  }
  return 1;
}

export default {
  id: "agent-skills.agent-bus",
  async setup({ tool, session, event }) {
    const abort = new AbortController();
    const sent = new Map();
    const queued = new Map();
    const waiters = new Map(); // sessionID -> Array<{ resolve, timer, cleanup }>
    const inflight = new Map(); // inboxID -> { sessionID, messageId, notified }
    const chainById = new Map(); // messageId -> chain
    const recordChain = (id, chain) => {
      chainById.set(id, chain);
      while (chainById.size > 500) chainById.delete(chainById.keys().next().value);
    };
    const clearWaiters = (sessionID, value = null) => {
      const list = waiters.get(sessionID);
      if (!list?.length) return [];
      waiters.delete(sessionID);
      for (const w of list) {
        clearTimeout(w.timer);
        w.cleanup();
      }
      if (value !== false) {
        for (const w of list) w.resolve(value);
      }
      return list;
    };

    const registration = await tool.transform((editor) => {
      editor.add({
        name: "agent_list",
        description: "List teammates in this session tree. Copy to for a teammate, or use .. for your direct parent. For cross-tree discovery use scope=all; repeat scope and cursor to continue.",
        input: { type: "object", properties: {
          scope: { type: "string", enum: ["tree", "all"] },
          cursor: { type: "string", description: "Next page cursor from scope=all" },
        }, additionalProperties: false },
        options: TOOL_OPTIONS,
        async execute({ scope = "tree", cursor }, { sessionID, agent }) {
          const from = await getSession(session, sessionID);
          let rows, truncated = false, next;
          if (scope === "all") {
            if (cursor !== undefined && (!cursor.startsWith("all:") || cursor.length === 4)) throw new Error("全域游标无效");
            const page = await session.list({ archived: false, limit: PAGE, cursor: cursor?.slice(4) }).catch(() => { throw new Error("全域名单读取失败，请重新列出"); });
            rows = page.data.filter(item => item.time?.archived == null);
            next = page.cursor.next;
          } else {
            if (cursor !== undefined) throw new Error("游标仅用于显式全域名单");
            ({ rows, truncated } = await tree(session, from));
          }
          const lines = rows.map(item => {
            const self = item.id === sessionID, label = title(item);
            const to = scope === "all" ? item.id : item.id === from.parentID ? ".."
              : truncated || label === ".." || isID(label) || rows.filter(x => title(x).toLowerCase() === label.toLowerCase()).length !== 1 ? item.id : label;
            const status = (item.time?.busy ?? -Infinity) > (item.time?.idle ?? -Infinity) ? "busy" : item.time?.idle != null ? "idle（上次运行已结束）" : "unknown";
            const model = item.model ? `${item.model.providerID}/${item.model.id}` : "?";
            const parent = item.parentID ? ` · parent: ${item.parentID}` : "";
            return `• ${label}${self ? " (self)" : ""}\n  id: ${item.id}${self ? "" : `\n  to: ${JSON.stringify(to)}`}\n  role: ${role(item, self ? agent : undefined)}${parent}\n  status: ${status} · model: ${model}`;
          });
          if (next) lines.push(`cursor: all:${next}`);
          if (truncated) lines.push("本树超过 50 个节点，仅显示前 50 项中的未归档会话；请用完整 ID 或显式列全域名单");
          if (!truncated && !cursor && !next && !rows.some(x => x.id !== sessionID)) lines.push("没有其他可寻址的 agent");
          return { content: lines.join("\n") || "已到名单末页" };
        },
      });

      editor.add({
        name: "agent_wait",
        description:
          "Block until the next agent message addressed to this session arrives (returned in full as this tool's result) or the timeout elapses. " +
          "Use it in peer/team collaboration to wait for a teammate's reply instead of ending your turn (once a subagent turn ends and goes idle, replies wait unconsumed). " +
          "Up to 200 seconds per call; call again within your budget if needed.",
        input: {
          type: "object",
          properties: {
            timeout_s: { type: "number", description: "Max seconds to wait (1-200, default 60)" },
          },
          additionalProperties: false,
        },
        options: TOOL_OPTIONS,
        async execute(args, { sessionID, signal }) {
          const seconds = Math.min(200, Math.max(1, Math.round(Number(args?.timeout_s ?? 60))));
          const now = Date.now();
          for (const [id, entry] of inflight) {
            if (now - entry.at > 30_000) { inflight.delete(id); continue; }
            if (entry.sessionID === sessionID && !entry.notified) {
              entry.notified = true;
              const details = { messageId: entry.messageId, pending: true };
              return {
                content: `来信 ${entry.messageId} 已进入本会话收件箱，宿主受理后正文将在下一次模型请求进入`,
                details, metadata: details,
              };
            }
          }
          if (signal?.aborted || abort.signal.aborted) {
            const details = { aborted: true };
            return { content: "等待已取消", details, metadata: details };
          }
          const result = await new Promise((resolve) => {
            const list = waiters.get(sessionID) ?? [];
            waiters.set(sessionID, list);
            let settled = false;
            const waiter = { resolve: (v) => { if (!settled) { settled = true; resolve(v); } }, timer: null, cleanup: () => {} };
            const finish = (value) => {
              if (settled) return;
              settled = true;
              const arr = waiters.get(sessionID);
              if (arr) {
                const idx = arr.indexOf(waiter);
                if (idx >= 0) arr.splice(idx, 1);
                if (!arr.length) waiters.delete(sessionID);
              }
              clearTimeout(waiter.timer);
              waiter.cleanup();
              resolve(value);
            };
            const onAbort = () => finish(null);
            waiter.timer = setTimeout(() => finish(null), seconds * 1000);
            waiter.cleanup = () => {
              signal?.removeEventListener("abort", onAbort);
              abort.signal.removeEventListener("abort", onAbort);
            };
            signal?.addEventListener("abort", onAbort, { once: true });
            abort.signal.addEventListener("abort", onAbort, { once: true });
            list.push(waiter);
          });
          if (!result || result.aborted) {
            const aborted = Boolean(result?.aborted || signal?.aborted || abort.signal.aborted);
            const details = aborted ? { aborted: true } : { timedOut: true };
            return { content: aborted ? "等待已取消" : `超时：${seconds}s 内没有新来信`, details, metadata: details };
          }
          if ("consumedId" in result) {
            const details = { messageId: result.consumedId };
            return { content: `来信 ${result.consumedId} 已交由同批的另一个 agent_wait 返回，不重复`, details, metadata: details };
          }
          const details = { messageId: result.messageId, chain: result.chain };
          return { content: `收到来信：\n${result.text}`, details, metadata: details };
        },
      });

      editor.add({
        name: "agent_send",
        description: "Send to your direct parent with .., or copy to from agent_list. Only full session IDs can cross trees. Default steer: delivered before its next model step without stopping its current tool; queue waits until its current work ends (a recipient waiting in agent_wait receives either mode immediately). Use for coordination; when replying, pass the incoming Message-Id as reply_to to limit the chain to six hops.",
        input: {
          type: "object",
          properties: {
            to: { type: "string", description: "Direct parent: ..; teammate: copy to from agent_list; cross-tree: full ID" },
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
          if (!address) return fail("目标地址为空");
          if (address === sessionID) return fail("不能给自己发消息");
          if (!text.trim()) return fail("消息为空");
          if (text.length > TEXT_MAX) return fail(`消息过长（${text.length} > ${TEXT_MAX} 字符）`);

          let inboxID;
          try {
            const from = await getSession(session, sessionID);
            let target;
            if (address === "..") {
              if (!from.parentID) return fail("当前是根会话，没有父级");
              target = await getSession(session, from.parentID, "直属父级");
            } else if (isID(address)) {
              target = await getSession(session, address);
            } else {
              const { rows, truncated } = await tree(session, from);
              if (truncated) return fail("名单不完整，请用完整 id");
              const key = singleLine(address).toLowerCase();
              const matches = rows.filter(item => title(item).toLowerCase() === key);
              if (matches.length > 1) return fail(`同树标题重名，请用完整 id：\n${labels(matches)}`);
              if (!matches.length) return fail("本树内没有匹配的目标；请重新调用 agent_list");
              target = matches[0];
            }
            if (target.id === sessionID) return fail("不能给自己发消息");

            const replyTo = singleLine(reply_to ?? "");
            const chain = await replyDepth(session, sessionID, replyTo, chainById);
            details.chain = chain;
            if (chain > CHAIN_MAX) return fail(`回复链已达 ${CHAIN_MAX} 跳上限，停止来回`);
            const now = Date.now();
            const recent = (sent.get(sessionID) ?? []).filter((time) => now - time < RATE_WINDOW);
            if (recent.length >= RATE_LIMIT) return fail(`发送过于频繁（每分钟最多 ${RATE_LIMIT} 条），稍后再试`);
            const activeWaiters = waiters.get(target.id);
            if (!activeWaiters?.length && mode === "queue" && queued.size >= QUEUE_CAP) {
              return fail(`本地排队已满（${QUEUE_CAP}）`);
            }

            const messageId = randomUUID();
            details.messageId = messageId;
            inboxID = `msg_${messageId}`;
            const who = title(target);
            const description = `[agent-message] from ${title(from)} (${from.id}, ${role(from, agent)}) → ${target.id}`;
            const message = [description, `Message-Id: ${messageId}`, `Chain: ${chain}${replyTo ? ` (in-reply-to ${replyTo})` : ""}`, "", text].join("\n");
            sent.set(sessionID, [...recent, now]);
            recordChain(messageId, chain);

            if (activeWaiters?.length) {
              const [first, ...rest] = clearWaiters(target.id, false);
              first.resolve({ text: message, messageId, chain });
              for (const w of rest) w.resolve({ consumedId: messageId });
              details.deliveredDirect = true;
              return {
                content: `已发送给 ${who}（message ${messageId}） · chain ${chain} · 对方正在 agent_wait，已直接送达`,
                details, metadata: details,
              };
            }

            // Reserve before native admission: an idle target can consume the item before synthetic returns.
            if (mode === "queue") queued.set(inboxID, target.id);
            if (mode === "steer") {
              inflight.set(inboxID, { sessionID: target.id, messageId, at: now, notified: false });
              while (inflight.size > 64) inflight.delete(inflight.keys().next().value);
            }
            await session.synthetic({
              sessionID: target.id, id: inboxID, text: message, description, delivery: mode, metadata: { agentBusChain: chain },
            });
            return {
              content: `已发送给 ${who}（message ${messageId}） · chain ${chain} · 已进入对方收件箱（${mode}）`,
              details, metadata: details,
            };
          } catch (error) {
            queued.delete(inboxID);
            inflight.delete(inboxID);
            return fail(error instanceof Error ? error.message : String(error));
          }
        },
      });
    });

    const watch = (async () => {
      const types = ["session.inbox.delivered", "session.inbox.cancelled", "session.deleted"];
      for await (const item of event.subscribe({ types, signal: abort.signal })) {
        if (item.type === "session.deleted") {
          sent.delete(item.data.sessionID);
          clearWaiters(item.data.sessionID, { aborted: true });
          for (const [id, targetID] of queued) {
            if (targetID === item.data.sessionID) queued.delete(id);
          }
          for (const [id, entry] of inflight) {
            if (entry.sessionID === item.data.sessionID) inflight.delete(id);
          }
        } else {
          queued.delete(item.data.inboxID);
          inflight.delete(item.data.inboxID);
        }
      }
    })().catch((error) => { if (!abort.signal.aborted) console.error("[agent-bus] inbox event capture failed", error); });
    return async () => {
      abort.abort();
      for (const sid of [...waiters.keys()]) clearWaiters(sid, null);
      await watch;
      await registration.dispose();
    };
  },
};
