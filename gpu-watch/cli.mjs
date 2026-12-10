#!/usr/bin/env node
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import {
  applySample,
  assertProbeTrusted,
  formatIsoMinute,
  formatWakeupMessage,
  readWatch,
  resolveSpec,
  runProbe,
  runWatchSample,
  trustTarget,
  upsertWatch,
  watchKey,
} from "./core.mjs";

const execFileAsync = promisify(execFile);

function parseArgs(argv) {
  const out = { _: [] };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg.startsWith("--")) {
      const key = arg.slice(2);
      const next = argv[i + 1];
      if (!next || next.startsWith("--")) out[key] = true;
      else {
        out[key] = next;
        i++;
      }
    } else {
      out._.push(arg);
    }
  }
  return out;
}

async function opencodeApi(operation, { params = [], body, server } = {}) {
  const bin = process.env.OPENCODE_BIN || "opencode";
  const args = ["api"];
  const targetServer = server || process.env.OPENCODE_SERVER;
  if (targetServer) args.push("--server", targetServer);
  args.push(operation);
  for (const param of params) args.push("--param", param);
  if (body !== undefined) args.push("--data", JSON.stringify(body));
  // Runner 在编译版 OpenCode 二进制下带 BUN_BE_BUN=1 启动，调用 opencode CLI 前必须剥离。
  const env = { ...process.env };
  delete env.BUN_BE_BUN;
  const { stdout } = await execFileAsync(bin, args, { timeout: 15_000, maxBuffer: 4 * 1024 * 1024, env });
  const text = stdout.trim();
  if (!text) return null;
  const payload = JSON.parse(text);
  return payload && typeof payload === "object" && "data" in payload ? payload.data : payload;
}

async function isOpenCodeSessionActive(sessionID, server) {
  try {
    const info = await opencodeApi("session.get", { params: [`sessionID=${sessionID}`], server });
    return Boolean(info && !info.time?.archived);
  } catch (err) {
    const text = `${err?.stdout || ""}\n${err?.stderr || ""}\n${err?.message || ""}`;
    if (text.includes("SessionNotFoundError") || text.includes("404")) return false;
    throw err;
  }
}

export async function runOpenCodeTick({ sessionID, server, runners } = {}) {
  const key = watchKey("opencode", sessionID);
  const record = readWatch(key);
  if (!record || !record.active) return { skipped: true, reason: "inactive" };

  const active = await isOpenCodeSessionActive(sessionID, server);
  if (!active) {
    if (record.automationID) {
      await opencodeApi("experimental.automation.delete", {
        params: [`automationID=${record.automationID}`],
        server,
      }).catch(() => {});
    }
    upsertWatch(key, () => null);
    return { skipped: true, reason: "archived_or_missing" };
  }

  const sample = await runWatchSample(record, { runners });

  const now = Date.now();
  const { retained, added, nextSeen } = applySample(record.seen || {}, sample);

  // 先持久化采样状态与已清除的忙卡记录（投递失败时不提前标已提醒）。
  upsertWatch(key, (cur) => {
    if (!cur || !cur.active) return cur;
    return {
      ...cur,
      seen: retained,
      lastRunAt: now,
      lastOk: sample.ok,
      lastSummary: sample.summary,
      lastError: sample.errors.length ? sample.errors.join("；") : null,
      lastIdleCount: sample.idle.length,
      updatedAt: now,
    };
  });

  if (!sample.ok) {
    return { ok: false, notified: 0, error: sample.errors.join("；") };
  }

  if (!added.length) {
    return { ok: true, notified: 0, summary: sample.summary };
  }

  const text = formatWakeupMessage(added, { sampledAt: formatIsoMinute(now), target: record.label || "local" });
  await opencodeApi("session.prompt", {
    params: [`sessionID=${sessionID}`],
    body: { text, delivery: "queue", resume: true },
    server,
  });

  const notifiedSummary = added.length === 1 ? added[0].label : `${added.length} 张空卡`;
  upsertWatch(key, (cur) => {
    if (!cur || !cur.active) return cur;
    return {
      ...cur,
      seen: nextSeen,
      lastNotifiedAt: now,
      lastNotifiedSummary: notifiedSummary,
      updatedAt: now,
    };
  });

  return { ok: true, notified: added.length, summary: sample.summary };
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const action = args._[0];

  if (action === "probe") {
    const cwd = typeof args.cwd === "string" ? args.cwd : process.cwd();
    const spec = resolveSpec({
      cwd,
      target: typeof args.target === "string" ? args.target : (typeof args.hosts === "string" ? args.hosts : undefined),
      probe: typeof args.probe === "string" ? args.probe : undefined,
    });
    assertProbeTrusted(spec);
    const sample = await runProbe(spec);
    process.stdout.write(JSON.stringify(sample, null, 2) + "\n");
    if (!sample.ok) process.exitCode = 1;
    return;
  }

  if (action === "trust") {
    const cwd = typeof args.cwd === "string" ? args.cwd : process.cwd();
    const res = trustTarget({
      cwd,
      target: typeof args.target === "string" ? args.target : args._[1],
      probe: typeof args.probe === "string" ? args.probe : undefined,
    });
    console.log(res.text);
    return;
  }

  if (action === "tick") {
    const host = typeof args.host === "string" ? args.host : "opencode";
    const sessionID = typeof args.session === "string" ? args.session : "";
    if (host !== "opencode" || !sessionID) {
      throw new Error("用法：gpu-watch-runner tick --host opencode --session <sessionID>");
    }
    const res = await runOpenCodeTick({
      sessionID,
      server: typeof args.server === "string" ? args.server : undefined,
    });
    if (res.notified) console.log(`已提醒 ${sessionID}：${res.notified} 张新空卡`);
    else if (res.ok === false) {
      console.error(`GPU 监测失败：${res.error}`);
      process.exitCode = 1;
    }
    return;
  }

  if (action === "status") {
    const host = typeof args.host === "string" ? args.host : "opencode";
    const sessionID = typeof args.session === "string" ? args.session : "";
    if (!sessionID) throw new Error("请提供 --session <sessionID>");
    const rec = readWatch(watchKey(host, sessionID));
    process.stdout.write(JSON.stringify(rec, null, 2) + "\n");
    return;
  }

  throw new Error("用法：gpu-watch-runner <probe|trust|tick|status> [参数]");
}

const invoked = process.argv[1] && (process.argv[1].endsWith("cli.mjs") || process.argv[1].endsWith("gpu-watch-runner.mjs"));
if (invoked) {
  main().catch((err) => {
    console.error(err?.message ?? String(err));
    process.exitCode = 1;
  });
}
