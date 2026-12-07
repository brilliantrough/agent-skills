export const MAX_DELAY_MS = 2_147_483_647;
export const NAME_PREFIX = "later:";

const UNIT = {
  s: 1000, sec: 1000, secs: 1000, second: 1000, seconds: 1000,
  m: 60_000, min: 60_000, mins: 60_000, minute: 60_000, minutes: 60_000,
  h: 3_600_000, hr: 3_600_000, hrs: 3_600_000, hour: 3_600_000, hours: 3_600_000,
  d: 86_400_000, day: 86_400_000, days: 86_400_000,
};

export const hhmm = (t) => new Date(t).toTimeString().slice(0, 5);

export const dur = (ms) => {
  const safe = Math.max(0, ms);
  if (safe < 60_000) return `${Math.round(safe / 1000)}s`;
  const h = Math.floor(safe / 3_600_000);
  const m = Math.round((safe % 3_600_000) / 60_000);
  return h ? `${h}h${m}m` : `${m}m`;
};

export function parseDelay(raw) {
  if (typeof raw !== "string") return undefined;
  const s = raw.trim().toLowerCase();
  if (!s) return undefined;
  let pos = 0;
  let total = 0;
  let matched = 0;
  for (const m of s.matchAll(/(\d+(?:\.\d+)?)\s*([a-z]+)\s*/g)) {
    if (m.index !== pos) return undefined;
    const unit = UNIT[m[2]];
    if (!unit) return undefined;
    total += Number(m[1]) * unit;
    pos = m.index + m[0].length;
    matched++;
  }
  if (pos !== s.length || matched === 0) return undefined;
  const ms = Math.round(total);
  return Number.isFinite(ms) && ms > 0 ? ms : undefined;
}

export const singleLine = (text) => String(text ?? "").replace(/\s+/g, " ").trim();
export const buildName = (text) => `${NAME_PREFIX} ${singleLine(text).slice(0, 60)}`;
export const isLaterAutomation = (item) => typeof item?.name === "string" && item.name.startsWith(NAME_PREFIX);

function formatIsoMinute(ts = Date.now()) {
  const d = new Date(ts);
  const pad = (n) => String(n).padStart(2, "0");
  const offsetMin = -d.getTimezoneOffset();
  const sign = offsetMin >= 0 ? "+" : "-";
  const abs = Math.abs(offsetMin);
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}${sign}${pad(Math.floor(abs / 60))}:${pad(abs % 60)}`;
}

export function formatLaterMessage({ text, scheduledBy = "unknown", scheduledAt = Date.now(), delayMs }) {
  const delayNote = typeof delayMs === "number" && delayMs > 0 ? ` (delay: ${dur(delayMs)})` : "";
  return [
    "[plugin-message] source: later",
    `Scheduled-By: ${scheduledBy} · Scheduled-At: ${formatIsoMinute(scheduledAt)}${delayNote}`,
    "Note: 此条消息由 later 插件按预设时间自动注入，并非用户此刻手动输入；请结合当前会话最新状态判断是否仍需执行，勿盲从过期前提。",
    "",
    text,
  ].join("\n");
}

export function stripPluginEnvelope(text) {
  const s = String(text ?? "");
  if (!s.startsWith("[plugin-message] source: later\n")) return s;
  const sep = s.indexOf("\n\n");
  return sep >= 0 ? s.slice(sep + 2) : s;
}

export function dueTimeMs(value) {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value === "string" && value.trim()) {
    const parsed = Date.parse(value);
    if (Number.isFinite(parsed)) return parsed;
  }
  return undefined;
}

export function isAutomationUnavailable(err) {
  const msg = String(err?.message ?? err ?? "");
  return /disabled|not implemented|403|404|(?:automation|route|method|endpoint)\s+not\s+found/i.test(msg);
}

async function listAutomations(auto, sessionID) {
  if (!auto?.list) return [];
  try {
    const items = await auto.list({ sessionID });
    return (Array.isArray(items) ? items : [])
      .filter((item) => isLaterAutomation(item) && (!item.sessionID || item.sessionID === sessionID));
  } catch (err) {
    if (isAutomationUnavailable(err)) return [];
    throw err;
  }
}

export async function listActiveAutomations(auto, sessionID) {
  return (await listAutomations(auto, sessionID)).filter((item) => item.status === "active");
}

function automationDueMs(item) {
  return dueTimeMs(item?.nextDueAt) ?? dueTimeMs(item?.trigger?.at) ?? Date.now();
}

export async function scheduleLater({ auto, sessionID, ms, text, scheduledBy = "unknown", scheduleMemory }) {
  const now = Date.now();
  const at = now + ms;
  const delivered = formatLaterMessage({ text, scheduledBy, scheduledAt: now, delayMs: ms });
  if (auto?.create) {
    try {
      const item = await auto.create({
        sessionID,
        name: buildName(text),
        trigger: { type: "at", at: new Date(at).toISOString() },
        action: { type: "prompt", prompt: delivered, to: { session: sessionID } },
      });
      const due = dueTimeMs(item?.nextDueAt) ?? at;
      return { id: item.id, at: due, backend: "automation" };
    } catch (err) {
      if (!isAutomationUnavailable(err)) throw err;
    }
  }
  if (ms > MAX_DELAY_MS) throw new Error("进程内定时器的 delay 不能超过 24d（约 24.8 天）");
  const { id, at: memAt } = scheduleMemory(sessionID, ms, text, delivered);
  return { id: `#${id}`, rawId: id, at: memAt, backend: "memory" };
}

