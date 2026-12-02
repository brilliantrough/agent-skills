import assert from "node:assert/strict";
import { EventEmitter, on } from "node:events";
import { setImmediate } from "node:timers/promises";
import bus from "../opencode/v2/agent-bus.js";

const root = { id: "ses_root", title: "主会话", time: { idle: 1 } };
const worker = {
  id: "ses_worker", title: "Worker", parentID: root.id, agent: "explore",
  time: { busy: 2, idle: 1 }, model: { providerID: "test", id: "mock" },
};
const peer = { id: "ses_peer", title: "Peer", parentID: root.id, agent: "general" };
const nested = { id: "ses_nested", parentID: worker.id };
const sessions = [root, worker, peer, nested];
const calls = [];
const history = new Map();
const tools = new Map();
const events = new EventEmitter();
let failedTarget;
const stop = await bus.setup({
  tool: {
    transform(register) {
      register({ add: (tool) => tools.set(tool.name, tool) });
      return { dispose: () => tools.clear() };
    },
  },
  event: {
    async *subscribe({ signal, types }) {
      for await (const [event] of on(events, "event", { signal })) {
        if (types.includes(event.type)) yield event;
      }
    },
  },
  session: {
    async get({ sessionID }) { return sessions.find(({ id }) => id === sessionID); },
    async list({ archived, cursor }) {
      assert.equal(archived, false);
      return cursor ? { data: sessions.slice(2), cursor: {} } : { data: sessions.slice(0, 2), cursor: { next: "next" } };
    },
    async context({ sessionID }) { return history.get(sessionID) ?? []; },
    async synthetic(input) {
      calls.push(input);
      if (input.sessionID === failedTarget) throw new Error("test delivery failed");
      if (input.delivery === "steer") {
        history.set(input.sessionID, [...(history.get(input.sessionID) ?? []), { ...input, type: "synthetic" }]);
      }
      return { id: input.id, type: "synthetic", sessionID: input.sessionID, delivery: input.delivery };
    },
  },
});

const updates = [];
const run = (name, sender, args = {}) => tools.get(name).execute(args, {
  sessionID: sender.id, agent: sender.agent, progress: async (metadata) => updates.push(metadata),
});
const send = (sender, to, args = {}) => run("agent_send", sender, { to, text: "消息", ...args });
const fail = async (result, message, metadata = {}) => {
  await assert.rejects(result, (error) => {
    assert.equal(error.message, `agent_send 失败：${message}`);
    assert.equal(error.isError, true);
    assert.deepEqual(error.details, { mode: "steer", ...metadata });
    assert.deepEqual(updates.at(-1), { ...error.details, isError: true });
    return true;
  });
};

const realNow = Date.now;
let now = realNow();
Date.now = () => now;
try {
  const list = (await run("agent_list", worker)).content;
  assert.equal(list, [
    "• 主会话\n  id: ses_root\n  role: primary\n  status: idle · model: ?",
    "• Worker (self)\n  id: ses_worker\n  role: subagent:explore · parent: ses_root\n  status: busy · model: test/mock",
    "• Peer\n  id: ses_peer\n  role: subagent:general · parent: ses_root\n  status: idle · model: ?",
    "• primary@ses_nest\n  id: ses_nested\n  role: subagent:unknown · parent: ses_worker\n  status: idle · model: ?",
  ].join("\n"));

  const first = await send(worker, "Peer", { text: "第一行\n第二行" });
  const { messageId } = first.details;
  assert.match(messageId, /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/);
  assert.deepEqual(first.details, { messageId, chain: 1, mode: "steer" });
  assert.deepEqual(first.metadata, first.details);
  assert.equal(first.content, `已发送给 Peer（message ${messageId}） · chain 1 · 已进入对方收件箱（steer）`);
  assert.equal(calls[0].sessionID, peer.id);
  assert.equal(calls[0].delivery, "steer");
  assert.match(calls[0].description, /Worker/);
  assert.equal(calls[0].text, `[agent-message] from Worker (ses_worker, subagent:explore) → ses_peer\nMessage-Id: ${messageId}\nChain: 1\n\n第一行\n第二行`);

  let reply = messageId;
  for (let chain = 2; chain <= 6; chain++) {
    const [from, to] = chain % 2 === 0 ? [peer, worker] : [worker, peer];
    const result = await send(from, to.id, { reply_to: reply });
    assert.equal(result.details.chain, chain);
    assert.ok(calls.at(-1).text.includes(`\nChain: ${chain} (in-reply-to ${reply})\n\n`));
    reply = result.details.messageId;
  }
  await fail(send(worker, peer.id, { reply_to: reply }), "回复链已达 6 跳上限，停止来回", { chain: 7 });
  await fail(send(worker, worker.id), "不能给自己发消息");
  await fail(send(worker, worker.title), "不能给自己发消息");
  await fail(send(worker, "ghost"), "没有匹配「ghost」的 agent。可用：\n• 主会话 (ses_root)\n• Peer (ses_peer)\n• primary@ses_nest (ses_nested)");
  await fail(send(worker, peer.id, { text: "x".repeat(8001) }), "消息过长（8001 > 8000 字符）");
  assert.equal(calls.length, 6);

  failedTarget = root.id;
  await assert.rejects(send(nested, root.id), { message: "agent_send 失败：test delivery failed" });
  assert.deepEqual(updates.at(-1), { messageId: calls.at(-1).id.slice(4), chain: 1, mode: "steer", isError: true });
  failedTarget = undefined;
  assert.equal((await send(nested, root.id, { text: "x".repeat(8000) })).details.chain, 1);
  assert.match(calls.at(-1).text, /^\[agent-message\] from primary@ses_nest \(ses_nested, subagent:unknown\) → ses_root/);

  now += 60_001;
  const firstQueued = (await send(root, worker.id, { mode: "queue" })).details.messageId;
  for (let i = 1; i < 10; i++) await send(root, worker.id, { mode: "queue" });
  for (let i = 0; i < 10; i++) await send(peer, worker.id, { mode: "queue" });
  assert.equal(calls.at(-1).delivery, "queue");
  await fail(send(root, peer.id), "发送过于频繁（每分钟最多 10 条），稍后再试", { chain: 1 });

  now += 60_001;
  await fail(send(root, worker.id, { mode: "queue" }), "本地排队已满（20）", { mode: "queue", chain: 1 });
  events.emit("event", { type: "session.inbox.delivered", data: { sessionID: worker.id, inboxID: `msg_${firstQueued}` } });
  await setImmediate();
  assert.equal((await send(root, worker.id, { mode: "queue" })).details.mode, "queue");
} finally {
  Date.now = realNow;
  await stop();
}
assert.equal(tools.size, 0);
console.log("PASS OpenCode agent-bus: discovery, native delivery, headers, reply chain, rate and queue limits");
