import { execFile } from "node:child_process";
import { randomUUID, timingSafeEqual } from "node:crypto";
import { createServer } from "node:http";
import { readFileSync, renameSync, unlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { McpServer, createMcpHandler } from "@modelcontextprotocol/server";
import { localhostHostValidation, localhostOriginValidation, toNodeHandler } from "@modelcontextprotocol/node";
import { z } from "zod";
import { createRuntimeApi, gpuSchema, laterSchema } from "./runtime.mjs";
import { deliveryText } from "./client.mjs";
import { hostCommand, runtimeHome } from "./paths.mjs";
import { ensureToken, runtimePort } from "./security.mjs";
import { RuntimeStore } from "./store.mjs";

const MAX_BODY = 1_048_576;
const PID_FILE = "runtime.pid";

function json(res, status, body, headers = {}) {
  res.writeHead(status, { "content-type": "application/json; charset=utf-8", ...headers });
  res.end(JSON.stringify(body));
}

function authorized(req, token) {
  const header = req.headers.authorization;
  if (typeof header !== "string" || !header.startsWith("Bearer ")) return false;
  const supplied = Buffer.from(header.slice(7));
  const expected = Buffer.from(token);
  return supplied.length === expected.length && timingSafeEqual(supplied, expected);
}

async function readJson(req) {
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > MAX_BODY) throw Object.assign(new Error("request body too large"), { status: 413 });
    chunks.push(chunk);
  }
  try { return JSON.parse(Buffer.concat(chunks).toString("utf8")); }
  catch { throw Object.assign(new Error("request body must be valid JSON"), { status: 400 }); }
}

export function runtimeTools(call, hint = "") {
  const mcp = new McpServer({ name: "agent-runtime", version: "1.0.0" });
  function register(tool, description, inputSchema) {
    mcp.registerTool(tool, { description: description + hint, inputSchema }, async (input, ctx) => {
      const result = await call(tool, input, ctx);
      return { content: [{ type: "text", text: result.content }], structuredContent: result.details };
    });
  }
  register("later", "为当前会话排程（delay 如 1h30m、prompt）、列出或取消提醒。", laterSchema);
  register("gpu_watch", "按当前项目规则开始、查询、停止空卡监测，或单次检查。自定义探针须先由用户信任。", gpuSchema);
  return mcp;
}

function mcpHandler(api) {
  const handler = createMcpHandler(() => runtimeTools((tool, input, ctx) => {
    const headers = ctx.http.req.headers;
    return api.tool(tool, input, {
      host: headers.get("x-agent-runtime-host"), sessionID: headers.get("x-agent-runtime-session-id"),
      projectRoot: decodeURIComponent(headers.get("x-agent-runtime-project-root") ?? ""),
    });
  }));
  return { handle: toNodeHandler(handler, { maxRequestBodySize: MAX_BODY }), close: () => handler.close() };
}