export async function laterSnapshot({ auto, jobs, sessionID }) {
  const autos = await listAutomations(auto, sessionID);
  const rows = [
    ...autos.filter((item) => item.status === "active").map((item) => ({
      id: item.id,
      at: automationDueMs(item),
      preview: singleLine(stripPluginEnvelope(item.action?.prompt ?? item.name.slice(NAME_PREFIX.length))).slice(0, 60),
    })),
    ...[...jobs.values()]
      .filter((j) => j.sessionID === sessionID)
      .map((j) => ({
        id: `#${j.id}`,
        at: j.at,
        preview: singleLine(j.text).slice(0, 60),
      })),
  ];
  const run = autos.filter((item) => item.lastRunAt).sort((a, b) => b.lastRunAt - a.lastRunAt)[0];
  return { rows: rows.sort((a, b) => a.at - b.at), last: run ? {
    at: run.lastRunAt, action: run.lastOutcome === "fired" ? "已触发" : `排程结果：${run.lastOutcome}`,
  } : null };
}

export async function listLater(options) {
  return (await laterSnapshot(options)).rows;
}

export async function cancelLater({ auto, jobs, sessionID, id, all }) {
  const cancelled = [];
  const autos = await listActiveAutomations(auto, sessionID);

  if (all === true) {
    for (const item of autos) {
      await auto.delete({ automationID: item.id });
      cancelled.push(item.id);
    }
    for (const [jobId, j] of [...jobs.entries()]) {
      if (j.sessionID !== sessionID) continue;
      clearTimeout(j.timer);
      jobs.delete(jobId);
      cancelled.push(`#${jobId}`);
    }
    return cancelled;
  }

  const rawId = id === undefined || id === null ? "" : String(id).trim();
  if (!rawId) return cancelled;

  const numMatch = rawId.match(/^#?(\d+)$/);
  if (numMatch) {
    const num = Number(numMatch[1]);
    const job = jobs.get(num);
    if (job && job.sessionID === sessionID) {
      clearTimeout(job.timer);
      jobs.delete(num);
      cancelled.push(`#${num}`);
      return cancelled;
    }
  }

  let target = autos.find((item) => item.id === rawId);
  if (!target && numMatch) {
    const sorted = [...autos].sort((a, b) => automationDueMs(a) - automationDueMs(b));
    target = sorted[Number(numMatch[1]) - 1];
  }
  if (target) {
    await auto.delete({ automationID: target.id });
    cancelled.push(target.id);
  }
  return cancelled;
}

const sessionInput = { type: "object", properties: { sessionID: { type: "string" } }, required: ["sessionID"] };
export const laterStatusRpc = {
  id: "agent-skills-later",
  methods: {
    status: { input: sessionInput, output: { type: "object" } },
    cancelMemory: { input: sessionInput, output: { type: "array", items: { type: "string" } } },
  },
  events: { changed: { schema: sessionInput } },
};

export default {
  id: "agent-skills.later",
  async setup(ctx) {
    const jobs = new Map();
    let nextId = 1;
    const last = new Map();
    const rpc = await ctx.rpc?.register(laterStatusRpc, {
      async status({ sessionID }) {
        // Native automation is already included by the TUI; only process-local jobs are missing there.
        return { rows: await listLater({ jobs, sessionID }), last: last.get(sessionID) ?? null };
      },
      async cancelMemory({ sessionID }) {
        const ids = await cancelLater({ jobs, sessionID, all: true });
        if (ids.length) changed(sessionID, "手动已取消");
        return ids;
      },
    });
    function changed(sessionID, action) {
      last.set(sessionID, { at: Date.now(), action });
      void rpc?.events.emit("changed", { sessionID }).catch(() => {});
    }

    function scheduleMemory(sessionID, ms, text, delivered = text) {
      const id = nextId++;
      const at = Date.now() + ms;
      const timer = setTimeout(() => {
        jobs.delete(id);
        ctx.session
          .prompt({ sessionID, text: delivered, delivery: "queue" })
          .then(() => changed(sessionID, "已交给会话"), (err) => {
            changed(sessionID, "发送失败");
            console.error(`[later] #${id} 注入会话 ${sessionID} 失败:`, err?.message ?? err);
          });
      }, ms);
      jobs.set(id, { id, at, sessionID, text, timer });
      return { id, at };
    }

    const registration = await ctx.tool.transform((editor) => {
      editor.add({
        name: "later",
        options: { codemode: false },
        description:
          "Schedule a prompt to be sent back to THIS session after a delay, as a real user message " +
          "(fires immediately if idle, queued until the current turn finishes if busy). " +
          "Call this directly on the current session (do not invoke from a temporary subagent expecting to wake the parent). " +
          "Persists via OpenCode native automation when enabled (survives 60m idle eviction and restart); otherwise falls back to process-local timers. " +
          "Note: OpenCode's native /goal does not pause for later timers alone. " +
          "Actions: schedule (default, needs delay+prompt), list, cancel (needs id or all=true).",
        input: {
          type: "object",
          properties: {
            action: { type: "string", enum: ["schedule", "list", "cancel"], description: "Default: schedule" },
            delay: { type: "string", description: 'Wait time, e.g. "30s", "45m", "5.5h", "1h30m", "35 minutes", "1d" (schedule only)' },
            prompt: { type: "string", description: "The full message to send to this session when the timer fires (schedule only)" },
            id: { type: "string", description: 'Schedule id to cancel, e.g. "aut_..." or "1" (cancel only)' },
            all: { type: "boolean", description: "Cancel all pending schedules for this session (cancel only)" },
          },
          additionalProperties: false,
        },
        async execute(args, c) {
          const action = args?.action ?? "schedule";
          const auto = ctx.experimental?.automation;

          if (action === "list") {
            const rows = await listLater({ auto, jobs, sessionID: c.sessionID });
            changed(c.sessionID, "Agent 查询");
            const lines = rows.map((r) => `${r.id} ${hhmm(r.at)}(${dur(r.at - Date.now())}后) —— ${r.preview}`);
            return { content: lines.length ? lines.join("\n") : "没有待发送的排程" };
          }

          if (action === "cancel") {
            const cancelled = await cancelLater({ auto, jobs, sessionID: c.sessionID, id: args?.id, all: args?.all });
            changed(c.sessionID, cancelled.length ? "Agent 已取消" : "Agent 取消未匹配");
            if (cancelled.length === 0) throw new Error("没有匹配的排程(用 action=list 查看现有 id)");
            return { content: `已取消 ${cancelled.join(" ")}`, metadata: { cancelled } };
          }

          const ms = parseDelay(args?.delay);
          const text = typeof args?.prompt === "string" ? args.prompt.trim() : "";
          if (!ms || !text) throw new Error('action=schedule 需要 delay(如 "5.5h")和非空 prompt');
          const result = await scheduleLater({ auto, sessionID: c.sessionID, ms, text, scheduledBy: "agent", scheduleMemory });
          changed(c.sessionID, result.backend === "memory" ? "Agent 已排程(内存)" : "Agent 已排程");
          const suffix = result.backend === "memory" ? "（内存态·重启不保留）" : "";
          return {
            content: `${result.id} 已排程:${hhmm(result.at)}(${dur(result.at - Date.now())}后)发送${suffix} —— ${text}`,
            metadata: { id: result.id, at: result.at, backend: result.backend },
          };
        },
      });
    });

    return async () => {
      for (const j of jobs.values()) clearTimeout(j.timer);
      jobs.clear();
      await registration.dispose();
      await rpc?.dispose();
    };
  },
};
