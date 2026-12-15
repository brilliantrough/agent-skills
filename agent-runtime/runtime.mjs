import { realpathSync, statSync } from "node:fs";
import { isAbsolute } from "node:path";
import { z } from "zod";
import { createWatches } from "./gpu.mjs";
import { MAX_DELAY_MS, dur, hhmm, parseDelay } from "./messages.mjs";

export const laterSchema = z.strictObject({
  action: z.enum(["schedule", "list", "cancel"]).optional(),
  delay: z.string().max(128).optional(), prompt: z.string().optional(),
  id: z.number().int().positive().optional(), all: z.boolean().optional(),
});
const laterInternal = laterSchema.extend({ scheduledBy: z.enum(["agent", "user"]).optional() });
export const gpuSchema = z.strictObject({
  action: z.enum(["start", "check", "stop", "status"]),
  target: z.string().optional(), probe: z.string().optional(), interval: z.string().optional(),
});
const contextSchema = z.object({
  host: z.enum(["pi", "opencode", "codex", "claude", "antigravity", "dsh"]),
  sessionID: z.string().trim().min(1).max(512).regex(/^[^\p{Cc}]+$/u),
  projectRoot: z.string().refine(value => {
    try { return isAbsolute(value) && realpathSync(value) === value && statSync(value).isDirectory(); }
    catch { return false; }
  }, "projectRoot must be an existing canonical directory"),
});
const claimSchema = contextSchema.partial({ sessionID: true }).extend({ waitMs: z.number().int().min(0).max(30_000).default(0) });
const receiptSchema = contextSchema.extend({ eventID: z.uuid() });

function later(store, ctx, params) {
  const action = params.action ?? "schedule";
  const fields = { list: ["action"], cancel: ["action", "id", "all"], schedule: ["action", "delay", "prompt", "scheduledBy"] };
  const extra = Object.keys(params).find(key => !fields[action].includes(key));
  if (extra) throw new TypeError(`action=${action} does not accept field ${extra}`);
  if (action === "list") {
    const jobs = store.listJobs(ctx);
    const content = jobs.length
      ? jobs.map((job) => `#${job.id} 已排程:${hhmm(job.at)}(${dur(job.at - Date.now())}后)发送 —— ${job.prompt}`).join("\n")
      : "没有待发送的排程";
    return { content, details: { jobs } };
  }
  if (action === "cancel") {
    if ((params.all === true) === (params.id !== undefined)) throw new TypeError("action=cancel 需要正整数 id 或 all=true，二选一");
    const count = store.cancelJobs({ ...ctx, id: params.id, all: params.all === true });
    if (!count) throw new TypeError("没有匹配的排程(用 action=list 查看现有 id)");
    const text = params.all ? `已取消 ${count} 条排程` : `已取消 #${params.id}`;
    return { content: text, details: { cancelled: count } };
  }
  const delayMs = parseDelay(params.delay);
  const prompt = params.prompt?.trim();
  if (!delayMs || !prompt) throw new TypeError('action=schedule 需要 delay(如 "5.5h")和非空 prompt');
  if (prompt.length > 65_536) throw new TypeError("prompt 不能超过 65536 字符");
  if (ctx.host === "codex" && (prompt.includes(String.fromCharCode(0)) || Buffer.byteLength(prompt) > 120_000)) {
    throw new TypeError("Codex 队列消息不能含 NUL 或超过 120000 字节");
  }
  // Windows CreateProcess 的上限包含可执行文件、信封和参数转义。
  if (process.platform === "win32" && ctx.host === "codex" && prompt.length > 14_000) {
    throw new TypeError("Windows Codex 队列消息不能超过 14000 个 UTF-16 码元");
  }
  if (delayMs > MAX_DELAY_MS) throw new TypeError("delay 不能超过 24d（约 24.8 天）");
  const scheduledAt = Date.now();
  const at = scheduledAt + delayMs;
  const id = store.schedule({ ...ctx, prompt, scheduledBy: params.scheduledBy ?? "agent", scheduledAt, dueAt: at, delayMs });
  return { content: `#${id} 已排程:${hhmm(at)}(${dur(delayMs)}后)发送 —— ${prompt}`, details: { id, at } };
}

export function createRuntimeApi(store) {
  const watches = createWatches(store);
  const waiting = new Set();
  function wake() {
    for (const done of waiting) done();
  }
  store.onEnqueue = wake;
  return {
    tick() {
      const now = Date.now();
      store.enqueueDue(now);
      watches.tick(now);
    },
    tool(tool, input, context) {
      const ctx = contextSchema.parse(context);
      if (["codex", "claude", "antigravity"].includes(ctx.host)) z.uuid().parse(ctx.sessionID);
      if (tool === "later") return later(store, ctx, laterInternal.parse(input));
      if (tool === "gpu_watch") return watches.execute(ctx, gpuSchema.parse(input));
      throw new TypeError("Unknown runtime tool");
    },
    async claim(body, { signal } = {}) {
      const ctx = claimSchema.parse(body);
      if (ctx.host !== "opencode" && !ctx.sessionID) throw new TypeError(`${ctx.host} requires sessionID`);
      const deadline = Date.now() + ctx.waitMs;
      while (!signal?.aborted) {
        const event = store.claim(ctx);
        if (event) return { event };
        if (ctx.host === "antigravity" && !store.watch(ctx)?.active && !store.listJobs(ctx).length && !store.hasInbox(ctx)) {
          return { event: null, idle: true };
        }
        const left = deadline - Date.now();
        if (left <= 0) return { event: null };
        await new Promise(resolve => {
          const done = () => {
            clearTimeout(timer);
            waiting.delete(done);
            signal?.removeEventListener("abort", done);
            resolve();
          };
          const timer = setTimeout(done, Math.min(left, 2000));
          waiting.add(done);
          signal?.addEventListener("abort", done, { once: true });
        });
      }
      return { event: null };
    },
    settle(body, operation) {
      if (!store.settle(receiptSchema.parse(body), operation)) throw new TypeError("租约已过期或已确认");
      return { ok: true };
    },
    close() { watches.close(); store.close(); },
  };
}
