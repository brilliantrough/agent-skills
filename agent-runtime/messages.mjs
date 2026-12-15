import { formatIsoMinute } from "../gpu-watch/core.mjs";

export const MAX_DELAY_MS = 2_147_483_647;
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
