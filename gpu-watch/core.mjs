import { execFile, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { closeSync, existsSync, mkdirSync, openSync, readFileSync, realpathSync, renameSync, statSync, unlinkSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, extname, isAbsolute, join, resolve } from "node:path";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);

export const TOOL = "gpu_watch";
export const NAME_PREFIX = "gpu-watch:";
export const PROJECT_CONFIG_REL = ".agents/gpu-watch.json";
export const PROJECT_WATCH_DIR_REL = ".agents/gpu-watch";
export const PROJECT_PROBES_REL = ".agents/gpu-watch/probes";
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

export function stateDir() {
  return process.env.AGENT_SKILLS_STATE_DIR
    || join(process.env.XDG_STATE_HOME || join(homedir(), ".local", "state"), "agent-skills");
}

export function findProjectRoot(cwd) {
  if (typeof cwd !== "string" || !cwd.trim()) return "";
  const start = resolve(cwd.trim());
  let gitRoot = "";
  let cur = start;
  while (true) {
    if (existsSync(join(cur, ".git"))) {
      gitRoot = cur;
      break;
    }
    const parent = dirname(cur);
    if (parent === cur) break;
    cur = parent;
  }
  if (!gitRoot) return start;
  let dir = start;
  while (true) {
    if (existsSync(join(dir, PROJECT_CONFIG_REL)) || existsSync(join(dir, PROJECT_WATCH_DIR_REL))) {
      return dir;
    }
    if (dir === gitRoot) return gitRoot;
    const parent = dirname(dir);
    if (parent === dir) return gitRoot;
    dir = parent;
  }
}

export function projectConfigPath(projectRoot) {
  return projectRoot ? join(projectRoot, PROJECT_CONFIG_REL) : "";
}

