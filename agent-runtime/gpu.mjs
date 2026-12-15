import { realpathSync } from "node:fs";
import {
  applySample, assertProbeTrusted, formatCheckResult, formatInterval, formatStatusText,
  formatWakeupMessage, hhmm, resolveSpec, runProbe,
} from "../gpu-watch/core.mjs";

function resolveWatch(ctx, options, directory) {
  if (realpathSync(ctx.projectRoot) !== ctx.projectRoot) throw new Error("项目路径已改变");
  const spec = resolveSpec({ ...options, cwd: ctx.projectRoot });
  if (directory && spec.projectRoot !== directory) throw new Error("项目根已改变，请重新开启监测");
  // 模型传入的 probe 也不能绕过长期运行服务的指纹校验。
  if (spec.probe) spec.probeSource = "runtime";
  assertProbeTrusted(spec);
  return spec;
}

function sampled(record, spec, sample, first) {
  const now = Date.now();
  const { nextSeen, added } = applySample(record.seen, sample);
  const next = {
    ...record, label: spec.label, hosts: spec.hosts, probe: spec.probe, intervalMs: spec.intervalMs,
    seen: nextSeen, lastRunAt: now, updatedAt: now, nextDueAt: now + spec.intervalMs,
    lastOk: sample.ok, lastIdleCount: sample.idle.length, lastSummary: sample.summary,
    lastError: sample.errors.join("；") || null,
  };
  if (!first && sample.ok && added.length) {
    next.lastNotifiedAt = now;
    next.lastNotifiedSummary = added.length === 1 ? added[0].label : `${added.length} 张空卡`;
    return { next, message: formatWakeupMessage(added, { target: spec.label }) };
  }
  return { next };
}

export function createWatches(store) {
  const running = new Map();
  const key = ({ host, sessionID, projectRoot }) => JSON.stringify([host, sessionID, projectRoot]);

  async function sample(record, firstSpec) {
    const id = key(record);
    const operation = {};
    running.set(id, operation);
    try {
      let spec, result;
      try {
        spec = firstSpec ?? resolveWatch(record, record.options, record.directory);
        result = await runProbe(spec);
      } catch (error) {
        spec = record;
        result = { ok: false, summary: "", idle: [], scopes: {}, errors: [error.message] };
      }
      // stop 或新 start 可在探针运行中抵达，旧结果不得复活任务。
      if (running.get(id) !== operation) return null;
      const { next, message } = sampled(record, spec, result, Boolean(firstSpec));
      store.saveWatch(next, message);
      return { next, result };
    } finally {
      if (running.get(id) === operation) running.delete(id);
    }
  }

  return {
    tick(now) {
      for (const record of store.dueWatches(now)) {
        if (!running.has(key(record))) void sample(record).catch(error => console.error("[gpu-watch]", error.message));
      }
    },
    close() { running.clear(); },
    async execute(ctx, { action, target, probe, interval }) {
      const current = store.watch(ctx);
      if (action === "status") {
        return { content: formatStatusText(current, { showBackend: true }), details: current ?? { active: false } };
      }
      if (action === "stop") {
        const pending = running.delete(key(ctx));
        const details = { ...ctx, active: false, backend: "runtime", nextDueAt: null, updatedAt: Date.now(), lastAction: "已关闭" };
        store.saveWatch(details);
        return { content: current?.active || pending ? "当前会话的 GPU 空卡监测已关闭。" : "当前会话未开启 GPU 空卡监测。", details };
      }
      const reuse = action === "check" && !target && !probe && current?.active;
      const options = reuse ? current.options : { target, probe, interval };
      const spec = resolveWatch(ctx, options, reuse ? current.directory : undefined);
      if (action === "check") {
        const result = await runProbe(spec);
        return { content: formatCheckResult(spec, result), details: { ok: result.ok, idle: result.idle.length } };
      }
      const first = await sample({ ...ctx, options, directory: spec.projectRoot, backend: "runtime", active: true }, spec);
      if (!first) throw new Error("监测已取消或被替换");
      const { next, result } = first;
      const head = `已开启空卡监测（共享 runtime，${spec.label}，每 ${formatInterval(spec.intervalMs)}，下次 ${hhmm(next.nextDueAt)}）`;
      const idle = result.idle.length ? `；当前已有空卡：${result.idle.map(c => c.label).join("、")}` : "";
      const note = result.ok ? `首次采样：${result.summary}${idle}` : `首次采样失败：${next.lastError}`;
      return { content: `${head}；${note}`, details: next };
    },
  };
}