export async function serve() {
  process.umask(0o077);
  // 常驻进程不能继承启动它的单个项目的配置覆盖。
  delete process.env.GPU_WATCH_CONFIG;
  const port = runtimePort();
  const token = ensureToken();
  const home = runtimeHome();
  const dbFile = process.env.AGENT_RUNTIME_DB || join(home, "runtime.sqlite3");
  const store = new RuntimeStore(dbFile);
  const api = createRuntimeApi(store);
  const instanceID = randomUUID();
  const pidFile = join(home, PID_FILE);
  const validateHost = localhostHostValidation();
  const validateOrigin = localhostOriginValidation();
  let closing = false;
  const claims = new Set();
  const mcp = mcpHandler(api);
  let scheduler, queueing = false;
  function pumpDue() {
    try {
      api.tick();
      // Codex 的 stdio 可以由多线程共享，也会在 exec 退出时关闭。由服务写入持久队列，不主动恢复会话。
      if (queueing) return;
      const ctx = store.nextCodexRecipient();
      if (!ctx) return;
      const event = store.claim(ctx);
      if (!event) return;
      const [bin, args] = hostCommand("codex", ["queue", "--thread", ctx.sessionID, "--message", deliveryText(event, ctx)]);
      execFile(bin, args, { timeout: 20_000, windowsHide: true }, (error, stdout) => {
        queueing = false;
        if (closing) return;
        if (!error && stdout.includes(`for thread ${ctx.sessionID}`)) {
          store.settle({ ...ctx, eventID: event.id }, "ack");
        } else console.error("[agent-runtime] Codex 未确认入队，租约到期后重试");
      });
      queueing = true;
    }
    catch (error) { console.error("[agent-runtime]", error.message); }
  }

  const httpServer = createServer(async (req, res) => {
    if (!validateHost(req, res) || !validateOrigin(req, res)) return;
    if (!authorized(req, token)) {
      json(res, 401, { error: "unauthorized" }, { "www-authenticate": "Bearer" });
      return;
    }
    const pathname = req.url?.split("?")[0];
    if (closing) return json(res, 503, { error: "runtime is stopping" });
    if (pathname === "/mcp") return mcp.handle(req, res);
    if (pathname === "/api/v1/health" && req.method === "GET") {
      json(res, 200, { ok: true, pid: process.pid, instanceID, port });
      return;
    }
    if (req.method !== "POST") {
      json(res, 405, { error: "method not allowed" }, { allow: "GET, POST" });
      return;
    }
    try {
      const body = await readJson(req);
      if (pathname === "/api/v1/stop") {
        if (body?.pid !== process.pid || body?.instanceID !== instanceID) return json(res, 409, { error: "runtime instance changed" });
        json(res, 200, { ok: true });
        close();
      } else if (pathname === "/api/v1/tool") {
        if (typeof body?.tool !== "string") throw new Error("tool is required");
        const result = await api.tool(body.tool, body.input, body.context);
        json(res, 200, result);
      } else if (pathname === "/api/v1/inbox/claim") {
        const controller = new AbortController();
        req.once("aborted", () => controller.abort());
        res.once("close", () => { if (!res.writableEnded) controller.abort(); });
        claims.add(controller);
        try { json(res, 200, await api.claim(body, { signal: controller.signal })); }
        finally { claims.delete(controller); }
      } else if (/^\/api\/v1\/inbox\/(ack|release|renew)$/.test(pathname)) {
        json(res, 200, api.settle(body, pathname.split("/").at(-1)));
      } else {
        json(res, 404, { error: "not found" });
      }
    } catch (err) {
      json(res, err.status ?? (err instanceof z.ZodError || err instanceof TypeError || !err.code ? 400 : 500), { error: err?.message || "request failed" });
    }
  });

  const close = () => {
    if (closing) return;
    closing = true;
    clearInterval(scheduler);
    for (const controller of claims) controller.abort();
    httpServer.close(() => {
      void mcp.close();
      api.close();
      try {
        const current = JSON.parse(readFileSync(pidFile, "utf8"));
        if (current.pid === process.pid && current.instanceID === instanceID) unlinkSync(pidFile);
      } catch {}
    });
  };
  process.once("SIGINT", close);
  process.once("SIGTERM", close);
  try {
    await new Promise((resolveListen, reject) => {
      httpServer.once("error", reject);
      httpServer.listen(port, "127.0.0.1", () => {
        httpServer.removeListener("error", reject);
        resolveListen();
      });
    });
  } catch (err) {
    clearInterval(scheduler);
    api.close();
    throw err;
  }
  const pidTmp = `${pidFile}.${process.pid}.tmp`;
  writeFileSync(pidTmp, `${JSON.stringify({ pid: process.pid, instanceID })}\n`, { mode: 0o600 });
  renameSync(pidTmp, pidFile);
  pumpDue();
  scheduler = setInterval(pumpDue, 1000);
  console.log(`agent-runtime listening on 127.0.0.1:${port}`);
  return { httpServer, close, port, instanceID };
}
