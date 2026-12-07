import { execFile } from "node:child_process";
import { closeSync, existsSync, mkdirSync, openSync, readFileSync, renameSync, statSync, unlinkSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, extname, join } from "node:path";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);

export const TOOL = "gpu_watch";
export const NAME_PREFIX = "gpu-watch:";
export const DEFAULT_INTERVAL_MS = 10 * 60_000;
export const MIN_INTERVAL_MS = 10_000;
export const MAX_INTERVAL_MS = 24 * 3_600_000;
export const DEFAULT_MAX_USED_MIB = 1024;
export const DEFAULT_MAX_UTIL_PCT = 5;
export const DEFAULT_TIMEOUT_SEC = 15;

const SEPARATOR = "\n--compute-apps--\n";
const NVIDIA_PROBE =
  "nvidia-smi --query-gpu=index,uuid,memory.used,memory.free,memory.total,utilization.gpu --format=csv,noheader,nounits" +
  " && printf '\\n--compute-apps--\\n' && " +
  "nvidia-smi --query-compute-apps=gpu_uuid --format=csv,noheader,nounits";

const UNIT = {
  s: 1000, sec: 1000, secs: 1000, second: 1000, seconds: 1000,
  m: 60_000, min: 60_000, mins: 60_000, minute: 60_000, minutes: 60_000,
  h: 3_600_000, hr: 3_600_000, hrs: 3_600_000, hour: 3_600_000, hours: 3_600_000,
};

export const hhmm = (t) => new Date(t).toTimeString().slice(0, 5);