export function projectProbesDir(projectRoot) {
  return projectRoot ? join(projectRoot, PROJECT_PROBES_REL) : "";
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

const PROBE_SCRIPT_EXT_RE = /\.(?:py|sh|mjs|js)$/i;
const expandHome = (p) => (typeof p === "string" && p.startsWith("~/") ? join(homedir(), p.slice(2)) : p);

function isRegularFile(filePath) {
  try {
    return existsSync(filePath) && statSync(filePath).isFile();
  } catch {
    return false;
  }
}

export function normalizeProbePath(rawProbe, projectRoot = "") {
  const trimmed = String(rawProbe ?? "").trim();
  if (!trimmed) return "";
  const expanded = expandHome(trimmed);
  if (isAbsolute(expanded) || !projectRoot) return expanded;
  const candidate = resolve(projectRoot, expanded);
  if (isRegularFile(candidate)) return candidate;
  if (/\s/.test(expanded)) return expanded;
  if (
    existsSync(candidate) ||
    /^(?:\.\.?[\\/]|(?:\.agents)[\\/])/.test(expanded) ||
    PROBE_SCRIPT_EXT_RE.test(expanded)
  ) {
    return candidate;
  }
  return expanded;
}

function parseMinFreeMiB(raw) {
  if (raw === undefined || raw === null || raw === "") return 0;
  if (typeof raw === "boolean" || (typeof raw === "string" && raw.trim() === "")) {
    throw new Error(`非法 minFreeMiB "${raw}"（须为非负数字，单位 MiB）`);
  }
  const val = Number(raw);
  if (!Number.isFinite(val) || val < 0) {
    throw new Error(`非法 minFreeMiB "${raw}"（须为非负数字，单位 MiB）`);
  }
  return val;
}

function parseMinIdleCards(raw) {
  const val = raw === undefined || raw === null || raw === "" ? 1 : Number(raw);
  if (!Number.isInteger(val) || val < 1) {
    throw new Error(`非法 minIdleCards "${raw}"（须为 ≥ 1 的整数）`);
  }
  return val;
}

function parseAllowShared(raw) {
  if (raw === undefined || raw === null) return false;
  if (typeof raw === "boolean") return raw;
  throw new Error(`非法 allowShared "${raw}"（须为布尔值 true 或 false）`);
}

function parseOptionalThreshold(raw, name, max = Infinity) {
  if (raw === undefined || raw === null || raw === "") return undefined;
  if (typeof raw === "boolean" || (typeof raw === "string" && raw.trim() === "")) {
    const range = Number.isFinite(max) ? `0–${max} 的数字` : "非负数字";
    throw new Error(`非法 ${name} "${raw}"（须为 ${range}）`);
  }
  const val = Number(raw);
  if (!Number.isFinite(val) || val < 0 || val > max) {
    const range = Number.isFinite(max) ? `0–${max} 的数字` : "非负数字";
    throw new Error(`非法 ${name} "${raw}"（须为 ${range}）`);
  }
  return val;
}

const firstDefined = (...vals) => vals.find((v) => v !== undefined);

function parseGpuIndices(raw) {
  if (raw === undefined || raw === null) return undefined;
  if (!Array.isArray(raw) || raw.length === 0) {
    throw new Error("非法 gpuIndices（须为非空非负整数数组，例如 [0, 1]）");
  }
  const out = [];
  const seen = new Set();
  for (const item of raw) {
    const val = typeof item === "string" ? item.trim() : item;
    if (val === "" || val === null || val === undefined || typeof val === "boolean") {
      throw new Error(`非法 gpuIndices 元素 "${item}"（须为非负整数）`);
    }
    const idx = typeof val === "number" ? val : Number(val);
    if (!Number.isInteger(idx) || idx < 0) {
      throw new Error(`非法 gpuIndices 元素 "${item}"（须为非负整数）`);
    }
    if (!seen.has(idx)) {
      seen.add(idx);
      out.push(idx);
    }
  }
  return out;
}

export function loadConfig(projectRoot = "") {
  const defaults = {
    interval: "10m",
    minFreeMiB: 0,
    minIdleCards: 1,
    allowShared: false,
    timeoutSec: DEFAULT_TIMEOUT_SEC,
    defaultProfile: "",
    profiles: {},
  };
  const file = process.env.GPU_WATCH_CONFIG || projectConfigPath(projectRoot);
  if (!file || !existsSync(file)) return defaults;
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

export function findDefaultProjectProbe(projectRoot) {
  if (!projectRoot) return undefined;
  const base = join(projectRoot, PROJECT_WATCH_DIR_REL);
  for (const candidate of ["probe.py", "probe.sh", "probe.mjs", "probe.js", "probe"]) {
    const full = join(base, candidate);
    if (isRegularFile(full)) return full;
  }
  return undefined;
}

function findNamedProbe(name, projectRoot) {
  if (!projectRoot || !name || /[\\/]/.test(name) || name.includes("..")) return undefined;
  const dir = projectProbesDir(projectRoot);
  for (const candidate of [name, `${name}.py`, `${name}.sh`, `${name}.mjs`, `${name}.js`]) {
    const full = join(dir, candidate);
    if (isRegularFile(full)) return full;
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

function hasHostsConfig(raw) {
  return Array.isArray(raw) ? raw.length > 0 : Boolean(typeof raw === "string" && raw.trim());
}

export function resolveSpec(opts = {}, config) {
  const projectRoot = findProjectRoot(opts.cwd);
  const cfg = config ?? loadConfig(projectRoot);
  const target = typeof opts.target === "string" ? opts.target.trim() : "";
  const explicitProbe = typeof opts.probe === "string" ? opts.probe.trim() : "";
  const profileKey = target || (!explicitProbe ? (cfg.defaultProfile || "") : "");
  const profile = !explicitProbe && profileKey && cfg.profiles?.[profileKey] && typeof cfg.profiles[profileKey] === "object"
    ? cfg.profiles[profileKey]
    : null;

  const rawInterval = opts.interval ?? profile?.interval ?? cfg.interval ?? "10m";
  const intervalMs = parseInterval(rawInterval);
  if (!intervalMs) {
    throw new Error(`非法轮询间隔 "${rawInterval}"（支持 10s–24h，例如 5m、10m、1h）`);
  }

  const allowShared = parseAllowShared(opts.allowShared ?? profile?.allowShared ?? cfg.allowShared);
  const rawMaxUsed = parseOptionalThreshold(firstDefined(opts.maxUsedMiB, profile?.maxUsedMiB, cfg.maxUsedMiB), "maxUsedMiB");
  const rawMaxUtil = parseOptionalThreshold(firstDefined(opts.maxUtilPct, profile?.maxUtilPct, cfg.maxUtilPct), "maxUtilPct", 100);
  const maxUsedMiB = rawMaxUsed ?? (allowShared ? null : DEFAULT_MAX_USED_MIB);
  const maxUtilPct = rawMaxUtil ?? (allowShared ? null : DEFAULT_MAX_UTIL_PCT);
  const minFreeMiB = parseMinFreeMiB(opts.minFreeMiB ?? profile?.minFreeMiB ?? cfg.minFreeMiB);
  const minIdleCards = parseMinIdleCards(opts.minIdleCards ?? profile?.minIdleCards ?? cfg.minIdleCards);
  const gpuIndices = parseGpuIndices(
    opts.gpuIndices !== undefined
      ? opts.gpuIndices
      : (profile?.gpuIndices !== undefined ? profile.gpuIndices : cfg.gpuIndices),
  );
  const timeoutSec = Number(opts.timeoutSec ?? profile?.timeoutSec ?? cfg.timeoutSec ?? DEFAULT_TIMEOUT_SEC);

  let probe = "";
  let probeSource = "";
  if (explicitProbe) {
    probe = normalizeProbePath(explicitProbe, projectRoot);
    probeSource = "explicit";
  } else if (typeof profile?.probe === "string" && profile.probe.trim()) {
    probe = normalizeProbePath(profile.probe, projectRoot);
    probeSource = "project-config";
  } else if (!target && !profile && typeof cfg.probe === "string" && cfg.probe.trim()) {
    probe = normalizeProbePath(cfg.probe, projectRoot);
    probeSource = "project-config";
  } else if (target && !profile) {
    const named = findNamedProbe(target, projectRoot);
    if (named) {
      probe = named;
      probeSource = "project-probe";
    }
  } else if (!target && !profile && !hasHostsConfig(cfg.hosts)) {
    const defProbe = findDefaultProjectProbe(projectRoot);
    if (defProbe) {
      probe = defProbe;
      probeSource = "project-default";
    }
  }

  if (probe) {
    const firstToken = isRegularFile(probe) ? probe : (probe.split(/\s+/)[0] || "custom");
    const label = target || (profile ? profileKey : basename(firstToken));
    return {
      label,
      probe,
      probeSource,
      projectRoot,
      hosts: [],
      intervalMs,
      maxUsedMiB,
      maxUtilPct,
      minFreeMiB,
      gpuIndices,
      minIdleCards,
      allowShared,
      timeoutSec,
    };
  }

  if (allowShared && minFreeMiB === 0 && maxUsedMiB === null && maxUtilPct === null) {
    throw new Error("allowShared=true 时请至少指定 minFreeMiB、maxUsedMiB 或 maxUtilPct 之一");
  }
  const hostsRaw = profile?.hosts ?? (profile ? (hasHostsConfig(cfg.hosts) ? cfg.hosts : "local") : (target || (hasHostsConfig(cfg.hosts) ? cfg.hosts : "local")));
  const hosts = parseHosts(hostsRaw);
  if (!hosts.length) throw new Error("请指定至少一台主机（如 local）或自定义探针");
  return {
    label: profile ? profileKey : hosts.join(","),
    probe: "",
    probeSource: "",
    projectRoot,
    hosts,
    intervalMs,
    maxUsedMiB,
    maxUtilPct,
    minFreeMiB,
    gpuIndices,
    minIdleCards,
    allowShared,
    timeoutSec,
  };
}

export function resolveTrustSpec({ cwd, target, probe } = {}) {
  const cleanProbe = typeof probe === "string" ? probe.trim() : "";
  const cleanTarget = typeof target === "string" ? target.trim() : "";
  if (cleanProbe) return resolveSpec({ cwd, probe: cleanProbe });
  if (cleanTarget) {
    const projectRoot = findProjectRoot(cwd);
    const expanded = expandHome(cleanTarget);
    const looksLikePath = /^(?:\.\.?[\\/]|[\\/~])/.test(cleanTarget)
      || cleanTarget.includes("/")
      || cleanTarget.includes("\\")
      || PROBE_SCRIPT_EXT_RE.test(cleanTarget)
      || isRegularFile(resolve(projectRoot || ".", expanded));
    if (looksLikePath) return resolveSpec({ cwd, probe: cleanTarget });
    return resolveSpec({ cwd, target: cleanTarget });
  }
  return resolveSpec({ cwd });
}

export function parseNvidiaOutput(
  stdout,
  host,
  {
    maxUsedMiB,
    maxUtilPct,
    minFreeMiB = 0,
    gpuIndices,
    minIdleCards = 1,
    allowShared = false,
  } = {},
) {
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

  const wantedIndices = parseGpuIndices(gpuIndices);
  const monitoredGpus = wantedIndices
    ? gpus.filter((g) => wantedIndices.includes(g.index))
    : gpus;
  if (wantedIndices && monitoredGpus.length === 0) {
    throw new Error(`指定卡号 [${wantedIndices.join(",")}] 在 ${host} 上不存在`);
  }

  const safeAllowShared = parseAllowShared(allowShared);
  const safeMinFree = parseMinFreeMiB(minFreeMiB);
  const safeMinCards = parseMinIdleCards(minIdleCards);
  const effMaxUsed = parseOptionalThreshold(maxUsedMiB, "maxUsedMiB") ?? (safeAllowShared ? null : DEFAULT_MAX_USED_MIB);
  const effMaxUtil = parseOptionalThreshold(maxUtilPct, "maxUtilPct", 100) ?? (safeAllowShared ? null : DEFAULT_MAX_UTIL_PCT);
  if (safeAllowShared && safeMinFree === 0 && effMaxUsed === null && effMaxUtil === null) {
    throw new Error("allowShared=true 时请至少指定 minFreeMiB、maxUsedMiB 或 maxUtilPct 之一");
  }
  const freeCards = monitoredGpus
    .filter((g) =>
      (effMaxUsed === null || g.usedMiB < effMaxUsed)
      && (effMaxUtil === null || g.utilPct <= effMaxUtil)
      && g.freeMiB >= safeMinFree
      && (safeAllowShared || !busy.has(g.uuid)),
    )
    .map((g) => ({
      id: `${host}:${g.uuid}`,
      label: safeAllowShared && busy.has(g.uuid)
        ? `${host} GPU ${g.index}（空闲 ${(g.freeMiB / 1024).toFixed(1)} GiB，已用 ${(g.usedMiB / 1024).toFixed(1)} GiB，利用率 ${g.utilPct}%）`
        : `${host} GPU ${g.index}（空闲 ${(g.freeMiB / 1024).toFixed(1)} GiB）`,
    }));

  if (safeMinCards > 1 && freeCards.length < safeMinCards) {
    return {
      scope: host,
      ok: true,
      total: monitoredGpus.length,
      idle: [],
      summary: `${host} ${freeCards.length}/${monitoredGpus.length}空（需≥${safeMinCards}）`,
    };
  }

  return {
    scope: host,
    ok: true,
    total: monitoredGpus.length,
    idle: freeCards,
    summary: `${host} ${freeCards.length}/${monitoredGpus.length}空`,
  };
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

const sha256 = (data) => createHash("sha256").update(data).digest("hex");

export function probeTrustFingerprint(spec) {
  const raw = typeof spec?.probe === "string" ? spec.probe.trim() : "";
  if (!raw) return null;
  const projectRoot = spec?.projectRoot || spec?.cwd || "";
  const resolved = normalizeProbePath(raw, projectRoot);
  if (existsSync(resolved)) {
    if (!statSync(resolved).isFile()) {
      throw new Error(`探针路径不是文件：${resolved}`);
    }
    const real = realpathSync(resolved);
    const display = real !== resolved ? `${resolved} -> ${real}` : resolved;
    return { kind: "file", key: `file:${real}`, digest: sha256(readFileSync(real)), display };
  }
  const looksLikeFilePath = /^(?:\.\.?[\\/]|[\\/~])/.test(raw)
    || raw.includes("/")
    || raw.includes("\\")
    || PROBE_SCRIPT_EXT_RE.test(raw);
  const resolvedBase = projectRoot ? resolve(projectRoot) : "";
  const underProjectScript = Boolean(
    resolvedBase
    && isAbsolute(resolved)
    && (resolved.startsWith(`${resolvedBase}/`) || resolved.startsWith(`${resolvedBase}\\`))
    && PROBE_SCRIPT_EXT_RE.test(resolved),
  );
  if ((!/\s/.test(raw) && looksLikeFilePath) || underProjectScript) {
    throw new Error(`探针文件不存在：${resolved}`);
  }
  const base = projectRoot || ".";
  const scope = existsSync(base) ? realpathSync(base) : resolve(base);
  return { kind: "cmd", key: `cmd:${scope}:${raw}`, digest: sha256(raw), display: raw };
}

function matchTrustedProbe(spec, file = statePath()) {
  if (!spec?.probe || spec.probeSource === "explicit") return { trusted: true, fp: null };
  const fp = probeTrustFingerprint(spec);
  if (!fp) return { trusted: true, fp: null };
  const state = readStateRaw(file);
  return { trusted: state.trustedProbes?.[fp.key] === fp.digest, fp };
}

export function isProbeTrusted(spec, file = statePath()) {
  return matchTrustedProbe(spec, file).trusted;
}

export function assertProbeTrusted(spec, file = statePath()) {
  const { trusted, fp } = matchTrustedProbe(spec, file);
  if (trusted) return fp;
  throw new Error(
    `检测到未信任的项目探针：${fp.display}（首次使用或文件内容已变更）。请先检查脚本内容，确认安全后运行 /gpu-watch trust 再开启监测。`,
  );
}

export function trustProbe(spec, file = statePath()) {
  if (!spec?.probe) return null;
  const fp = probeTrustFingerprint(spec);
  if (!fp) return null;
  withStateLock((state, save) => {
    if (!state.trustedProbes || typeof state.trustedProbes !== "object") state.trustedProbes = {};
    state.trustedProbes[fp.key] = fp.digest;
    save();
  }, file);
  return { display: fp.display, digest: fp.digest };
}

export function trustTarget(opts = {}, file = statePath()) {
  const spec = resolveTrustSpec(opts);
  if (!spec.probe) {
    return { ok: false, text: "当前目标未使用自定义探针脚本，无需信任授权。" };
  }
  const res = trustProbe(spec, file);
  return {
    ok: true,
    text: `已信任项目探针：${res.display}（sha256: ${res.digest.slice(0, 12)}）`,
    display: res.display,
    digest: res.digest,
  };
}

function pythonCommand() {
  if (process.platform !== "win32") return ["python3"];
  for (const args of [["python"], ["python3"], ["py", "-3"]]) {
    const [bin, ...flags] = args;
    if (spawnSync(bin, [...flags, "-c", "import sys; sys.exit(sys.version_info.major != 3)"],
      { windowsHide: true, stdio: "ignore", timeout: 3000 }).status === 0) return args;
  }
  throw new Error("GPU Watch 需要 Python 3（python、python3 或 py -3）");
}

let python;
async function execCustomProbe(probe, timeoutMs, opts = {}) {
  const cwd = opts.cwd && existsSync(opts.cwd) ? opts.cwd : undefined;
  const trimmed = normalizeProbePath(probe, opts.cwd || "");
  const env = { ...process.env };
  if (opts.cwd) env.GPU_WATCH_PROJECT_DIR = opts.cwd;
  if (opts.maxUsedMiB !== undefined && opts.maxUsedMiB !== null) env.GPU_WATCH_MAX_USED_MIB = String(opts.maxUsedMiB);
  else delete env.GPU_WATCH_MAX_USED_MIB;
  if (opts.maxUtilPct !== undefined && opts.maxUtilPct !== null) env.GPU_WATCH_MAX_UTIL_PCT = String(opts.maxUtilPct);
  else delete env.GPU_WATCH_MAX_UTIL_PCT;
  if (opts.minFreeMiB && opts.minFreeMiB > 0) env.GPU_WATCH_MIN_FREE_MIB = String(opts.minFreeMiB);
  else delete env.GPU_WATCH_MIN_FREE_MIB;
  if (opts.minIdleCards && opts.minIdleCards > 1) env.GPU_WATCH_MIN_IDLE_CARDS = String(opts.minIdleCards);
  else delete env.GPU_WATCH_MIN_IDLE_CARDS;
  if (opts.allowShared) env.GPU_WATCH_ALLOW_SHARED = "1";
  else delete env.GPU_WATCH_ALLOW_SHARED;
  if (Array.isArray(opts.gpuIndices) && opts.gpuIndices.length) env.GPU_WATCH_GPU_INDICES = opts.gpuIndices.join(",");
  else delete env.GPU_WATCH_GPU_INDICES;

  const execOpts = { windowsHide: true, timeout: timeoutMs, maxBuffer: 4 * 1024 * 1024, env, ...(cwd ? { cwd } : {}) };
  if (isRegularFile(trimmed)) {
    const ext = extname(trimmed).toLowerCase();
    if (ext === ".py") {
      const [bin, ...flags] = python ??= pythonCommand();
      if (process.platform === "win32") env.PYTHONIOENCODING = "utf-8";
      const { stdout } = await execFileAsync(bin, [...flags, trimmed], execOpts);
      return stdout;
    }
    if (ext === ".mjs" || ext === ".js") {
      if (isCompiledBunBinary()) execOpts.env = { ...env, BUN_BE_BUN: "1" };
      const { stdout } = await execFileAsync(process.execPath, [trimmed], execOpts);
      return stdout;
    }
    if (ext === ".sh") {
      const { stdout } = await execFileAsync("bash", [trimmed], execOpts);
      return stdout;
    }
    const { stdout } = await execFileAsync(trimmed, [], execOpts);
    return stdout;
  }
  const { stdout } = await execFileAsync("bash", ["-c", trimmed], execOpts);
  return stdout;
}

export async function runProbe(spec, runners = {}) {
  const timeoutMs = Math.max(3000, Number(spec.timeoutSec ?? DEFAULT_TIMEOUT_SEC) * 1000);
  if (spec.probe) {
    const run = runners.custom ?? execCustomProbe;
    const probeOpts = {
      cwd: spec.projectRoot || spec.cwd || "",
      maxUsedMiB: spec.maxUsedMiB,
      maxUtilPct: spec.maxUtilPct,
      minFreeMiB: spec.minFreeMiB,
      gpuIndices: spec.gpuIndices,
      minIdleCards: spec.minIdleCards,
      allowShared: spec.allowShared,
    };
    try {
      const stdout = await run(spec.probe, timeoutMs, probeOpts);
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

export async function runWatchSample(record, { fallbackDir = "", runners = {}, stateFile = statePath() } = {}) {
  const spec = {
    probe: record.probe,
    probeSource: record.probeSource ?? (record.probe ? "project-default" : ""),
    projectRoot: record.directory || fallbackDir || "",
    hosts: record.hosts,
    maxUsedMiB: record.maxUsedMiB,
    maxUtilPct: record.maxUtilPct,
    minFreeMiB: record.minFreeMiB,
    gpuIndices: record.gpuIndices,
    minIdleCards: record.minIdleCards,
    allowShared: record.allowShared,
    timeoutSec: record.timeoutSec,
  };
  try {
    assertProbeTrusted(spec, stateFile);
  } catch (err) {
    const msg = (err?.message || String(err)).trim().split(/\r?\n/)[0];
    return { ok: false, scopes: {}, failedScopes: ["probe"], idle: [], summary: "", errors: [msg] };
  }
  return runProbe(spec, runners);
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
  if (sub === "trust") {
    if (!rest) return { sub: "trust" };
    if (/^probe\s+/i.test(rest)) return { sub: "trust", probe: rest.replace(/^probe\s+/i, "").trim() };
    return { sub: "trust", target: rest };
  }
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
    ? `，${record.backend === "runtime" ? "共享 runtime" : record.backend === "memory" ? "内存态·重启不保留" : "持久化 automation"}`
    : "";
  const lines = [
    `状态：运行中（${record.label}，每 ${formatInterval(record.intervalMs)}${backendNote}）`,
    record.probe ? `探针：${record.probe}` : `主机：${(record.hosts || []).join(", ")}`,
  ];
  if (record.directory) lines.push(`项目：${record.directory}`);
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
    "Note: 此条消息由 gpu-watch 插件自动注入。",
    "",
    `检测到新空卡：${labels}。`,
    '请复查实时卡况后结合当前会话状态决定是否使用；若不再需要等卡，可调用 gpu_watch(action="stop") 关闭监测。',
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
      const trustedProbes = parsed.trustedProbes && typeof parsed.trustedProbes === "object" && !Array.isArray(parsed.trustedProbes)
        ? parsed.trustedProbes
        : {};
      return { version: 1, watches: parsed.watches, trustedProbes };
    }
  } catch {
    // 首次创建或状态损坏时重置为空
  }
  return { version: 1, watches: {}, trustedProbes: {} };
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
