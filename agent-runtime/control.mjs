import { existsSync, readFileSync } from "node:fs";
import { execFile, spawn } from "node:child_process";
import { promisify } from "node:util";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { runtimeHome } from "./paths.mjs";
import { readToken, runtimePort, tokenFile } from "./security.mjs";

function runtimeInstallDir() {
  return resolve(process.env.XDG_DATA_HOME || join(homedir(), ".local", "share"), "agent-skills", "agent-runtime", "lib");
}

export function isRuntimeInstalled() {
  return existsSync(dirname(runtimeInstallDir()));
}

async function healthRequest(timeoutMs = 500) {
  const port = runtimePort();
  const token = readToken();
  const response = await fetch(`http://127.0.0.1:${port}/api/v1/health`, {
    headers: { authorization: `Bearer ${token}` },
    signal: AbortSignal.timeout(timeoutMs), redirect: "error",
  });
  if (!response.ok) throw new Error(`health returned HTTP ${response.status}`);
  return response.json();
}

export async function runtimeStatus() {
  if (!isRuntimeInstalled()) return { installed: false, running: false, port: runtimePort() };
  try {
    const health = await healthRequest();
    return { installed: true, running: true, port: health.port, pid: health.pid, instanceID: health.instanceID };
  } catch {
    return { installed: true, running: false, port: runtimePort() };
  }
}

export async function startRuntime() {
  if (!isRuntimeInstalled()) return { installed: false, running: false, port: runtimePort() };
  const status = await runtimeStatus();
  if (status.running) return status;
  const env = {
    ...process.env,
    AGENT_RUNTIME_DB: resolve(process.env.AGENT_RUNTIME_DB || join(runtimeHome(), "runtime.sqlite3")),
    AGENT_RUNTIME_HOME: runtimeHome(),
    AGENT_RUNTIME_TOKEN_FILE: tokenFile(),
    AGENT_RUNTIME_PORT: String(runtimePort()),
  };
  // 当前会话的收件凭据不能传给常驻服务或项目探针。
  delete env.CLAUDE_CODE_MESSAGING_TOKEN;
  delete env.CLAUDE_CODE_MESSAGING_SOCKET;
  const node = process.env.AGENT_RUNTIME_NODE || (process.versions.bun ? "node" : process.execPath);
  const cli = join(runtimeInstallDir(), "cli.mjs");
  const windows = process.platform === "win32";
  // Windows 下由 Node 脱离父进程，不依赖宿主内嵌 Bun 的 detached 实现。
  if (windows && process.versions.bun) {
    await promisify(execFile)(node, [cli, "start"], { env, windowsHide: true, timeout: 15_000 });
    return runtimeStatus();
  }
  const child = spawn(node, [cli, "serve"], {
    cwd: windows ? homedir() : runtimeInstallDir(),
    windowsHide: true,
    detached: true,
    stdio: "ignore",
    env,
  });
  let failed;
  child.once("error", error => { failed = error; });
  child.unref();
  const deadline = Date.now() + 10_000;
  while (Date.now() < deadline) {
    await new Promise((resolveDelay) => setTimeout(resolveDelay, 100));
    const ready = await runtimeStatus();
    if (ready.running) return ready;
    if (failed) throw failed;
    if (child.exitCode !== null) throw new Error(`agent-runtime 启动失败（exit ${child.exitCode}），用 cli.mjs serve 查看原因`);
  }
  throw Object.assign(new Error("agent-runtime did not become ready within 10 seconds"), { code: "RUNTIME_UNAVAILABLE" });
}

export async function stopRuntime() {
  const status = await runtimeStatus();
  if (!status.installed || !status.running) return { installed: status.installed, stopped: false };
  const pidFile = join(runtimeHome(), "runtime.pid");
  let record;
  try { record = JSON.parse(readFileSync(pidFile, "utf8")); } catch {
    throw Object.assign(new Error("agent-runtime is healthy but its PID record is missing"), { code: "RUNTIME_UNAVAILABLE" });
  }
  if (record.pid !== status.pid || record.instanceID !== status.instanceID) {
    throw Object.assign(new Error("agent-runtime PID record does not match the healthy service"), { code: "RUNTIME_UNAVAILABLE" });
  }
  if (process.platform === "win32") {
    // Windows 的 SIGTERM 会强杀进程，不会运行 SQLite 和 PID 清理逻辑。
    const response = await fetch(`http://127.0.0.1:${status.port}/api/v1/stop`, {
      method: "POST", redirect: "error", signal: AbortSignal.timeout(5000),
      headers: { authorization: `Bearer ${readToken()}`, "content-type": "application/json" },
      body: JSON.stringify(record),
    });
    if (!response.ok) throw new Error(`agent-runtime stop returned HTTP ${response.status}`);
  } else process.kill(record.pid, "SIGTERM");
  const deadline = Date.now() + 5_000;
  while (Date.now() < deadline) {
    await new Promise((resolveDelay) => setTimeout(resolveDelay, 100));
    if (!existsSync(pidFile) && !(await runtimeStatus()).running) return { installed: true, stopped: true };
  }
  throw Object.assign(new Error("agent-runtime did not stop within 5 seconds"), { code: "RUNTIME_UNAVAILABLE" });
}