export function formatIsoMinute(ts = Date.now()) {
  const d = new Date(ts);
  const pad = (n) => String(n).padStart(2, "0");
  const offsetMin = -d.getTimezoneOffset();
  const sign = offsetMin >= 0 ? "+" : "-";
  const abs = Math.abs(offsetMin);
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}${sign}${pad(Math.floor(abs / 60))}:${pad(abs % 60)}`;
}

export function isCompiledBunBinary(execPath = process.execPath) {
  return Boolean(process.versions?.bun) && !/^(?:bun|node)(?:\.exe)?$/i.test(basename(String(execPath || "")));
}

export function dataDir() {
  return process.env.AGENT_SKILLS_DATA_DIR
    || join(process.env.XDG_DATA_HOME || join(homedir(), ".local", "share"), "agent-skills");
}

export function stateDir() {
  return process.env.AGENT_SKILLS_STATE_DIR
    || join(process.env.XDG_STATE_HOME || join(homedir(), ".local", "state"), "agent-skills");
}

export function configPath() {
  return process.env.GPU_WATCH_CONFIG || join(dataDir(), "gpu-watch.json");
}

export function probesDir() {
  return join(dataDir(), "gpu-watch", "probes");
}

export function statePath() {
  return process.env.GPU_WATCH_STATE || join(stateDir(), "gpu-watch.json");
}

export function watchKey(host, sessionID) {
  return `${host}:${sessionID}`;
}

export function parseInterval(raw) {
  if (typeof raw === "number") {
    const ms = Math.round(raw);
    return Number.isFinite(ms) && ms >= MIN_INTERVAL_MS && ms <= MAX_INTERVAL_MS ? ms : undefined;
  }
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
  if (!Number.isFinite(ms) || ms < MIN_INTERVAL_MS || ms > MAX_INTERVAL_MS) return undefined;
  return ms;
}

export function formatInterval(ms) {
  const safe = Math.max(1000, Math.round(ms));
  if (safe % 3_600_000 === 0) return `${safe / 3_600_000}h`;
  if (safe % 60_000 === 0) return `${safe / 60_000}m`;
  if (safe > 60_000) {
    const m = Math.floor(safe / 60_000);
    const s = Math.round((safe % 60_000) / 1000);
    return s ? `${m}m${s}s` : `${m}m`;
  }
  return `${Math.round(safe / 1000)}s`;
}

export function toAutomationEvery(ms) {
  const safe = Math.max(MIN_INTERVAL_MS, Math.round(ms));
  if (safe % 3_600_000 === 0) {
    const h = safe / 3_600_000;
    return `${h} ${h === 1 ? "hour" : "hours"}`;
  }
  if (safe % 60_000 === 0) {
    const m = safe / 60_000;
    return `${m} ${m === 1 ? "minute" : "minutes"}`;
  }
  const s = Math.round(safe / 1000);
  return `${s} ${s === 1 ? "second" : "seconds"}`;
}

export function loadConfig() {
  const defaults = {
    interval: "10m",
    maxUsedMiB: DEFAULT_MAX_USED_MIB,
    maxUtilPct: DEFAULT_MAX_UTIL_PCT,
    timeoutSec: DEFAULT_TIMEOUT_SEC,
    defaultProfile: "local",
    profiles: {},
  };
  const file = configPath();
  if (!existsSync(file)) return defaults;
  try {
    const raw = JSON.parse(readFileSync(file, "utf8"));
    if (!raw || typeof raw !== "object") return defaults;
    return {
      ...defaults,
      ...raw,
      profiles: raw.profiles && typeof raw.profiles === "object" ? raw.profiles : {},
    };
  } catch (err) {
    throw new Error(`无法解析 ${file}：${err?.message ?? err}`);
  }
}

function findNamedProbe(name) {
  if (!name || /[\\/]/.test(name) || name.includes("..")) return undefined;
  const dir = probesDir();
  for (const candidate of [name, `${name}.py`, `${name}.sh`, `${name}.mjs`, `${name}.js`]) {
    const full = join(dir, candidate);
    if (existsSync(full)) return full;
  }
  return undefined;
}

function parseHosts(raw) {
  const list = Array.isArray(raw)
    ? raw.map((item) => String(item).trim()).filter(Boolean)
    : String(raw ?? "").split(/[\s,]+/).map((item) => item.trim()).filter(Boolean);
  for (const host of list) {
    if (host.startsWith("-") || /[\r\n\0]/.test(host)) {
      throw new Error(`非法主机名：${host}`);
    }
  }
  return list;
}

export function resolveSpec(opts = {}, config = loadConfig()) {
  const target = typeof opts.target === "string" ? opts.target.trim() : "";
  const explicitProbe = typeof opts.probe === "string" ? opts.probe.trim() : "";
  const profileKey = target || (!explicitProbe ? config.defaultProfile : "");
  const profile = !explicitProbe && profileKey && config.profiles?.[profileKey] && typeof config.profiles[profileKey] === "object"
    ? config.profiles[profileKey]
    : null;

  const rawInterval = opts.interval ?? profile?.interval ?? config.interval ?? "10m";
  const intervalMs = parseInterval(rawInterval);
  if (!intervalMs) {
    throw new Error(`非法轮询间隔 "${rawInterval}"（支持 10s–24h，例如 5m、10m、1h）`);
  }

  const maxUsedMiB = Number(opts.maxUsedMiB ?? profile?.maxUsedMiB ?? config.maxUsedMiB ?? DEFAULT_MAX_USED_MIB);
  const maxUtilPct = Number(opts.maxUtilPct ?? profile?.maxUtilPct ?? config.maxUtilPct ?? DEFAULT_MAX_UTIL_PCT);
  const timeoutSec = Number(opts.timeoutSec ?? profile?.timeoutSec ?? config.timeoutSec ?? DEFAULT_TIMEOUT_SEC);

  const namedProbe = !explicitProbe && !profile ? findNamedProbe(target) : undefined;
  const probe = explicitProbe || (typeof profile?.probe === "string" ? profile.probe.trim() : "") || namedProbe || "";

  if (probe) {
    const firstToken = probe.split(/\s+/)[0] || "custom";
    const label = target || (profile ? profileKey : basename(firstToken));
    return { label, probe, hosts: [], intervalMs, maxUsedMiB, maxUtilPct, timeoutSec };
  }

  const hosts = parseHosts(profile?.hosts ?? (target || config.defaultProfile || "local"));
  if (!hosts.length) throw new Error("请指定至少一台主机（如 local）或自定义探针");
  return {
    label: profile ? profileKey : hosts.join(","),
    probe: "",
    hosts,
    intervalMs,
    maxUsedMiB,
    maxUtilPct,
    timeoutSec,
  };
}

export function parseNvidiaOutput(stdout, host, { maxUsedMiB = DEFAULT_MAX_USED_MIB, maxUtilPct = DEFAULT_MAX_UTIL_PCT } = {}) {
  const idx = stdout.indexOf(SEPARATOR);
  if (idx === -1) throw new Error("GPU 和计算进程快照不完整");
  const gpuText = stdout.slice(0, idx).trim();
  const appText = stdout.slice(idx + SEPARATOR.length).trim();
  if (!gpuText) throw new Error("未检测到 GPU 行");

  const gpus = [];
  for (const line of gpuText.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    const parts = trimmed.split(",").map((p) => p.trim());
    if (parts.length < 6) throw new Error("GPU 快照字段缺失");
    const [indexStr, uuid, usedStr, freeStr, totalStr, utilStr] = parts;
    const index = Number(indexStr);
    const usedMiB = Number(usedStr);
    const freeMiB = Number(freeStr);
    const totalMiB = Number(totalStr);
    const utilPct = Number(utilStr);
    if (!uuid || [index, usedMiB, freeMiB, totalMiB, utilPct].some((v) => !Number.isFinite(v))) {
      throw new Error(`GPU 快照解析失败：${trimmed}`);
    }
    gpus.push({ index, uuid, usedMiB, freeMiB, totalMiB, utilPct });
  }
  if (!gpus.length) throw new Error("GPU 列表为空");

  const gpuUuids = new Set(gpus.map((g) => g.uuid));
  const busy = new Set();
  for (const line of appText.split(/\r?\n/)) {
    const uuid = line.trim();
    if (!uuid || uuid === "[N/A]" || uuid === "N/A") continue;
    if (!gpuUuids.has(uuid)) throw new Error("计算进程快照与 GPU 列表不一致");
    busy.add(uuid);
  }

  const idle = gpus
    .filter((g) => g.usedMiB < maxUsedMiB && g.utilPct <= maxUtilPct && !busy.has(g.uuid))
    .map((g) => ({
      id: `${host}:${g.uuid}`,
      label: `${host} GPU ${g.index}（空闲 ${(g.freeMiB / 1024).toFixed(1)} GiB）`,
    }));

  return { scope: host, ok: true, total: gpus.length, idle, summary: `${host} ${idle.length}/${gpus.length}空` };
}

export function parseCustomProbeOutput(stdout) {
  let parsed;
  try {
    parsed = JSON.parse(String(stdout ?? "").trim());
  } catch (err) {
    throw new Error(`自定义探针输出不是有效 JSON：${err?.message ?? err}`);
  }
  if (!parsed || typeof parsed !== "object" || !Array.isArray(parsed.idle)) {
    throw new Error('自定义探针 JSON 须包含数组字段 "idle"');
  }

  const scopes = {};
  const failedScopes = new Set(Array.isArray(parsed.failedScopes) ? parsed.failedScopes.map(String) : []);
  if (parsed.scopes && typeof parsed.scopes === "object") {
    for (const [scope, cards] of Object.entries(parsed.scopes)) {
      if (failedScopes.has(scope)) continue;
      if (!Array.isArray(cards)) throw new Error(`探针 scopes.${scope} 必须是数组`);
      scopes[scope] = cards.map(validateIdleCard);
    }
  } else {
    scopes.probe = parsed.idle.map(validateIdleCard);
  }

  const allIdle = Object.values(scopes).flat();
  const summary = typeof parsed.summary === "string" && parsed.summary.trim()
    ? parsed.summary.trim()
    : `${allIdle.length} 空卡`;
  const errors = Array.isArray(parsed.errors) ? parsed.errors.map(String).filter(Boolean) : [];

  return {
    ok: Object.keys(scopes).length > 0,
    scopes,
    failedScopes: [...failedScopes],
    idle: allIdle,
    summary,
    errors,
  };
}

function validateIdleCard(card) {
  if (!card || typeof card !== "object") throw new Error("idle 条目必须是对象");
  const id = typeof card.id === "string" ? card.id.trim() : "";
  const label = typeof card.label === "string" ? card.label.trim() : "";
  if (!id || !label) throw new Error('idle 条目须包含非空字符串 "id" 和 "label"');
  return { id, label };
}

async function execNvidiaHost(host, timeoutMs) {
  if (host === "local") {
    const { stdout } = await execFileAsync("bash", ["-c", NVIDIA_PROBE], { timeout: timeoutMs, maxBuffer: 4 * 1024 * 1024 });
    return stdout;
  }
  const { stdout } = await execFileAsync(
    "ssh",
    ["-o", "BatchMode=yes", "-o", "ConnectTimeout=10", "--", host, NVIDIA_PROBE],
    { timeout: timeoutMs, maxBuffer: 4 * 1024 * 1024 },
  );
  return stdout;
}

const expandHome = (p) => (typeof p === "string" && p.startsWith("~/") ? join(homedir(), p.slice(2)) : p);

async function execCustomProbe(probe, timeoutMs) {
  const trimmed = expandHome(probe.trim());
  if (existsSync(trimmed) && !/\s/.test(trimmed)) {
    const ext = extname(trimmed).toLowerCase();
    if (ext === ".py") {
      const { stdout } = await execFileAsync("python3", [trimmed], { timeout: timeoutMs, maxBuffer: 4 * 1024 * 1024 });
      return stdout;
    }
    if (ext === ".mjs" || ext === ".js") {
      const env = isCompiledBunBinary() ? { ...process.env, BUN_BE_BUN: "1" } : process.env;
      const { stdout } = await execFileAsync(process.execPath, [trimmed], { timeout: timeoutMs, maxBuffer: 4 * 1024 * 1024, env });
      return stdout;
    }
    if (ext === ".sh") {
      const { stdout } = await execFileAsync("bash", [trimmed], { timeout: timeoutMs, maxBuffer: 4 * 1024 * 1024 });
      return stdout;
    }
    const { stdout } = await execFileAsync(trimmed, [], { timeout: timeoutMs, maxBuffer: 4 * 1024 * 1024 });
    return stdout;
  }
  const { stdout } = await execFileAsync("bash", ["-c", trimmed], { timeout: timeoutMs, maxBuffer: 4 * 1024 * 1024 });
  return stdout;
}

export async function runProbe(spec, runners = {}) {
  const timeoutMs = Math.max(3000, Number(spec.timeoutSec ?? DEFAULT_TIMEOUT_SEC) * 1000);
  if (spec.probe) {
    const run = runners.custom ?? execCustomProbe;
    try {
      const stdout = await run(spec.probe, timeoutMs);
      return parseCustomProbeOutput(stdout);
    } catch (err) {
      const msg = (err?.stderr || err?.message || String(err)).trim().split(/\r?\n/)[0];
      return { ok: false, scopes: {}, failedScopes: ["probe"], idle: [], summary: "", errors: [msg] };
    }
  }

  const runHost = runners.nvidia ?? execNvidiaHost;
  const scopes = {};
  const failedScopes = [];
  const summaryParts = [];
  const errors = [];
  const idle = [];

  for (const host of spec.hosts) {
    try {
      const stdout = await runHost(host, timeoutMs);
      const res = parseNvidiaOutput(stdout, host, spec);
      scopes[host] = res.idle;
      idle.push(...res.idle);
      summaryParts.push(res.summary);
    } catch (err) {
      failedScopes.push(host);
      const msg = (err?.stderr || err?.message || String(err)).trim().split(/\r?\n/)[0];
      summaryParts.push(`${host} 异常`);
      errors.push(`${host}：${msg}`);
    }
  }

  return {
    ok: Object.keys(scopes).length > 0,
    scopes,
    failedScopes,
    idle,
    summary: summaryParts.join(" · "),
    errors,
  };
}

export function applySample(prevSeen = {}, sample) {
  const retained = {};
  for (const [scope, ids] of Object.entries(prevSeen)) {
    if (Array.isArray(ids)) retained[scope] = [...ids];
  }

  const observed = {};
  const added = [];
  for (const [scope, cards] of Object.entries(sample.scopes || {})) {
    const ids = [...new Set(cards.map((c) => c.id))].sort();
    observed[scope] = ids;
    const idSet = new Set(ids);
    if (Array.isArray(retained[scope])) {
      retained[scope] = retained[scope].filter((id) => idSet.has(id));
    }
    const keptSet = new Set(retained[scope] || []);
    for (const card of cards) {
      if (!keptSet.has(card.id)) added.push(card);
    }
  }

  const nextSeen = { ...retained, ...observed };
  return { retained, added, nextSeen };
}

export function parseCommandArgs(raw) {
  const trimmed = String(raw ?? "").trim();
  if (!trimmed) return { sub: "status" };
  const tokens = trimmed.split(/\s+/);
  const sub = tokens[0].toLowerCase();
  const rest = trimmed.slice(tokens[0].length).trim();

  if (sub === "on" || sub === "start") {
    if (!rest) return { sub: "start" };
    if (/^probe\s+/i.test(rest)) {
      return { sub: "start", probe: rest.replace(/^probe\s+/i, "").trim() };
    }
    const parts = rest.split(/\s+/);
    let interval;
    const targetParts = [];
    for (const part of parts) {
      if (!interval && parseInterval(part)) interval = part;
      else targetParts.push(part);
    }
    return { sub: "start", target: targetParts.length ? targetParts.join(",") : undefined, interval };
  }
  if (sub === "off" || sub === "stop") return { sub: "stop" };
  if (sub === "status") return { sub: "status" };
  if (sub === "now" || sub === "check") {
    if (/^probe\s+/i.test(rest)) return { sub: "check", probe: rest.replace(/^probe\s+/i, "").trim() };
    return { sub: "check", target: rest || undefined };
  }
  return { sub: "help" };
}

export function formatCheckResult(spec, sample) {
  if (!sample.ok) return `探测失败（${spec.label}）：${sample.errors.join("；")}`;
  const idleText = sample.idle.length
    ? `\n空卡：${sample.idle.map((c) => c.label).join("、")}`
    : "\n空卡：无";
  const errText = sample.errors.length ? `\n部分失败：${sample.errors.join("；")}` : "";
  return `探测完成（${spec.label}）：${sample.summary}${idleText}${errText}`;
}

export function formatStatusText(record, { nextDueAt, showBackend = false } = {}) {
  if (!record || !record.active) return "当前会话未开启 GPU 空卡监测。";
  const backendNote = showBackend
    ? `，${record.backend === "memory" ? "内存态·重启不保留" : "持久化 automation"}`
    : "";
  const lines = [
    `状态：运行中（${record.label}，每 ${formatInterval(record.intervalMs)}${backendNote}）`,
    record.probe ? `探针：${record.probe}` : `主机：${(record.hosts || []).join(", ")}`,
  ];
  if (record.automationID) lines.push(`定时任务：${record.automationID}`);
  if (record.lastRunAt) {
    lines.push(record.lastOk === false
      ? `最近采样：${hhmm(record.lastRunAt)} 报错（${record.lastError}）`
      : `最近采样：${hhmm(record.lastRunAt)} ${record.lastSummary}`);
  }
  const due = nextDueAt ?? record.nextDueAt;
  if (due) lines.push(`下次采样：${hhmm(due)}`);
  if (record.lastNotifiedAt) lines.push(`最近提醒：${hhmm(record.lastNotifiedAt)} ${record.lastNotifiedSummary}`);
  return lines.join("\n");
}

export function formatWakeupMessage(added, meta = {}) {
  const sampledAt = typeof meta === "string" ? meta : (meta?.sampledAt || formatIsoMinute());
  const target = typeof meta === "object" && meta?.target ? meta.target : "local";
  const labels = added.map((c) => c.label).join("、");
  return [
    "[plugin-message] source: gpu-watch",
    `Target: ${target} · Sampled-At: ${sampledAt}`,
    "Note: 此条消息由 gpu-watch 插件自动注入，并非用户此刻手动输入，也不代表新的运行授权。",
    "",
    `检测到新空卡：${labels}。`,
    '请结合当前会话所处阶段（探索、排查或已授权实验）复查实时卡况后再决定是否使用；若本会话不再需要等卡，可调用 gpu_watch(action="stop") 关闭监测。',
  ].join("\n");
}

export function formatSidebar(record, opts = {}) {
  const nextDueAt = opts.nextDueAt ?? record?.nextDueAt;
  const memoryFallback = Boolean(opts.memoryFallback ?? (record?.backend === "memory"));
  const showStopped = opts.showStopped ?? true;
  if (!record || (!record.active && (!showStopped || !record.lastAction))) return null;

  if (!record.active) {
    return {
      title: "GPU Watch · 已关闭",
      rows: [
        `${hhmm(record.updatedAt || Date.now())} ${record.lastAction || "已关闭"}`,
      ],
      statusBadge: undefined,
    };
  }

  const rows = [
    `${record.label || "local"} · 每 ${formatInterval(record.intervalMs || DEFAULT_INTERVAL_MS)}`,
  ];
  if (record.lastRunAt) {
    const detail = record.lastOk === false
      ? `报错: ${(record.lastError || "探针失败").slice(0, 48)}`
      : (record.lastSummary || `${record.lastIdleCount ?? 0} 空卡`);
    rows.push(`${hhmm(record.lastRunAt)} ${detail}`);
  } else {
    rows.push("等待首次采样");
  }
  if (nextDueAt) rows.push(`下次 ${hhmm(nextDueAt)}`);
  if (record.lastNotifiedAt && record.lastNotifiedSummary) {
    rows.push(`${hhmm(record.lastNotifiedAt)} 已提醒 ${record.lastNotifiedSummary}`);
  }
  if (memoryFallback) rows.push("重启不保留（未启用 automation）");

  const badgeMain = record.lastOk === false
    ? "GPU 异常"
    : record.lastRunAt
      ? `GPU ${record.lastIdleCount ?? 0}空`
      : "GPU 监测中";
  const statusBadge = nextDueAt ? `${badgeMain} ${hhmm(nextDueAt)}` : badgeMain;
  const title = `GPU Watch · ${record.lastOk === false ? "异常" : "运行中"}${memoryFallback ? " · 内存态" : ""}`;
  return { title, rows, statusBadge };
}

function readStateRaw(file = statePath()) {
  try {
    const parsed = JSON.parse(readFileSync(file, "utf8"));
    if (parsed && typeof parsed === "object" && parsed.watches && typeof parsed.watches === "object") {
      return { version: 1, watches: parsed.watches };
    }
  } catch {
    // 首次创建或状态损坏时重置为空
  }
  return { version: 1, watches: {} };
}

function writeStateRaw(data, file = statePath()) {
  mkdirSync(dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.${Math.random().toString(36).slice(2, 8)}.tmp`;
  writeFileSync(tmp, JSON.stringify(data, null, 2) + "\n", "utf8");
  renameSync(tmp, file);
}

