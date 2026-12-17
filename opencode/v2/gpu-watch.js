import { existsSync } from "node:fs";
import { isRuntimeInstalled } from "../../agent-runtime/client.mjs";
import { callOpenCodeRuntimeTool, sessionDirectory } from "./runtime-adapter.js";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  NAME_PREFIX,
  TOOL,
  applySample,
  assertProbeTrusted,
  formatCheckResult,
  formatInterval,
  formatIsoMinute,
  formatSidebar,
  formatStatusText,
  formatWakeupMessage,
  hhmm,
  isCompiledBunBinary,
  parseCommandArgs,
  readWatch,
  resolveSpec,
  runProbe,
  runWatchSample,
  toAutomationEvery,
  trustProbe,
  trustTarget,
  upsertWatch,
  watchKey,
} from "../../gpu-watch/core.mjs";
import { dueTimeMs, isAutomationUnavailable } from "./later.js";

export { parseCommandArgs };

const shellQuote = (s) => `'${String(s).replace(/'/g, "'\\''")}'`;

export const isGpuWatchAutomation = (item) => typeof item?.name === "string" && item.name.startsWith(NAME_PREFIX);

export function resolveRunnerPath(fromUrl = import.meta.url) {
  const dir = dirname(fileURLToPath(fromUrl));
  const bundled = join(dir, "gpu-watch-runner.mjs");
  if (existsSync(bundled)) return bundled;
  return join(dir, "../../gpu-watch/cli.mjs");
}

export function buildRunnerCommand({
  runner = resolveRunnerPath(),
  sessionID,
  server,
  stateFile,
  execPath = process.execPath,
  compiledBun = isCompiledBunBinary(execPath),
} = {}) {
  const envs = [];
  if (compiledBun) {
    envs.push("BUN_BE_BUN=1");
    envs.push(`OPENCODE_BIN=${shellQuote(execPath)}`);
  }
  if (stateFile) envs.push(`GPU_WATCH_STATE=${shellQuote(stateFile)}`);
  const envPrefix = envs.length ? `${envs.join(" ")} ` : "";
  const serverArg = server ? ` --server ${shellQuote(server)}` : "";
  return `${envPrefix}${shellQuote(execPath)} ${shellQuote(runner)} tick --host opencode --session ${shellQuote(sessionID)}${serverArg}`;
}

async function listAutomations(auto, sessionID) {
  if (!auto?.list) return [];
  try {
    const items = await auto.list({ sessionID });
    return (Array.isArray(items) ? items : [])
      .filter((item) => isGpuWatchAutomation(item) && (!item.sessionID || item.sessionID === sessionID));
  } catch (err) {
    if (isAutomationUnavailable(err)) return [];
    throw err;
  }
}

async function deleteSessionAutomations(auto, sessionID) {
  const items = await listAutomations(auto, sessionID);
  for (const item of items) {
    await auto.delete({ automationID: item.id });
  }
  return items.map((item) => item.id);
}

export async function watchSnapshot({ auto, sessionID, memoryTimers, showStopped = false }) {
  const key = watchKey("opencode", sessionID);
  const record = readWatch(key);
  const autos = (await listAutomations(auto, sessionID)).filter((item) => item.status === "active");
  const activeAuto = autos[0];
  const mem = memoryTimers?.get(sessionID);

  if (!record && !activeAuto && !mem) {
    return { record: null, view: null, nativeDue: undefined };
  }

  let effective = record ? { ...record } : {
    host: "opencode",
    sessionID,
    active: true,
    backend: activeAuto ? "automation" : "memory",
    label: activeAuto?.name?.slice(NAME_PREFIX.length).trim() || "local",
    intervalMs: 600_000,
    lastRunAt: null,
    lastOk: null,
    lastSummary: "",
    lastError: null,
    lastIdleCount: 0,
  };

  let nativeDue;
  if (activeAuto) {
    effective.active = true;
    effective.backend = "automation";
    effective.automationID = activeAuto.id;
    nativeDue = dueTimeMs(activeAuto.nextDueAt);
  } else if (mem) {
    effective.active = true;
    effective.backend = "memory";
    nativeDue = mem.nextDueAt;
  } else if (effective.active) {
    // 既无原生自动化也无存活的内存定时器（如服务重启或自动化被外部删除），停止报运行中。
    effective.active = false;
    effective.lastAction = effective.backend === "memory" ? "服务重启后已停止（内存态）" : "定时任务已停止";
  }

  const view = formatSidebar(effective, {
    nextDueAt: effective.active ? (nativeDue ?? effective.nextDueAt) : undefined,
    memoryFallback: effective.active && effective.backend === "memory",
    showStopped,
  });
  return { record: effective, view, nativeDue: effective.active ? nativeDue : undefined };
}

