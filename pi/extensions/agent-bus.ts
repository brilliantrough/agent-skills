// agent-bus — agent 间消息（Pi）：复用 pi-intercom 的本机 broker（跨进程、跨 T3 线程）与它的扩展通道，自己只做三件事：
// 身份（id／标题／职责／父级）、模型工具 agent_list／agent_send 与 /agent 面板、守卫（自发、未知目标、限频、回复链上限）。
// 对外地址：主 agent 用 Pi session id，后台子代理用 run id；broker 登记 id 只用于投递。
// 前台子代理与父进程同进程、不登记 broker，走 pi-subagents 自己的 supervisor 通道，不在本工具范围。
// 投递：接收方自己注入，排队交给 Pi 原生队列（发送方退出也不丢）——TUI 下是 custom 消息（独立渲染），RPC／T3 下是带同一头部的用户消息；
// steer 在对方下一个工具边界进入，queue 等对方本轮结束；对方空闲时两者都开启新一轮。T3 界面不显示 Pi 侧注入的消息（T3 adapter 限制）。
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";
import { randomUUID } from "crypto";
import { realpathSync } from "node:fs";
import { fileURLToPath } from "node:url";

const REGISTER = "intercom:extension-register";
const READY = "intercom:extension-registry-ready";
const NAMESPACE = "agent-bus";
const RATE_LIMIT = 10; // 每个发送者每分钟
const RATE_WINDOW = 60_000;
const CHAIN_MAX = 6; // 同一来回回复链的最大跳数
const TEXT_MAX = 8_000;
const ACK_TIMEOUT = 3_000;
const REQUIRED_CHILD_EXTENSIONS_SYMBOL = Symbol.for("pi-subagents.required-child-extensions.v1");
const FOREGROUND_GUIDANCE =
  "agent_* 仅用于独立进程的后台子代理（async: true）或不同会话间通信；" +
  "当前为前台子代理（与父会话同进程），请直接返回结果给父会话，如需与同伴通信请让父会话以 async: true 启动。";

function requiredChildExtensionRegistry(): {
  version: 1;
  bySession: Map<string, readonly { id: string; path: string }[]>;
} | undefined {
  const root = globalThis as Record<symbol, unknown>;
  const existing = root[REQUIRED_CHILD_EXTENSIONS_SYMBOL];
  if (existing === undefined) {
    const created = { version: 1 as const, bySession: new Map<string, readonly { id: string; path: string }[]>() };
    root[REQUIRED_CHILD_EXTENSIONS_SYMBOL] = created;
    return created;
  }
  if (
    existing &&
    typeof existing === "object" &&
    (existing as { version?: unknown }).version === 1 &&
    (existing as { bySession?: unknown }).bySession instanceof Map
  ) {
    return existing as { version: 1; bySession: Map<string, readonly { id: string; path: string }[]> };
  }
  return undefined;
}

function canonicalSelfPath(): string {
  const raw = fileURLToPath(import.meta.url);
  try {
    return realpathSync(raw);
  } catch {
    return raw;
  }
}

type Identity = { version: 1; id: string; title: string; role: string; sessionId?: string; parent?: string; wantPeers?: true };
type Session = { id: string; name?: string; status?: string; cwd?: string; model?: string; contextPct?: number; pid?: number };
type Channel = {
  publish(payload: unknown, options?: { audience?: "owner" | "capable" }): void;
  listSessions(): Promise<Session[]>;
};
type Wire = { type: "agent-bus/message" | "agent-bus/ack"; version: 1; messageId: string; to: string };
// 同一 broker 登记可能被新会话接管；新发送者同时指定路由和公开身份。
type WireMessage = Wire & { type: "agent-bus/message"; from: Identity; toIdentity?: string; text: string; chain: number; replyTo?: string; mode: "steer" | "queue" };
// admission：接收方对这条消息能确认到的程度。Pi 1.7 的扩展绑定里 sendUserMessage／sendMessage 返回 void，异步失败由宿主转成 extension_error，
// 扩展拿不到逐条结果：能确认的只有「本条已进入模型上下文」（delivered，以 message_start 里带本条 Message-Id 的用户消息为准——本地输入先开轮、
// 来信被输入钩子拦掉都不算）；忙时只能确认已请求宿主按模式投递（requested，是否入队未知）；1.5 秒内没见到进上下文就是 unconfirmed。
type Admission = "delivered" | "requested" | "unconfirmed";
type WireAck = Wire & { type: "agent-bus/ack"; fromSessionId?: string; injectedAs: "user" | "custom" | "tool"; admission: Admission; at: number }; // injectedAs：实际载体
type Event = { type: string; fromSessionId?: string; payload?: unknown; session?: Session; sessionId?: string };

