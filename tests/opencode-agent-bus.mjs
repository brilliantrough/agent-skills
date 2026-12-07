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
const other = { id: "ses_other", title: root.title };
const otherPeer = { id: "ses_other_peer", title: peer.title, parentID: other.id };
const sessions = [root, worker, peer, nested, other, otherPeer];
const calls = [];
const history = new Map();
const tools = new Map();
const events = new EventEmitter();
let failedTarget, failPage;
const queries = [];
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
    async list({ archived, parentID, cursor, limit }) {
      queries.push({ parentID, cursor });
      if (failPage && cursor) throw new Error("foreign secret ses_other_peer");
      assert.equal(limit, 50);
      if (!parentID) assert.equal(archived, false);
      const rows = sessions.filter((s) => (archived === undefined || Boolean(s.time?.archived) === archived) && (parentID === undefined || s.parentID === parentID));
      const offset = Number(cursor ?? 0);
      return { data: rows.slice(offset, offset + 2), cursor: { next: offset + 2 < rows.length ? String(offset + 2) : undefined } };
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
const run = (name, sender, args = {}, extra = {}) => tools.get(name).execute(args, {
  sessionID: sender.id, agent: sender.agent, progress: async (metadata) => updates.push(metadata), ...extra,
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
  assert.doesNotMatch(list, /ses_other/, "默认名单不能包含另一棵同名会话树");
  assert.match(list, /• 主会话\n  id: ses_root\n  to: "\.\."/);
  assert.match(list, /Worker \(self\)\n  id: ses_worker\n  role: subagent:explore · parent: ses_root\n  status: busy/);
  assert.match(list, /to: "Peer"[\s\S]*status: unknown/);
  assert.match(list, /idle（上次运行已结束）/);
  assert.ok(queries.length && queries.every(q => q.parentID));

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
  await fail(send(worker, "ghost"), "本树内没有匹配的目标；请重新调用 agent_list");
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

  now += 60_001;
  queries.length = 0;
  await send(nested, ".."); assert.equal(calls.at(-1).sessionID, worker.id);
  await send(otherPeer, ".."); assert.equal(calls.at(-1).sessionID, other.id);
  await send(root, otherPeer.id); assert.equal(calls.at(-1).sessionID, otherPeer.id);
  await fail(send(root, ".."), "当前是根会话，没有父级");
  await fail(send(root, "   "), "目标地址为空");
  await fail(send(root, "ses_missing"), "会话不存在、已归档或暂不可访问");
  assert.equal(queries.length, 0, "父级和完整 ID 直查不扫目录");
  await send(other, "Peer"); assert.equal(calls.at(-1).sessionID, otherPeer.id);
  const firstPage = (await run("agent_list", root, {scope:"all"})).content;
  assert.match(firstPage, /to: "ses_worker"/);
  assert.match(firstPage, /cursor: all:2/);
  assert.doesNotMatch(firstPage, /ses_other/);
  assert.equal(queries.filter(q => !q.parentID).length, 1);
  assert.match((await run("agent_list", root, {scope:"all",cursor:"all:4"})).content, /to: "ses_other_peer"/);
  await assert.rejects(run("agent_list", root, {cursor:"all:2"}), /游标仅用于/);
  worker.time.archived = 1;
  nested.title = peer.title;
  const beforeGap = calls.length;
  const behindArchive = (await run("agent_list", nested)).content;
  assert.match(behindArchive, /id: ses_nested/);
  assert.match(behindArchive, /id: ses_peer/);
  assert.doesNotMatch(behindArchive, /id: ses_worker|to: "Peer"|ses_other/);
  await assert.rejects(send(root, "Peer"), /同树标题重名/);
  await fail(send(nested, ".."), "直属父级不存在、已归档或暂不可访问");
  assert.equal(calls.length, beforeGap, "归档中间父级后两个同名目标都不能收到按标题发送的消息");
  await send(root, nested.id); assert.equal(calls.at(-1).sessionID, nested.id);
  delete worker.time.archived;
  delete nested.title;
  sessions.push({ id:"ses_twin", title:"Peer", parentID:root.id });
  const beforeFailures = calls.length;
  await assert.rejects(send(root,"Peer"), e => /同树标题重名/.test(e.message) && !e.message.includes("ses_other"));
  failPage = true;
  await fail(send(root,"Peer"), "本树名单读取失败，请重试");
  await assert.rejects(run("agent_list", root), {message:"本树名单读取失败，请重试"});
  failPage = false;
  other.time = {archived:1};
  await fail(send(otherPeer,".."), "直属父级不存在、已归档或暂不可访问");
  await fail(send(root,other.id), "会话不存在、已归档或暂不可访问");
  const solo = { id: "ses_solo", title: "独立根" };
  sessions.push(solo);
  assert.match((await run("agent_list", solo)).content, /没有其他可寻址/);
  const leaf = { id: "ses_leaf", parentID: "ses_archived_0", title: "叶节点" };
  sessions.push(...Array.from({ length: 50 }, (_, i) => ({ id: `ses_archived_${i}`, parentID: solo.id, time: { archived: 1 } })), leaf);
  const partial = (await run("agent_list", solo)).content;
  assert.match(partial, /仅显示前 50 项/);
  assert.doesNotMatch(partial, /没有其他可寻址/);
  await fail(send(solo, leaf.title), "名单不完整，请用完整 id");
  assert.equal(calls.length, beforeFailures, "拒绝寻址不得投递");
  await send(solo, leaf.id); assert.equal(calls.at(-1).sessionID, leaf.id);

  // agent_wait：直达等待者、并发第二等待者不重复、回复链递增、在途提示、取消与会话删除唤醒
  now += 60_001;
  const beforeDirect = calls.length;
  const wait1 = run("agent_wait", peer, { timeout_s: 10 });
  const wait2 = run("agent_wait", peer, { timeout_s: 10 });
  const directSend = await send(worker, peer.id, { text: "接口字段确认" });
  assert.equal(directSend.details.deliveredDirect, true);
  assert.equal(calls.length, beforeDirect, "直达 agent_wait 时不应重复写入 synthetic 收件箱");
  const [res1, res2] = await Promise.all([wait1, wait2]);
  assert.match(res1.content, /^收到来信：\n\[agent-message\] from Worker[\s\S]*接口字段确认$/);
  assert.equal(res1.details.messageId, directSend.details.messageId);
  assert.equal(res1.details.chain, 1);
  assert.match(res2.content, /交由同批的另一个 agent_wait/);
  const peerReply = await send(peer, worker.id, { text: "已确认", reply_to: res1.details.messageId });
  assert.equal(peerReply.details.chain, 2, "直达消息后按 reply_to 回复须正确递增链深");
  // worker 刚收到一条未消费的 steer 在途消息，此时调 agent_wait 应立刻返回在途提示（且仅提示一次）
  const inflightHint = await run("agent_wait", worker, { timeout_s: 10 });
  assert.equal(inflightHint.details.pending, true);
  assert.equal(inflightHint.details.messageId, peerReply.details.messageId);
  // 取消信号
  const ac = new AbortController();
  const waitAbort = run("agent_wait", worker, { timeout_s: 10 }, { signal: ac.signal });
  ac.abort();
  assert.equal((await waitAbort).details.aborted, true);
  // mode:"queue" 在本地排队已满 20 条上限时，若目标正 agent_wait 仍应直接送达
  const waitQueue = run("agent_wait", peer, { timeout_s: 10 });
  const qDirect = await send(worker, peer.id, { text: "队列直达", mode: "queue" });
  assert.equal(qDirect.details.deliveredDirect, true);
  assert.match((await waitQueue).content, /队列直达$/);
  // 会话删除时释放等待者
  const waitDel = run("agent_wait", worker, { timeout_s: 10 });
  events.emit("event", { type: "session.deleted", data: { sessionID: worker.id } });
  await setImmediate();
  assert.equal((await waitDel).details.aborted, true);
  // 插件 dispose() 立即释放挂起的 agent_wait
  const waitDispose = run("agent_wait", peer, { timeout_s: 120 });
  await stop();
  assert.equal((await waitDispose).details.aborted, true);
} finally {
  Date.now = realNow;
  await stop();
}
assert.equal(tools.size, 0);
console.log("PASS OpenCode agent-bus: discovery, native delivery, agent_wait, headers, reply chain, rate and queue limits");