const sessionInput = { type: "object", properties: { sessionID: { type: "string" } }, required: ["sessionID"] };
export const gpuWatchStatusRpc = {
  id: "agent-skills-gpu-watch",
  methods: {
    status: { input: sessionInput, output: { type: "object" } },
    start: {
      input: {
        type: "object",
        properties: {
          sessionID: { type: "string" },
          target: { type: "string" },
          probe: { type: "string" },
          interval: { type: "string" },
          source: { type: "string" },
        },
        required: ["sessionID"],
      },
      output: { type: "object" },
    },
    stop: {
      input: {
        type: "object",
        properties: { sessionID: { type: "string" }, source: { type: "string" } },
        required: ["sessionID"],
      },
      output: { type: "object" },
    },
    check: {
      input: {
        type: "object",
        properties: { sessionID: { type: "string" }, target: { type: "string" }, probe: { type: "string" } },
        required: ["sessionID"],
      },
      output: { type: "object" },
    },
    trust: {
      input: {
        type: "object",
        properties: { sessionID: { type: "string" }, target: { type: "string" }, probe: { type: "string" } },
        required: ["sessionID"],
      },
      output: { type: "object" },
    },
  },
  events: { changed: { schema: sessionInput } },
};

export default {
  id: "agent-skills.gpu-watch",
  async setup(ctx, options = {}) {
    const shared = isRuntimeInstalled();
    const memoryTimers = new Map();
    const recentlyStopped = new Set();
    const runners = options.runners;
    const runnerPath = options.runnerPath ?? resolveRunnerPath();

    const clearMemory = (sessionID) => {
      const mem = memoryTimers.get(sessionID);
      if (mem) {
        clearInterval(mem.timer);
        memoryTimers.delete(sessionID);
      }
    };

    let rpc;
    function emitChanged(sessionID) {
      void rpc?.events.emit("changed", { sessionID }).catch(() => {});
    }

    async function runShared(action, { sessionID, target, probe, interval }) {
      const { content, details } = await callOpenCodeRuntimeTool(ctx, TOOL, { action, target, probe, interval }, sessionID);
      if (action === "check") return { text: content, ok: details.ok, idle: details.idle };
      if (action === "status") {
        const view = formatSidebar(details);
        return {
          text: content, record: details, nativeDue: details.nextDueAt ?? null,
          sidebarText: view ? [view.title, ...view.rows].join("\n") : "",
        };
      }
      emitChanged(sessionID);
      return action === "start" ? { text: content, record: details, backend: "runtime" }
        : { text: content, record: details, deleted: [] };
    }

    async function runMemoryTick(sessionID) {
      const mem = memoryTimers.get(sessionID);
      if (!mem || mem.running) return;
      const key = watchKey("opencode", sessionID);
      const cur = readWatch(key);
      if (!cur || !cur.active) {
        clearMemory(sessionID);
        return;
      }
      mem.running = true;
      try {
        const sample = await runWatchSample(cur, { fallbackDir: ctx.location?.directory || "", runners });
        const now = Date.now();
        mem.nextDueAt = now + (cur.intervalMs || 600_000);
        const { retained, added, nextSeen } = applySample(cur.seen || {}, sample);
        upsertWatch(key, (prev) => (!prev || !prev.active ? prev : {
          ...prev,
          seen: retained,
          lastRunAt: now,
          lastOk: sample.ok,
          lastSummary: sample.summary,
          lastError: sample.errors.length ? sample.errors.join("；") : null,
          lastIdleCount: sample.idle.length,
          nextDueAt: mem.nextDueAt,
          updatedAt: now,
        }));
        if (sample.ok && added.length) {
          const text = formatWakeupMessage(added, { sampledAt: formatIsoMinute(now), target: cur.label || "local" });
          await ctx.session.prompt({ sessionID, text, delivery: "steer" });
          const notifiedSummary = added.length === 1 ? added[0].label : `${added.length} 张空卡`;
          upsertWatch(key, (prev) => (!prev || !prev.active ? prev : {
            ...prev,
            seen: nextSeen,
            lastNotifiedAt: now,
            lastNotifiedSummary: notifiedSummary,
            updatedAt: now,
          }));
        }
      } catch (err) {
        console.error(`[gpu-watch] 会话 ${sessionID} 采样或提醒失败:`, err?.message ?? err);
      } finally {
        mem.running = false;
        emitChanged(sessionID);
      }
    }

    async function start({ sessionID, target, probe, interval, source = "Agent ", trustExplicit = false }) {
      if (shared) return runShared("start", { sessionID, target, probe, interval });
      const spec = resolveSpec({ cwd: ctx.location?.directory || "", target, probe, interval });
      const auto = ctx.experimental?.automation;
      if (auto?.create && spec.intervalMs < 60_000) {
        throw new Error("OpenCode 持久化监测（experimental.automation）的最短间隔为 1m，请改用 1m 及以上间隔");
      }
      let savedProbeSource = spec.probeSource;
      if (trustExplicit && probe && spec.probe) {
        trustProbe(spec);
        savedProbeSource = "trusted";
      } else {
        assertProbeTrusted(spec);
      }
      recentlyStopped.delete(sessionID);
      clearMemory(sessionID);
      await deleteSessionAutomations(auto, sessionID);

      const sample = await runProbe(spec, runners);
      const now = Date.now();
      const { nextSeen } = applySample({}, sample);
      const key = watchKey("opencode", sessionID);

      let backend = "memory";
      let automationID = null;
      let nextDueAt = now + spec.intervalMs;

      if (auto?.create) {
        const command = buildRunnerCommand({
          runner: runnerPath,
          sessionID,
          server: process.env.OPENCODE_SERVER,
          stateFile: process.env.GPU_WATCH_STATE,
        });
        try {
          const item = await auto.create({
            sessionID,
            name: `${NAME_PREFIX} ${spec.label}`,
            trigger: { type: "every", every: toAutomationEvery(spec.intervalMs) },
            action: { type: "shell", command },
          });
          backend = "automation";
          automationID = item.id;
          nextDueAt = dueTimeMs(item?.nextDueAt) ?? nextDueAt;
        } catch (err) {
          if (!isAutomationUnavailable(err)) throw err;
        }
      }

      const record = upsertWatch(key, () => ({
        host: "opencode",
        sessionID,
        directory: spec.projectRoot || ctx.location?.directory || "",
        active: true,
        backend,
        automationID,
        label: spec.label,
        probe: spec.probe,
        probeSource: savedProbeSource,
        hosts: spec.hosts,
        intervalMs: spec.intervalMs,
        maxUsedMiB: spec.maxUsedMiB,
        maxUtilPct: spec.maxUtilPct,
        minFreeMiB: spec.minFreeMiB,
        gpuIndices: spec.gpuIndices,
        minIdleCards: spec.minIdleCards,
        allowShared: spec.allowShared,
        timeoutSec: spec.timeoutSec,
        seen: sample.ok ? nextSeen : {},
        createdAt: now,
        nextDueAt,
        lastRunAt: now,
        lastOk: sample.ok,
        lastSummary: sample.summary,
        lastError: sample.errors.length ? sample.errors.join("；") : null,
        lastIdleCount: sample.idle.length,
        lastNotifiedAt: null,
        lastNotifiedSummary: null,
        lastAction: `${source}已开启${backend === "memory" ? "(内存)" : ""}`,
        updatedAt: now,
      }));

      if (backend === "memory") {
        const timer = setInterval(() => void runMemoryTick(sessionID), spec.intervalMs);
        memoryTimers.set(sessionID, { timer, nextDueAt, running: false });
      }

      emitChanged(sessionID);
      const memNote = backend === "memory" ? "（内存态·重启不保留）" : "";
      const taskNote = automationID ? `，定时任务 ${automationID}` : "";
      const head = `已开启空卡监测（${spec.label}，每 ${formatInterval(spec.intervalMs)}${taskNote}，下次 ${hhmm(nextDueAt)}）${memNote}`;
      if (!sample.ok) {
        return { text: `${head}；首次采样失败：${sample.errors.join("；")}`, record, backend };
      }
      const idleNote = sample.idle.length
        ? `；当前已有空卡：${sample.idle.map((c) => c.label).join("、")}`
        : "";
      return { text: `${head}；首次采样：${sample.summary}${idleNote}`, record, backend };
    }

    async function stop({ sessionID, source = "Agent " }) {
      if (shared) return runShared("stop", { sessionID });
      const auto = ctx.experimental?.automation;
      clearMemory(sessionID);
      const deleted = await deleteSessionAutomations(auto, sessionID);
      const key = watchKey("opencode", sessionID);
      const prev = readWatch(key);
      const wasActive = Boolean(prev?.active || deleted.length);
      const now = Date.now();
      const record = upsertWatch(key, (cur) => ({
        ...(cur || { host: "opencode", sessionID }),
        active: false,
        automationID: null,
        nextDueAt: null,
        lastAction: `${source}已关闭`,
        updatedAt: now,
      }));
      recentlyStopped.add(sessionID);
      emitChanged(sessionID);
      return {
        text: wasActive ? "当前会话的 GPU 空卡监测已关闭。" : "当前会话未开启 GPU 空卡监测。",
        record,
        deleted,
      };
    }

    async function check({ sessionID, target, probe }) {
      if (shared) return runShared("check", { sessionID, target, probe });
      const cur = readWatch(watchKey("opencode", sessionID));
      const reuseCurrent = !target && !probe && cur?.active;
      const spec = reuseCurrent
        ? {
          label: cur.label,
          probe: cur.probe,
          probeSource: cur.probeSource ?? (cur.probe ? "project-default" : ""),
          projectRoot: cur.directory || ctx.location?.directory || "",
          hosts: cur.hosts,
          intervalMs: cur.intervalMs,
          maxUsedMiB: cur.maxUsedMiB,
          maxUtilPct: cur.maxUtilPct,
          minFreeMiB: cur.minFreeMiB,
          gpuIndices: cur.gpuIndices,
          minIdleCards: cur.minIdleCards,
          allowShared: cur.allowShared,
          timeoutSec: cur.timeoutSec,
        }
        : resolveSpec({ cwd: ctx.location?.directory || "", target, probe });
      assertProbeTrusted(spec);
      const sample = await runProbe(spec, runners);
      return { ok: sample.ok, text: formatCheckResult(spec, sample), sample };
    }

    async function status({ sessionID }) {
      if (shared) return runShared("status", { sessionID });
      const snap = await watchSnapshot({
        auto: ctx.experimental?.automation,
        sessionID,
        memoryTimers,
        showStopped: recentlyStopped.has(sessionID),
      });
      return {
        text: formatStatusText(snap.record, { nextDueAt: snap.nativeDue, showBackend: true }),
        sidebarText: snap.view ? [snap.view.title, ...snap.view.rows].join("\n") : "",
        nativeDue: snap.nativeDue ?? null,
        record: snap.record,
      };
    }

    rpc = await ctx.rpc?.register(gpuWatchStatusRpc, {
      status,
      start: (args) => start({ ...args, source: args.source ?? "手动", trustExplicit: Boolean(args.probe) }),
      stop: (args) => stop({ ...args, source: args.source ?? "手动" }),
      check,
      trust: async (args) => trustTarget({ cwd: shared ? await sessionDirectory(ctx, args.sessionID) : ctx.location?.directory || "", target: args.target, probe: args.probe }),
    });

    const registration = await ctx.tool.transform((editor) => {
      editor.add({
        name: TOOL,
        options: { codemode: false },
        description:
          "Monitor local or remote GPUs/accelerators and wake THIS session (delivery=steer) when a new idle card appears. " +
          "Built-in nvidia-smi supports local/SSH hosts; for project-specific rules, Ascend NPU, PPU or Slurm, " +
          "customize <projectRoot>/.agents/gpu-watch.json or <projectRoot>/.agents/gpu-watch/probe.py (or probes/<name>.py) outputting JSON {summary, idle:[{id,label}]}. " +
          "Project probes require /gpu-watch trust before first use; shared runtime checks explicit probes too. " +
          "Uses the shared runtime when installed, otherwise experimental.automation or memory timers with notice. " +
          "Stop monitoring when waiting tasks finish. Actions: start, status, stop, check.",
        input: {
          type: "object",
          properties: {
            action: { type: "string", enum: ["start", "status", "stop", "check"], description: "Action to perform" },
            target: { type: "string", description: 'Profile name, project probe name, or comma-separated hosts, e.g. "local" or "local,a800"' },
            probe: { type: "string", description: "Custom probe script path (absolute or relative to projectRoot) or shell command outputting JSON {summary, idle:[{id,label}]}" },
            interval: { type: "string", description: 'Polling interval, e.g. "5m", "10m", "30m" (default 10m)' },
          },
          required: ["action"],
          additionalProperties: false,
        },
        async execute(args, c) {
          const action = args?.action;
          if (action === "status") {
            const res = await status({ sessionID: c.sessionID });
            return { content: res.text, metadata: { active: Boolean(res.record?.active), backend: res.record?.backend ?? null } };
          }
          if (action === "stop") {
            const res = await stop({ sessionID: c.sessionID, source: "Agent " });
            return { content: res.text, metadata: { deleted: res.deleted } };
          }
          if (action === "check") {
            const res = await check({ sessionID: c.sessionID, target: args?.target, probe: args?.probe });
            return { content: res.text, metadata: { ok: res.ok, idle: shared ? res.idle : res.sample.idle.length } };
          }
          if (action === "start") {
            const res = await start({
              sessionID: c.sessionID,
              target: args?.target,
              probe: args?.probe,
              interval: args?.interval,
              source: "Agent ",
            });
            return {
              content: res.text,
              metadata: { backend: res.backend, automationID: res.record?.automationID ?? null },
            };
          }
          throw new Error("未知 action：请使用 start、status、stop 或 check");
        },
      });
    });

    return async () => {
      for (const mem of memoryTimers.values()) clearInterval(mem.timer);
      memoryTimers.clear();
      await registration.dispose();
      await rpc?.dispose();
    };
  },
};