const oneLine = (s: string) => s.replace(/[\r\n]+/g, " ").trim();
// 头部前三行（首行单行）加空行是接收方认出「这条来信进入了上下文」的依据：按投递时生成的完整头部逐字比对，不用正则猜标题里有什么字符
const header = (from: Identity, to: string, text: string, messageId: string, chain: number, replyTo?: string) =>
  [
    `[agent-message] from ${oneLine(from.title)} (${from.id}, ${oneLine(from.role)}) → ${to}`,
    `Message-Id: ${messageId}`,
    `Chain: ${chain}${replyTo ? ` (in-reply-to ${replyTo})` : ""}`,
    "",
    text,
  ].join("\n");
const headerPrefix = (text: string) => text.slice(0, text.indexOf("\n\n") + 2); // 三行头部 + 空行

export default function (pi: ExtensionAPI) {
  // pi-subagents 的后台子代理进程带 PI_SUBAGENT_CHILD=1 与 PI_SUBAGENT_PARENT_SESSION=<启动者的 Pi 会话 id>；agent 名在它起的会话名「<agent>: <task>」里，
  // run id 在会话文件路径 …/<run id>/async-<run id>/… 里。
  const isChild = process.env.PI_SUBAGENT_CHILD === "1";
  let isForegroundChildSession = !isChild && process.env.PI_SUBAGENT_EXTENSION_BINDINGS !== undefined;
  const parentSession = process.env.PI_SUBAGENT_PARENT_SESSION || undefined;
  const selfExtPath = canonicalSelfPath();
  let registeredRequiredSessionId = "";
  const syncRequiredChildExtension = (nextSessionId: string) => {
    if (isChild || isForegroundChildSession) return;
    const reg = requiredChildExtensionRegistry();
    if (!reg) return;
    if (registeredRequiredSessionId && registeredRequiredSessionId !== nextSessionId) {
      const prev = reg.bySession.get(registeredRequiredSessionId);
      if (prev) {
        const rest = prev.filter((entry) => entry.id !== NAMESPACE);
        if (rest.length > 0) reg.bySession.set(registeredRequiredSessionId, Object.freeze(rest));
        else reg.bySession.delete(registeredRequiredSessionId);
      }
      registeredRequiredSessionId = "";
    }
    if (!nextSessionId) return;
    const current = reg.bySession.get(nextSessionId) ?? [];
    const rest = current.filter((entry) => entry.id !== NAMESPACE && entry.path !== selfExtPath);
    reg.bySession.set(
      nextSessionId,
      Object.freeze([...rest, Object.freeze({ id: NAMESPACE, path: selfExtPath })]),
    );
    registeredRequiredSessionId = nextSessionId;
  };
  let sessionId = "";
  let childAgent = "subagent";
  let mode = "";
  const identity: Identity = {
    version: 1,
    id: "",
    title: "",
    role: isChild ? `subagent:${childAgent}` : "primary",
    parent: parentSession,
  };
  // 标题随会话名变化（/alias、自动命名、pi-subagents 给子代理起的名），发布与显示前现算
  const identityNow = (): Identity => {
    const name = pi.getSessionName() || "";
    if (isChild) childAgent = name.split(":")[0].trim() || "subagent";
    identity.sessionId = sessionId;
    identity.title = name || (isChild ? childAgent : `primary@${sessionId.slice(0, 8)}`);
    identity.role = isChild ? `subagent:${childAgent}` : "primary";
    return identity;
  };

  let channel: Channel | undefined;
  let connected = false; // onReady 不等于已连上 broker：连接状态以 connection 事件为准
  let registered = false;
  let busy = false; // 自己是否有 turn 在跑：决定 queue 是等本轮还是立刻开始新一轮
  let myIntercomId = ""; // 自己在 broker 上的登记 id：默认主 agent 与 Pi 会话 id 相同；PI_INTERCOM_STABLE_ID 的主会话与 pi-subagents 子代理是别的 id
  const startWaiters = new Map<string, { prefix: string; resolve: (value: "delivered" | "timeout") => void; timer: ReturnType<typeof setTimeout> }>(); // 等「本条进入上下文」的受理
  const settleWaiter = (id: string, value: "delivered" | "timeout") => { const w = startWaiters.get(id); if (!w) return; clearTimeout(w.timer); startWaiters.delete(id); w.resolve(value); };
  const anyStartWaiters = new Set<() => void>(); // 等「有 run 启动」：受理链据此放行下一条，回执仍只认本条的 Message-Id
  pi.on("message_start", async (event: any) => {
    // 只有以投递时生成的完整头部开头的用户消息（TUI 下是 agent_message custom 消息）进入上下文才算这条来信送达；
    // 普通用户消息或工具结果里引用同一个 id、被输入钩子改写过头部的，都不算
    const message = event?.message;
    const text = typeof message?.content === "string" ? message.content
      : Array.isArray(message?.content) ? message.content.filter((p: any) => p?.type === "text").map((p: any) => p.text).join("\n") : "";
    if (message?.role === "custom" && message.customType === "agent_message") {
      settleWaiter(message.details?.messageId, "delivered");
      if (typeof message.details?.messageId === "string") inflight.delete(message.details.messageId);
      return;
    }
    if (message?.role !== "user") return;
    for (const [id, waiter] of startWaiters) if (text.startsWith(waiter.prefix)) { settleWaiter(id, "delivered"); break; }
    for (const [id, entry] of inflight) if (text.startsWith(entry.prefix)) inflight.delete(id);
  });
  pi.on("agent_start", async () => { busy = true; for (const w of anyStartWaiters) w(); anyStartWaiters.clear(); });
  pi.on("agent_settled", async () => { busy = false; });
  let admitting: Promise<unknown> = Promise.resolve(); // 受理串行化：空闲时同时到达多条，第一条开启新一轮，其余看到 streaming 进原生队列
  // agent_wait 的等待者与在途来信。等待者存在时来信直接交给它（工具结果带完整头部与正文，同一封只消费一次，不再投递给宿主）；
  // 没有等待者时忙时来信照常交给宿主队列并记为在途，等它进入上下文（message_start 带同一头部）才移除——agent_wait 开始时若还有在途，立即返回
  // 等待者的三种结果：正文（第一个等待者）、被同批等待消费（其余等待者）、null（超时或取消）
  type WaitResult = { text: string } | { consumedId: string } | null;
  const waiters: { resolve: (result: WaitResult) => void; timer: ReturnType<typeof setTimeout>; onAbort: () => void }[] = [];
  // 已交宿主按 steer 投递、尚未进入上下文的来信：messageId → { 头部前缀, 是否已提示过 }。只提示一次：被输入钩子拦截或清队的来信不会跨模型请求反复触发
  const inflight = new Map<string, { prefix: string; notified: boolean; sharedNotified: boolean }>();
  const roster = new Map<string, Identity>(); // intercom 会话 id → 对方 agent-bus 公布的身份
  const chainById = new Map<string, number>(); // 经手过的 messageId（发出或收到）→ 链深
  const sent: number[] = [];
  const inbox = new Map<string, (ack: WireAck, fromSessionId?: string) => void>(); // 等回执的 messageId → 回调

  // intercom 的 listSessions 在未连接时抛错；统一包成结果
  const listSessions = async (): Promise<Session[] | { error: string }> => {
    try { return await channel!.listSessions(); } catch (error) { return { error: error instanceof Error ? error.message : String(error) }; }
  };
  let selfLookup: Promise<void> | undefined; // 进行中的「认自己登记 id」查询：认出之前无法判断归属的来信等它返回再判
  // 从 broker 列表认出自己的登记 id：先按 Pi 会话 id（同进程多个 SDK 会话也各认各的）；
  // 没有就按 pid——仅当本进程只有一个登记时（PI_INTERCOM_STABLE_ID 的主会话、pi-subagents 子代理进程），多个登记分不清就退回会话 id
  const listSessionsAndSelf = async () => {
    const listed = await listSessions();
    if (Array.isArray(listed)) {
      const mine = listed.filter((s: Session) => s.pid === process.pid);
      myIntercomId = listed.find((s: Session) => s.id === sessionId)?.id ?? (mine.length === 1 ? mine[0].id : sessionId);
    }
    return listed;
  };
  const refreshSelf = () => {
    const lookup = listSessionsAndSelf().then(() => undefined, () => undefined).finally(() => { if (selfLookup === lookup) selfLookup = undefined; }); // 结束后只清自己
    selfLookup = lookup;
    return lookup;
  };
  // 受理一条来信（必须在受理链任务内调用，不要再往链尾排队，否则后到的无关广播会排到它前面）。
  // steer → 下一个工具边界；queue → 本轮结束后（followUp）；空闲时两者都开启新一轮。
  // Pi 的 prompt() 在多个 await 之后才同步标记 run 开始，空闲时并发到达的多条会各自尝试开启新一轮并报 "already processing a prompt"：
  // 受理串行化后，第一条开启新一轮，后续的看到 isStreaming 进原生队列。扩展拿不到宿主的逐条结果（见 Admission），回执只说能确认的事。
  const admit = async (message: WireMessage, fromSessionId: string) => {
    chainById.set(message.messageId, message.chain); // 收到的也记，回复它时链深直接可查
    const text = header(message.from, identityNow().id, message.text, message.messageId, message.chain, message.replyTo);
    const deliverAs = message.mode === "queue" ? "followUp" : "steer";
    const injectedAs = mode === "tui" ? "custom" : "user";
    const dispatch = () => {
      if (injectedAs === "custom") pi.sendMessage({ customType: "agent_message", content: text, display: true, details: message }, { triggerTurn: true, deliverAs });
      else pi.sendUserMessage(text, { deliverAs });
    };
    const ack = (admission: Admission, as: WireAck["injectedAs"] = injectedAs) => {
      // 回执回到发送方的身份 id（主 agent 与会话 id 相同；子代理是 run id）；发不出去只记日志，不能拖垮受理链
      try {
        channel?.publish({ type: "agent-bus/ack", version: 1, messageId: message.messageId, to: message.from.id, fromSessionId, injectedAs: as, admission, at: Date.now() } satisfies WireAck, { audience: "capable" });
      } catch (error) { console.error("[agent-bus] ack publish failed", error instanceof Error ? error.message : error); }
    };
    // 忙闲在受理时判断：同一批到达的多条，第一条开启新一轮后，后面的要看到忙才会走原生队列
    if (busy && waiters.length) { // 忙且有人在 agent_wait：直接交给第一个等待者（工具结果带完整头部与正文，不投递给宿主，同一封只进上下文一次），其余等待者立即返回
      const [first, ...rest] = waiters.splice(0);
      clearTimeout(first.timer); first.onAbort(); first.resolve({ text });
      for (const w of rest) { clearTimeout(w.timer); w.onAbort(); w.resolve({ consumedId: message.messageId }); }
      ack("delivered", "tool"); // 正文实际以工具结果进入上下文
      return;
    }
    if (busy) { // 忙：交给宿主按模式投递；是否入队拿不到结果，只说已请求。steer 来信记为在途（下一次模型请求前进入，进入时由 message_start 移除；followUp 不记，它要等本轮结束）
      if (deliverAs === "steer") { inflight.set(message.messageId, { prefix: headerPrefix(text), notified: false, sharedNotified: false }); while (inflight.size > 32) inflight.delete(inflight.keys().next().value as string); }
      try { dispatch(); ack("requested"); } catch (error) { inflight.delete(message.messageId); console.error("[agent-bus] dispatch failed", error instanceof Error ? error.message : error); ack("unconfirmed"); }
      return;
    }
    // 空闲：以带本条完整头部的 message_start 为准（本地输入先开轮、被输入钩子拦掉都不算），1.5 秒没见到回 unconfirmed；
    // 链等到 agent_start（宿主已把 run 标为活跃）才放行下一条，下一条据此看到忙、走原生队列。注意 before_agent_start 早于 agent_start，
    // 链不能在它之前放行，否则下一条会误判空闲、被宿主排进队列却等不到自己的 run
    const delivered = new Promise<"delivered" | "timeout">((resolve) => {
      startWaiters.set(message.messageId, { prefix: headerPrefix(text), resolve, timer: setTimeout(() => settleWaiter(message.messageId, "timeout"), 1500) });
    });
    const anyStart = new Promise<void>((resolve) => {
      const waiter = () => { clearTimeout(timer); resolve(); };
      const timer = setTimeout(() => { anyStartWaiters.delete(waiter); resolve(); }, 1500);
      anyStartWaiters.add(waiter);
    });
    void delivered.then((value) => ack(value === "delivered" ? "delivered" : "unconfirmed")); // 先挂回执再投递：投递同步抛错也要回 unconfirmed
    try { dispatch(); } catch (error) { settleWaiter(message.messageId, "timeout"); throw error; }
    await anyStart; // 空闲时 prompt() 要等整轮结束才返回，settle 期间还会被推迟，所以不等它
  };

  const register = () => {
    if (registered) return;
    registered = true;
    pi.events.emit(REGISTER, {
      namespace: NAMESPACE,
      ownerEligible: true,
      onEvent: (event: Event & { connected?: boolean }) => {
        if (event.type === "connection") {
          connected = Boolean(event.connected);
          if (connected) {
            channel?.publish({ ...identityNow(), wantPeers: true }, { audience: "capable" });
            void refreshSelf();
          }
        }
        if (event.type === "message" && event.fromSessionId && event.payload && typeof event.payload === "object") {
          const payload = event.payload as Record<string, unknown>;
          if (payload.type === "agent-bus/ack" && typeof payload.messageId === "string" && payload.to === identity.id) {
            // SAFETY: 本命名空间只收 agent-bus 自己发的 payload；type／messageId／to 已校验，其余字段按 WireAck 约定
            inbox.get(payload.messageId)?.(payload as unknown as WireAck, event.fromSessionId);
            return;
          }
          if (payload.type === "agent-bus/message" && typeof payload.messageId === "string" && typeof payload.to === "string") {
            // 广播只认发给自己的：自己在 broker 的登记 id（主 agent 即 Pi 会话 id；PI_INTERCOM_STABLE_ID 主会话与子代理是别的 id）或 agent-bus 身份 id（子代理的 run id）。
            // 先按到达顺序挂进受理链，链内只为还认不出的地址等登记 id 查询（冷启动、子代理刚认领）：认不出的不丢，先后到达的顺序也不受查询切换影响
            const fromSessionId = event.fromSessionId;
            const mine = () => (payload.from as Identity)?.sessionId
              ? payload.to === myIntercomId && payload.toIdentity === identity.id
              : payload.to === myIntercomId || payload.to === sessionId || payload.to === identity.id || payload.toIdentity === identity.id;
            admitting = admitting.then(async () => {
              if (!mine() && selfLookup) await selfLookup;
              if (!mine()) return;
              // SAFETY: type／messageId／to 已校验，from／text／chain／mode 按本扩展的发送约定
              await admit(payload as unknown as WireMessage, fromSessionId); // 同一个链任务里受理，不再二次排队
            }).catch((error) => { console.error("[agent-bus] route failed", error instanceof Error ? error.message : error); });
            return;
          }
          // SAFETY: 非消息非回执的 payload 只会是我们自己广播的身份对象
          const who = payload as unknown as Identity;
          if (who.version !== 1 || !who.id || typeof who.title !== "string" || typeof who.role !== "string") return;
          roster.set(event.fromSessionId, who);
          // 新加入的伙伴带着 wantPeers 广播，回一份自己的身份（不带标记，不会来回）
          if (who.wantPeers) channel?.publish(identityNow(), { audience: "capable" });
        }
        if (event.type === "session_left" && event.sessionId) roster.delete(event.sessionId);
        // 自己的登记可能刚出现（子代理认领、stable id 会话）：有会话进出就重认一次
        if ((event.type === "session_joined" || event.type === "presence_update") && event.session?.pid === process.pid) void refreshSelf();
      },
      onReady: (ch: Channel) => {
        channel = ch; // listSessions 要等连接建立（connection 事件）再调，否则 intercom 抛 "not connected"
      },
    });
  };
  pi.events.on(READY, () => {
    if (!isForegroundChildSession) register();
  });
  pi.on("session_start", async (_event: any, ctx: any) => {
    mode = String(ctx?.mode ?? "");
    sessionId = ctx?.sessionManager?.getSessionId?.() ?? "";
    const reg = requiredChildExtensionRegistry();
    // 前台子代理在父进程内以 print 模式启动（noExtensions: true），同进程已有父会话登记在 required-child-extensions；不连 broker 也不改父会话登记。
    if (
      !isChild &&
      mode === "print" &&
      !registeredRequiredSessionId &&
      reg &&
      reg.bySession.size > 0 &&
      !reg.bySession.has(sessionId)
    ) {
      isForegroundChildSession = true;
      return;
    }
    isForegroundChildSession = !isChild && process.env.PI_SUBAGENT_EXTENSION_BINDINGS !== undefined;
    if (isForegroundChildSession) return;
    const file = String(ctx?.sessionManager?.getSessionFile?.() ?? "");
    const runId = /(?:^|\/)([0-9a-f-]{36})\/async-\1|async-([0-9a-f-]{36})/.exec(file);
    identity.id = isChild ? runId?.[1] ?? runId?.[2] ?? sessionId : sessionId;
    syncRequiredChildExtension(sessionId);
    register();
  });
  pi.on("session_shutdown", async () => {
    syncRequiredChildExtension("");
  });

  // 列表与发送前先向同伴要一轮身份（新加入或刚改名的伙伴靠这个跟上），给 200ms 收齐
  const refreshPeers = async () => {
    if (!channel || !connected) return;
    channel.publish({ ...identityNow(), wantPeers: true }, { audience: "capable" });
    await new Promise((r) => setTimeout(r, 200));
  };
  // parent 是启动者的 Pi session id，不是它的 run id 或 broker 路由。
  const directory = (list: Session[]) => {
    const entries = list.map(s => ({ s, who: s.id === myIntercomId ? identityNow() : roster.get(s.id) }));
    type Entry = typeof entries[number];
    const bySession = new Map<string, Entry | null>();
    const byId = new Map<string, Entry | null>();
    for (const entry of entries) {
      const id = entry.who?.id, sid = entry.who?.sessionId;
      if (id) byId.set(id, byId.has(id) ? null : entry);
      if (sid) bySession.set(sid, bySession.has(sid) ? null : entry);
    }
    const root = (entry: Entry): string | undefined => {
      const seen = new Set<string>();
      for (let who = entry.who; who?.sessionId && !seen.has(who.sessionId);) {
        if (bySession.get(who.sessionId)?.who !== who) break;
        if (!who.parent) return who.role === "primary" ? who.sessionId : undefined;
        seen.add(who.sessionId);
        who = bySession.get(who.parent)?.who;
      }
      return undefined;
    };
    const self = entries.find(x => x.s.id === myIntercomId);
    const roots = new Map(entries.map(x => [x, root(x)] as const));
    const rootId = self && roots.get(self);
    const tree = entries.filter(x => x === self || (rootId && roots.get(x) === rootId));
    const unplaced = entries.filter(x => x !== self && !roots.get(x));
    const parent = parentSession ? bySession.get(parentSession) : undefined;
    const key = (s: string) => oneLine(s).toLowerCase();
    const named = (to: string) => tree.filter(x => x.who && key(x.who.title) === key(to));
    // 父级退出只会让子节点从默认名单消失，不会让它的同名者成为唯一目标。
    const uncertain = (to: string, prefix = false) => unplaced.some(({ who }) => !who ||
      (prefix ? key(who.title).startsWith(key(to)) : key(who.title) === key(to)));
    const uuid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;
    const address = (x: Entry, all: boolean) => {
      const who = x.who;
      if (!who?.id || byId.get(who.id) !== x || x === self) return undefined;
      if (all) return who.id;
      if (x === parent) return "..";
      const label = oneLine(who.title);
      return label && label !== ".." && !uuid.test(label) && !byId.has(label) && named(label).length === 1 && !uncertain(label) ? label : who.id;
    };
    const resolve = (to: string): { target?: Session; error?: string } => {
      let target: Entry | null | undefined;
      if (to === "..") {
        if (!isChild) return { error: "当前是根会话，没有父级" };
        if (!parentSession) return { error: "无法确认直属父级" };
        target = parent;
        if (!target) return { error: "直属父级不在线或身份无法确认" };
      } else if (byId.has(to) || uuid.test(to)) {
        target = byId.get(to);
      } else {
        const exact = named(to);
        const hits = exact.length ? exact : tree.filter(x => x.who && key(x.who.title).startsWith(key(to)));
        if (hits.length > 1) return { error: `同树名称不唯一，请用完整 id：\n${hits.map(x => x.who!.id).join("\n")}` };
        if (hits.length && uncertain(to, !exact.length)) return { error: "无法确认本树名称唯一，请用完整 id" };
        target = hits[0];
      }
      if (target && target === self) return { error: "不能给自己发消息" };
      if (!target?.who || byId.get(target.who.id) !== target) return { error: "目标不存在或身份不唯一；请重新调用 agent_list" };
      return { target: target.s };
    };
    return { entries, tree, self, address, resolve };
  };
  const rosterText = async (scope = "tree", cursor?: string): Promise<string> => {
    await refreshPeers();
    if (!channel || !connected) return "pi-intercom 尚未连上 broker";
    const listed = await listSessionsAndSelf();
    if (!Array.isArray(listed)) return `broker 连接不可用（${listed.error}）`;
    const { entries, tree, self, address } = directory(listed);
    const all = scope === "all";
    const rows = (all ? entries : tree).sort((a, b) => a.s.id < b.s.id ? -1 : a.s.id > b.s.id ? 1 : 0);
    const start = cursor === undefined ? 0 : rows.findIndex(x => cursor === `${scope}:${x.s.id}`) + 1;
    if (cursor !== undefined && !start) return "游标无效或已过期，请重新列出名单";
    const page = rows.slice(start, start + 50);
    const lines = page.map(x => {
      const { s, who } = x;
      const to = address(x, all);
      return `• ${oneLine(who?.title ?? s.name ?? s.id)}${x === self ? " (self)" : ""}\n  id: ${who?.id ?? s.id}${to ? `\n  to: ${JSON.stringify(to)}` : x === self ? "" : " · 不可确认寻址"}\n  role: ${who?.role ?? "unknown"}${who?.parent ? ` · parent: ${who.parent}` : ""}\n  status: ${s.status ?? "?"} · model: ${s.model ?? "?"}${s.contextPct !== undefined ? ` · ctx ${s.contextPct}%` : ""}`;
    });
    if (start + page.length < rows.length) lines.push(`cursor: ${scope}:${page.at(-1)!.s.id}`);
    if (!rows.some(x => x !== self && x.who)) lines.push("没有其他可寻址的 agent");
    return lines.join("\n");
  };
  pi.registerCommand("agent", {
    description: "列出当前会话树的 agent（等价 agent_list）",
    handler: async (_args: string, ctx: any) => ctx.ui.notify(await rosterText(), "info"),
  });

  const chainDepth = (replyTo?: string) => (chainById.get(replyTo ?? "") ?? 0) + 1;
  // 经 intercom 的扩展通道广播给所有同伴，只有 to 会注入；等接收方的回执，区分「已发出」与「已受理」。
  // 回执必须来自解析出的目标会话（fromSessionId），同进程其它会话或只装了 intercom 的会话不算
  const send = async (message: WireMessage): Promise<WireAck | undefined> => {
    channel!.publish(message, { audience: "capable" }); // 抛错由调用方处理并释放额度
    return new Promise((resolve) => {
      const timer = setTimeout(() => { inbox.delete(message.messageId); resolve(undefined); }, ACK_TIMEOUT);
      inbox.set(message.messageId, (ack, fromSessionId) => {
        clearTimeout(timer); inbox.delete(message.messageId);
        resolve(fromSessionId === message.to ? ack : undefined);
      });
    });
  };

  const foregroundBlocked = () => ({
    content: [{ type: "text" as const, text: FOREGROUND_GUIDANCE }],
    isError: true,
    details: { foregroundUnsupported: true },
  });

  pi.registerTool({
    name: "agent_list",
    label: "agent_list (列出可通信的 agent)",
    description: "List this session tree's agents and their copyable to addresses. Use scope=all only for cross-tree discovery. Continue a page with its scope and cursor. Foreground subagents use their supervisor instead.",
    promptSnippet: "Find a teammate's to address in this session tree (agent_list)",
    parameters: Type.Object({
      scope: Type.Optional(Type.Union([Type.Literal("tree"), Type.Literal("all")])),
      cursor: Type.Optional(Type.String({ description: "Cursor from the preceding page in the same scope" })),
    }),
    execute: async (_id, { scope, cursor }) => isForegroundChildSession ? foregroundBlocked()
      : { content: [{ type: "text" as const, text: await rosterText(scope, cursor) }], details: {} },
  });

  // 子代理侧等待原语：一个 run 结束就退出，之后的来信没人收；等同伴时用它占住本轮，来信在本工具返回后进入上下文
  pi.registerTool({
    name: "agent_wait",
    label: "agent_wait (等另一个 agent 的来信)",
    description:
      "Block until the next agent message addressed to you arrives (returned in full as this tool's result, bypassing input hooks) or the timeout " +
      "elapses; a steer message already handed to the host returns a pending note immediately and its text follows once the host admits it. " +
      "Use it to wait for a peer's reply or decision instead of ending your turn: once your run ends, later messages cannot reach you. " +
      "Up to 200 seconds per call; call it again to wait longer.",
    promptSnippet: "Wait for the next agent message instead of ending the turn (agent_wait)",
    parameters: Type.Object({ timeout_s: Type.Optional(Type.Number({ minimum: 1, maximum: 200, description: "Max seconds to wait (default 60)" })) }),
    execute: async (_id: string, args: { timeout_s?: number }, signal?: AbortSignal, _onUpdate?: unknown, ctx?: { hasPendingMessages?: () => boolean }) => {
      if (isForegroundChildSession) return foregroundBlocked();
      const seconds = Math.min(200, Math.max(1, Math.round(Number(args.timeout_s ?? 60))));
      const details: { messageId?: string; timedOut?: boolean; aborted?: boolean; pending?: boolean } = {};
      const done = (note: string) => ({ content: [{ type: "text" as const, text: note }], details });
      // 本轮已交宿主按 steer 投递、还没进入上下文的来信（例如等待前刚到）：正文应在下一次模型请求进入；若被输入钩子拦截或清队则不会出现。
      // 同一封只提示一次：之后的等待正常等，不会被一条未确认记录在同一轮里反复跳过
      const pending = [...inflight].find(([, entry]) => !entry.notified);
      if (pending) {
        pending[1].notified = true;
        details.messageId = pending[0]; details.pending = true;
        return done(`来信 ${pending[0]} 已交宿主按 steer 投递，宿主受理后正文才会进入后续模型请求`);
      }
      // 同批并行的另一次等待刚拿到提示、宿主队列又有待投递消息：让同批也立即返回，但拿不到逐条入队证据，所以不带 ID、不承诺正文，每条在途至多共享放行一次
      const shared = [...inflight].find(([, entry]) => entry.notified && !entry.sharedNotified);
      if (shared && ctx?.hasPendingMessages?.()) {
        shared[1].sharedNotified = true;
        details.pending = true;
        return done("宿主队列里有待投递的消息（可能是同伴来信）；下一次请求若没看到来信，再调用等待");
      }
      if (signal?.aborted) { details.aborted = true; return done("等待已取消"); }
      const result = await new Promise<WaitResult>((resolve) => {
        let onAbort = () => {};
        const waiter = { resolve, timer: setTimeout(() => finish(null), seconds * 1000), onAbort: () => {} };
        const finish = (value: WaitResult) => { const i = waiters.indexOf(waiter); if (i >= 0) waiters.splice(i, 1); clearTimeout(waiter.timer); waiter.onAbort(); resolve(value); };
        onAbort = () => finish(null);
        waiter.onAbort = () => signal?.removeEventListener("abort", onAbort);
        signal?.addEventListener("abort", onAbort, { once: true });
        waiters.push(waiter);
      });
      if (!result) { // 超时或取消：取消的信号此时已 aborted
        if (signal?.aborted) details.aborted = true; else details.timedOut = true;
        return done(signal?.aborted ? "等待已取消" : `超时：${seconds}s 内没有新来信`);
      }
      if ("consumedId" in result) { details.messageId = result.consumedId; return done(`来信 ${result.consumedId} 已交由同批的另一个 agent_wait 返回，不重复`); }
      const id = /Message-Id: ([0-9a-f-]{36})/.exec(result.text)?.[1];
      if (id) details.messageId = id;
      return done(`收到来信：\n${result.text}`);
    },
  });

  pi.registerTool({
    name: "agent_send",
    label: "agent_send (给另一个 agent 发消息)",
    description:
      "Send to your direct parent with .., or copy to from agent_list. Only full IDs can cross trees. The recipient gets it with a fixed header " +
      "[agent-message] from <title> (<id>, <role>) → <to>, so it knows the message comes from an agent, not the user. Default mode steer: a busy recipient reads it " +
      "at its next tool boundary (never cancels a running tool); mode queue waits until the recipient's current turn ends (a recipient waiting with agent_wait reads either mode immediately). The result reports the recipient's receipt. " +
      "Use it to coordinate with peers or background subagents without routing everything through the parent's final result. " +
      "Limits: 10 messages per minute, reply chains of at most 6 hops, 8000 chars per message.",
    promptSnippet: "Message your parent (..) or a listed teammate (agent_send)",
    promptGuidelines: [
      "Use agent_send for coordination between agents that are already running (peers, background subagents, other Pi sessions); do not use it to report routine results that belong in your own final answer.",
      "Address your direct parent as ..; for peers copy to from agent_list; when replying to an agent message, pass its Message-Id as reply_to so the chain stays bounded.",
    ],
    parameters: Type.Object({
      to: Type.String({ description: "Direct parent: ..; teammate: copy to from agent_list; cross-tree: full ID" }),
      text: Type.String({ description: "Message body (plain text)" }),
      mode: Type.Optional(Type.Union([Type.Literal("steer"), Type.Literal("queue")], { description: "steer (default): busy recipient reads at next tool boundary; queue: after its current turn (unless the recipient is waiting with agent_wait, which reads any message immediately)" })),
      reply_to: Type.Optional(Type.String({ description: "Message-Id of the agent message being replied to (single line)" })),
    }),
    execute: async (_ctx: any, args: { to: string; text: string; mode?: "steer" | "queue"; reply_to?: string }) => {
      if (isForegroundChildSession) return foregroundBlocked();
      const fail = (message: string) => ({ content: [{ type: "text" as const, text: `agent_send 失败：${message}` }], isError: true, details: {} });
      // 刚启动的子代理进程可能还没连上 broker：等最多 3 秒
      for (let i = 0; i < 30 && !connected; i++) await new Promise((r) => setTimeout(r, 100));
      if (!channel || !connected) return fail("pi-intercom 尚未连上 broker，稍后再试");
      const to = args.to.trim();
      if (!to) return fail("目标地址为空");
      const text = String(args.text ?? "");
      const replyTo = String(args.reply_to ?? "");
      if (!text.trim()) return fail("消息为空");
      if (text.length > TEXT_MAX) return fail(`消息过长（${text.length} > ${TEXT_MAX} 字符）`);
      if (/[\r\n]/.test(replyTo)) return fail("reply_to 必须是单行 Message-Id");
      const chain = chainDepth(replyTo);
      if (chain > CHAIN_MAX) return fail(`回复链已达 ${CHAIN_MAX} 跳上限，停止来回`);
      // 限频在任何 await 之前同步占用：并行的多次调用也只有一个能拿到最后额度
      const now = Date.now();
      const recent = sent.filter((time) => now - time < RATE_WINDOW);
      if (recent.length >= RATE_LIMIT) return fail(`发送过于频繁（每分钟最多 ${RATE_LIMIT} 条），稍后再试`);
      sent.splice(0, sent.length, ...recent, now);
      const release = () => { const i = sent.lastIndexOf(now); if (i >= 0) sent.splice(i, 1); };

      let listed: Awaited<ReturnType<typeof listSessionsAndSelf>>;
      try { await refreshPeers(); listed = await listSessionsAndSelf(); } catch (e) { release(); return fail(`broker 连接失败：${e instanceof Error ? e.message : String(e)}`); }
      if (!Array.isArray(listed)) { release(); return fail(`broker 连接不可用（${listed.error}）`); }
      const { target, error } = directory(listed).resolve(to);
      if (!target) { release(); return fail(error ?? "未知目标"); }
      const mode: "steer" | "queue" = args.mode === "queue" ? "queue" : "steer";
      const message: WireMessage = { type: "agent-bus/message", version: 1, messageId: randomUUID(), to: target.id, toIdentity: roster.get(target.id)?.id, from: identityNow(), text, chain, replyTo: replyTo || undefined, mode };
      chainById.set(message.messageId, chain);
      const who = roster.get(target.id)?.title ?? target.name ?? target.id;
      let ack: WireAck | undefined;
      try { ack = await send(message); } catch (e) { release(); return fail(`broker 发布失败：${e instanceof Error ? e.message : String(e)}`); }
      const how = !ack ? "已发出，未收到对方回执（对方可能没装 agent-bus、已退出，或回执来源不是它）"
        : ack.admission === "delivered" ? "已进入对方上下文"
        : ack.admission === "requested" ? (mode === "queue" ? "对方忙，已请求其宿主按 queue 投递（未确认排队），本轮结束后读取" : "对方忙，已请求其宿主按 steer 投递（未确认排队），下一个工具边界读取")
        : "已交给对方宿主，但 1.5 秒内未确认开启新一轮（可能还在启动、被输入钩子拦截或宿主拒绝）";
      return {
        content: [{ type: "text" as const, text: `已发送给 ${who}（message ${message.messageId}） · chain ${chain} · ${how}` }],
        isError: !ack || ack.admission === "unconfirmed",
        details: { messageId: message.messageId, chain, mode, injectedAs: ack?.injectedAs, admission: ack?.admission },
      };
    },
  });
}