function acquireLock(lockFile, timeoutMs = 5000) {
  mkdirSync(dirname(lockFile), { recursive: true });
  const deadline = Date.now() + timeoutMs;
  while (true) {
    try {
      const fd = openSync(lockFile, "wx");
      writeFileSync(fd, `${process.pid}\n`);
      return fd;
    } catch (err) {
      if (err?.code !== "EEXIST") throw err;
      try {
        const st = statSync(lockFile);
        if (Date.now() - st.mtimeMs > 30_000) {
          unlinkSync(lockFile);
          continue;
        }
      } catch {
        continue;
      }
      if (Date.now() >= deadline) throw new Error(`等待状态锁超时：${lockFile}`);
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 25);
    }
  }
}

export function withStateLock(fn, file = statePath()) {
  const lockFile = `${file}.lock`;
  const fd = acquireLock(lockFile);
  try {
    const state = readStateRaw(file);
    let dirty = false;
    const save = () => { dirty = true; };
    const result = fn(state, save);
    if (dirty) writeStateRaw(state, file);
    return result;
  } finally {
    try { closeSync(fd); } catch {}
    try { unlinkSync(lockFile); } catch {}
  }
}

export function readWatch(key, file = statePath()) {
  const state = readStateRaw(file);
  return state.watches[key] ?? null;
}

export function upsertWatch(key, updater, file = statePath()) {
  return withStateLock((state, save) => {
    const prev = state.watches[key] ?? null;
    const next = updater(prev);
    if (next === null) delete state.watches[key];
    else state.watches[key] = next;
    save();
    return next;
  }, file);
}
