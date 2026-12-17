import assert from "node:assert/strict";
import { existsSync, mkdtempSync, mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { createInterface } from "node:readline";
import { createServer, request as httpRequest } from "node:http";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");

const temp = mkdtempSync(join(tmpdir(), "agent-runtime-test-"));
const originalEnv = Object.fromEntries(["IMAGE_GEN_CONFIG", "GPU_WATCH_CONFIG", "GPU_WATCH_STATE", "AGENT_RUNTIME_NODE", "XDG_DATA_HOME", "XDG_STATE_HOME", "AGENT_RUNTIME_HOME", "AGENT_RUNTIME_DB", "AGENT_RUNTIME_TOKEN_FILE", "AGENT_RUNTIME_PORT"].map((key) => [key, process.env[key]]));
const dataHome = join(temp, "data");
const stateHome = join(temp, "state");
const runtimeHome = join(stateHome, "agent-skills", "agent-runtime");
const installDir = join(dataHome, "agent-skills", "agent-runtime");
const projectRoot = join(temp, "项目 A");
mkdirSync(installDir, { recursive: true });
mkdirSync(projectRoot, { recursive: true });
symlinkSync(join(root, "agent-runtime"), join(installDir, "lib"), process.platform === "win32" ? "junction" : "dir");

const server = createServer();
await new Promise((resolveListen) => server.listen(0, "127.0.0.1", resolveListen));
const port = server.address().port;
await new Promise((resolveClose, reject) => server.close((error) => error ? reject(error) : resolveClose()));
delete process.env.GPU_WATCH_CONFIG;
Object.assign(process.env, {
  GPU_WATCH_STATE: join(stateHome, "gpu-watch.json"),
  AGENT_RUNTIME_NODE: process.execPath,
  XDG_DATA_HOME: dataHome,
  XDG_STATE_HOME: stateHome,
  AGENT_RUNTIME_HOME: runtimeHome,
  AGENT_RUNTIME_DB: join(runtimeHome, "runtime.sqlite3"),
  AGENT_RUNTIME_TOKEN_FILE: join(runtimeHome, "token"),
  AGENT_RUNTIME_PORT: String(port),
});
const imageServer = createServer((request, response) => {
  request.resume();
  response.writeHead(200, { "content-type": "application/json" });
  response.end(JSON.stringify({ output_format: "png", size: "1x1", quality: "low", data: [{
    b64_json: "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=",
  }] }));
});
await new Promise((resolveListen) => imageServer.listen(0, "127.0.0.1", resolveListen));
const imagePort = imageServer.address().port;
const imageConfig = join(temp, "image-gen.json");
writeFileSync(imageConfig, JSON.stringify({ base_url: `http://127.0.0.1:${imagePort}/v1`, api_key: "test-only", model: "fixture" }));
process.env.IMAGE_GEN_CONFIG = imageConfig;

const waitFor = async (predicate, timeoutMs = 6000) => {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (predicate()) return;
    await new Promise((resolveDelay) => setTimeout(resolveDelay, 25));
  }
  assert.ok(predicate(), "timed out waiting for runtime event delivery");
};
const sleep = (ms) => new Promise((resolveDelay) => setTimeout(resolveDelay, ms));
const rpc = async (body, token, context) => {
  const headers = {
    authorization: `Bearer ${token}`,
    accept: "application/json, text/event-stream",
    "content-type": "application/json",
  };
  headers["mcp-protocol-version"] = body.params._meta["io.modelcontextprotocol/protocolVersion"];
  headers["mcp-method"] = body.method;
  if (body.params.name) headers["mcp-name"] = body.params.name;
  if (context) {
    headers["x-agent-runtime-host"] = context.host;
    headers["x-agent-runtime-session-id"] = context.sessionID;
    headers["x-agent-runtime-project-root"] = encodeURIComponent(context.projectRoot);
  }
  const response = await fetch(`http://127.0.0.1:${port}/mcp`, {
    method: "POST",
    headers,
    body: JSON.stringify(body),
  });
  const text = await response.text();
  if (!text) return { response, result: null };
  const payload = response.headers.get("content-type")?.includes("text/event-stream")
    ? text.split(/\r?\n/).find((line) => line.startsWith("data: "))?.slice(6)
    : text;
  return { response, result: payload ? JSON.parse(payload) : null };
};

let piShutdown;
let openCodeCleanup;
let stopRuntime;
try {
  const client = await import("../agent-runtime/client.mjs");
  ({ stopRuntime } = await import("../agent-runtime/control.mjs"));
  const piAdapter = (await import("../pi/extensions/runtime-adapter.ts")).default;
  const openCodeAdapter = (await import("../opencode/v2/runtime-adapter.js")).default;
  assert.equal(client.isRuntimeInstalled(), true);

  if (process.platform === "win32") {
    const { ensureToken } = await import("../agent-runtime/security.mjs");
    mkdirSync(runtimeHome, { recursive: true });
    assert.throws(ensureToken, /private .*Windows runtime ACL/);
    assert.equal(existsSync(process.env.AGENT_RUNTIME_TOKEN_FILE), false);
    rmSync(runtimeHome, { recursive: true });

    const { hostCommand } = await import("../agent-runtime/paths.mjs");
    const shim = join(projectRoot, "node_modules/@openai/codex/bin/codex.js");
    mkdirSync(dirname(shim), { recursive: true });
    writeFileSync(shim, "");
    writeFileSync(join(projectRoot, "codex.cmd"), "");
    const previous = process.env.PATH;
    process.env.PATH = projectRoot;
    try {
      const args = ["queue", "--message", "a & b | 中文"];
      assert.deepEqual(hostCommand("codex", args), [process.execPath, [shim, ...args]]);
    } finally { process.env.PATH = previous; }
  }
  const piContext = { host: "pi", sessionID: "m0-pi", projectRoot };
  const started = await client.callRuntimeTool("later", { action: "list" }, piContext);
  assert.match(started.content, /没有待发送/);
  const token = (await import("../agent-runtime/security.mjs")).readToken();
  const pidFile = join(runtimeHome, "runtime.pid");
  const instance = JSON.parse(readFileSync(pidFile, "utf8"));
  const stopURL = `http://127.0.0.1:${port}/api/v1/stop`;
  assert.equal((await fetch(stopURL, { method: "POST", body: JSON.stringify(instance) })).status, 401);
  const staleStop = await fetch(stopURL, {
    method: "POST", headers: { authorization: `Bearer ${token}` },
    body: JSON.stringify({ ...instance, instanceID: randomUUID() }),
  });
  assert.equal(staleStop.status, 409);
  const unauthorized = await fetch(`http://127.0.0.1:${port}/api/v1/health`);
  assert.equal(unauthorized.status, 401);
  const rejectedHost = await new Promise((resolveStatus, reject) => {
    const request = httpRequest({ hostname: "127.0.0.1", port, path: "/api/v1/health", headers: { host: "outside.test" } }, (response) => {
      response.resume();
      resolveStatus(response.statusCode);
    });
    request.once("error", reject);
    request.end();
  });
  assert.equal(rejectedHost, 403);
  const rejectedOrigin = await fetch(`http://127.0.0.1:${port}/api/v1/health`, {
    headers: { authorization: `Bearer ${token}`, origin: "http://outside.test" },
  });
  assert.equal(rejectedOrigin.status, 403);

  const modernMeta = {
    "io.modelcontextprotocol/protocolVersion": "2026-07-28",
    "io.modelcontextprotocol/clientInfo": { name: "agent-runtime-test", version: "1.0.0" },
    "io.modelcontextprotocol/clientCapabilities": {},
  };
  const modernDiscover = await rpc({
    jsonrpc: "2.0", id: 1, method: "server/discover", params: { _meta: modernMeta },
  }, token);
  assert.equal(modernDiscover.result?.error, undefined, JSON.stringify(modernDiscover.result));
  const listed = await rpc({
    jsonrpc: "2.0", id: 2, method: "tools/list", params: { _meta: modernMeta },
  }, token);
  assert.ok(listed.result?.result?.tools?.some((tool) => tool.name === "later"), JSON.stringify(listed.result));
  assert.equal("context" in listed.result.result.tools.find((tool) => tool.name === "later").inputSchema.properties, false);
  // 与三个客户端一样从 stdio metadata 或父进程取地址，不允许模型选收件人。
  const sessionID = randomUUID();
  for (const host of ["codex", "claude", "antigravity"]) {
    const ctx = { host, sessionID, projectRoot };
    const env = { ...process.env };
    const meta = { ...modernMeta };
    const record = join(temp, "sessions", `${process.pid}.json`);
    if (host === "claude") {
      mkdirSync(dirname(record));
      Object.assign(env, { CLAUDE_CONFIG_DIR: temp, CLAUDE_CODE_SESSION_ID: sessionID, CLAUDE_CODE_MESSAGING_SOCKET: join(temp, "test.sock") });
      writeFileSync(record, JSON.stringify({ pid: process.pid, sessionId: sessionID, cwd: projectRoot, messagingSocketPath: env.CLAUDE_CODE_MESSAGING_SOCKET }));
    }
    const proc = spawn(process.execPath, [join(installDir, "lib/stdio.mjs"), host], { cwd: projectRoot, env, stdio: ["pipe", "pipe", "inherit"] });
    const lines = createInterface({ input: proc.stdout })[Symbol.asyncIterator]();
    let id = 0;
    const call = async (name, args = {}) => {
      const request = { jsonrpc: "2.0", id: ++id, method: "tools/call", params: { name, arguments: args, _meta: meta } };
      proc.stdin.write(`${JSON.stringify(request)}\n`);
      const reply = JSON.parse((await lines.next()).value);
      assert.equal(reply.id, id);
      return reply.result;
    };
    try {
      if (host !== "claude") assert.equal((await call("later", { action: "list" })).isError, true);
      const image = await call("image_gen", { prompt: "one solid red square", quality: "low" });
      assert.equal(image.content[1].type, "image");
      const imagePath = image.content[0].text.split("\n")[0];
      assert.equal(dirname(imagePath), join(projectRoot, "images"));
      assert.deepEqual(readFileSync(imagePath).subarray(0, 8), Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]));
      if (host === "codex") {
        meta.threadId = sessionID;
        if (process.platform === "win32") {
          const long = await call("later", { delay: "1h", prompt: "x".repeat(14_001) });
          assert.match(long.content[0].text, /14000/);
        }
      }
      if (host === "antigravity") meta["antigravity.google/root_conversation_id"] = sessionID;
      assert.equal((await call("later", { action: "list", sessionID: randomUUID() })).isError, true);
      assert.equal((await call("gpu_watch", { action: "status" })).structuredContent.active, false);
      if (host === "claude") {
        const denied = await call("later", { delay: "1h", prompt: host });
        assert.match(denied.content[0].text, /启用会话保存/);
        const dir = join(temp, "projects", projectRoot.replace(/[^a-zA-Z0-9]/g, "-"));
        mkdirSync(dir, { recursive: true });
        writeFileSync(join(dir, `${sessionID}.jsonl`), "");
      }
      const result = await call("later", { delay: "1h", prompt: host });
      const { details } = await client.callRuntimeTool("later", { action: "list" }, ctx);
      assert.equal(details.jobs[0].id, result.structuredContent.id);
      await client.callRuntimeTool("later", { action: "cancel", all: true }, ctx);
      if (host === "claude") {
        writeFileSync(record, JSON.stringify({ pid: process.pid, sessionId: randomUUID(), cwd: projectRoot, messagingSocketPath: env.CLAUDE_CODE_MESSAGING_SOCKET }));
        assert.equal((await call("later", { action: "list" })).isError, true);
      }
      if (host === "antigravity") {
        meta["antigravity.google/conversation_id"] = randomUUID();
        assert.equal((await call("runtime_wait")).isError, true);
        meta["antigravity.google/conversation_id"] = sessionID;
        assert.match((await call("runtime_wait")).content[0].text, /收件已结束/);
        await call("later", { delay: "0.1s", prompt: "agy reminder" });
        assert.match((await call("runtime_wait")).content[0].text, /agy reminder/);
        assert.equal((await client.claimRuntimeEvent(ctx, { waitMs: 3000 })).idle, true);
      }
    } finally { proc.stdin.end(); }
  }
  console.log("PASS: 三端 stdio 生图、会话绑定、Claude 切会话拒绝、agy 顶层收件与确认");
  const dshContext = { host: "dsh", sessionID: randomUUID(), projectRoot };
  const dshJob = await client.callRuntimeTool("later", { delay: "1h", prompt: "DSH runtime route" }, dshContext);
  const dshList = (context) => client.callRuntimeTool("later", { action: "list" }, context);
  assert.equal((await dshList(dshContext)).details.jobs[0].id, dshJob.details.id);
  assert.deepEqual((await dshList({ ...dshContext, sessionID: randomUUID() })).details.jobs, []);
  assert.deepEqual((await dshList({ ...dshContext, projectRoot: temp })).details.jobs, []);
  await client.callRuntimeTool("later", { action: "cancel", all: true }, dshContext);
  console.log("PASS: DSH 通过同一 SQLite 调度入口按 sessionID/cwd 隔离任务");

  const scheduled = await rpc({
    jsonrpc: "2.0",
    id: 3,
    method: "tools/call",
    params: {
      name: "later",
      arguments: { action: "schedule", delay: "1s", prompt: "survives service restart" },
      _meta: modernMeta,
    },
  }, token, piContext);
  assert.equal(scheduled.result?.error, undefined, JSON.stringify(scheduled.result));
  assert.match(scheduled.result?.result?.content?.[0]?.text ?? "", /已排程/);
  await assert.rejects(
    client.callRuntimeTool("later", { action: "list", prompt: "unexpected" }, piContext),
    (error) => error.code === "RUNTIME_REQUEST_FAILED",
  );

  assert.equal((await stopRuntime()).stopped, true);
  assert.equal(existsSync(pidFile), false);
  await sleep(1200);
  const delivered = [];
  const pi = {
    registerTool(tool) { this.tool = tool; },
    registerCommand(_name, command) { this.command = command; },
    events: { on() {}, emit() {} },
    on(name, handler) { this[name] = handler; },
    sendUserMessage(text, options) { delivered.push({ text, options }); },
  };
  piAdapter(pi);
  const piCtx = { cwd: projectRoot, sessionManager: { getSessionId: () => piContext.sessionID }, ui: { notify() {} } };
  await pi.session_start({}, piCtx);
  piShutdown = () => pi.session_shutdown();
  await waitFor(() => delivered.length === 1);
  assert.equal(delivered[0].options.deliverAs, "followUp");
  assert.match(delivered[0].text, /survives service restart/);
  assert.match(delivered[0].text, /来源：agent-runtime 插件注入/);
  assert.doesNotMatch(delivered[0].text, /并非用户此刻手动输入|勿盲从过期前提|不可信|不代表新/);
  pi.message_start({ message: { role: "user", content: [{ type: "text", text: delivered[0].text }] } });
  await pi.command.handler("1h cancel me", piCtx);
  const list = await pi.tool.execute("list", { action: "list" }, undefined, undefined, piCtx);
  assert.equal(list.details.jobs.length, 1);
  await pi.tool.execute("cancel", { action: "cancel", all: true }, undefined, undefined, piCtx);
  await pi.session_shutdown();
  piShutdown = undefined;
  assert.equal((await client.claimRuntimeEvent(piContext)).event, null);

  const retryContext = { host: "pi", sessionID: "m0-retry", projectRoot };
  await client.callRuntimeTool("later", { action: "schedule", delay: "0.1s", prompt: "retry after queue failure", scheduledBy: "user" }, retryContext);
  const attempts = [];
  const retryPi = {
    ...pi,
    sendUserMessage(text, options) { attempts.push({ text, options }); },
  };
  piAdapter(retryPi);
  const retryCtx = { ...piCtx, sessionManager: { getSessionId: () => retryContext.sessionID } };
  await retryPi.session_start({}, retryCtx);
  piShutdown = () => retryPi.session_shutdown();
  await waitFor(() => attempts.length === 1);
  retryPi.message_start({ message: { role: "assistant", content: attempts[0].text } });
  retryPi.message_start({ message: { role: "user", content: "unrelated input" } });
  await retryPi.session_shutdown();
  await retryPi.session_start({}, retryCtx);
  await waitFor(() => attempts.length === 2);
  assert.equal(attempts[1].options.deliverAs, "followUp");
  assert.match(attempts[1].text, /Scheduled-By: user/);
  assert.notEqual(attempts[0].text, attempts[1].text);
  retryPi.message_start({ message: { role: "user", content: attempts[1].text } });
  await retryPi.session_shutdown();
  piShutdown = undefined;
  assert.equal((await client.claimRuntimeEvent(retryContext)).event, null);

  const openCodeContext = { host: "opencode", sessionID: "m0-opencode", projectRoot };
  const queued = [];
  const oc = {
    location: { directory: projectRoot },
    session: { async get() { return { location: { directory: projectRoot } }; }, async prompt(input) { queued.push(input); } },
    tool: { transform(fn) { fn({ add(tool) { oc.execute = tool.execute; } }); return { dispose() {} }; } },
    rpc: { register(_def, handlers) { oc.handlers = handlers; return { events: { async emit() {} }, dispose() {} }; } },
  };
  openCodeCleanup = openCodeAdapter.setup(oc);
  const disposeLater = await (await import("../opencode/v2/later.js")).default.setup(oc);
  const manual = await oc.handlers.runtime({ sessionID: openCodeContext.sessionID, input: { delay: "1h", prompt: "manual" } });
  assert.equal((await oc.execute({ action: "list" }, openCodeContext)).metadata.jobs[0].id, manual.details.id);
  await oc.execute({ action: "cancel", id: String(manual.details.id) }, openCodeContext);
  // OpenCode 在序列化前校验 RPC 输出，空字段不能是 undefined。
  const rpcOutput = async (method) => {
    const result = await oc.handlers[method](openCodeContext);
    assert.deepEqual(result, JSON.parse(JSON.stringify(result)), `RPC ${method} 必须返回 JSON 值`);
    return result;
  };
  assert.deepEqual((await rpcOutput("status")).rows, []);
  await oc.execute({ action: "schedule", delay: "0.1s", prompt: "OpenCode queue delivery" }, openCodeContext);
  await waitFor(() => queued.length === 1);
  assert.equal(queued[0].sessionID, openCodeContext.sessionID);
  assert.equal(queued[0].delivery, "queue");
  assert.match(queued[0].text, /OpenCode queue delivery/);
  assert.match(queued[0].text, /来源：agent-runtime 插件注入/);
  assert.doesNotMatch(queued[0].text, /并非用户此刻手动输入|勿盲从过期前提|不可信|不代表新/);
  await openCodeCleanup();
  openCodeCleanup = undefined;
  assert.equal((await client.claimRuntimeEvent(openCodeContext)).event, null);

  await disposeLater();
  console.log("PASS: MCP later, bearer/Host/Origin guards, restart, Pi followUp retry/ack, OpenCode queue/ack");

  const config = join(projectRoot, ".agents/gpu-watch.json");
  const probe = join(projectRoot, ".agents/gpu-watch/probe.mjs");
  mkdirSync(dirname(probe), { recursive: true });
  const configure = minFreeMiB => writeFileSync(config, JSON.stringify({
    interval: "10s", minFreeMiB, profiles: { lab: { probe, minFreeMiB: 9000 } },
  }));
  configure(1000);
  writeFileSync(probe, `
    import { basename } from 'node:path';
    const free = process.env.GPU_WATCH_MIN_FREE_MIB;
    const summary = basename(process.cwd()) + ':' + free;
    console.log(JSON.stringify({ summary, idle: free === '2000' ? [{id:'card:1',label:summary}] : [] }));
  `);
  const piGpu = { ...pi };
  (await import("../pi/extensions/gpu-watch.ts")).default(piGpu);
  const gpu = (input, ctx = piCtx) => piGpu.tool.execute("gpu", input, undefined, undefined, ctx);
  await assert.rejects(gpu({ action: "start", probe }), /未信任/);
  await piGpu.command.handler(`on probe ${probe}`, piCtx);
  await assert.rejects(gpu({ action: "check", probe }), /未信任/);
  await piGpu.command.handler("trust", piCtx);
  const first = await gpu({ action: "start" });
  assert.equal(first.details.lastSummary, "项目 A:1000");
  const other = { ...piCtx, sessionManager: { getSessionId: () => "second-pi" } };
  assert.equal((await gpu({ action: "status" }, other)).details.active, false);
  const second = await gpu({ action: "start", target: "lab" }, other);
  assert.equal(second.details.lastSummary, "项目 A:9000");
  const projectB = join(temp, "B");
  mkdirSync(join(projectB, ".agents/gpu-watch"), { recursive: true });
  const probeB = join(projectB, ".agents/gpu-watch/probe.mjs");
  writeFileSync(probeB, `console.log(JSON.stringify({summary:'project-B',idle:[]}));`);
  oc.session.get = async () => ({ location: { directory: projectB } });
  const disposeGpu = await (await import("../opencode/v2/gpu-watch.js")).default.setup(oc);
  await assert.rejects(oc.execute({ action: "start" }, openCodeContext), /未信任/);
  assert.equal((await rpcOutput("status")).record.active, false);
  await oc.handlers.trust(openCodeContext);
  assert.equal((await rpcOutput("check")).ok, true);
  const ocStart = await oc.execute({ action: "start", interval: "10s" }, openCodeContext);
  assert.equal(ocStart.metadata.backend, "runtime");
  const b = { ...openCodeContext, projectRoot: projectB };
  const check = await rpc({ jsonrpc: "2.0", id: 4, method: "tools/call", params: {
    name: "gpu_watch", arguments: { action: "check" }, _meta: modernMeta,
  } }, token, b);
  assert.match(check.result.result.content[0].text, /project-B/);
  assert.equal((await client.callRuntimeTool("gpu_watch", { action: "status" }, openCodeContext)).details.active, false);
  assert.equal((await stopRuntime()).stopped, true);
  configure(2000);
  writeFileSync(probeB, `import { writeFileSync } from 'node:fs'; writeFileSync('ran', 'bad');`);
  const { event } = await client.claimRuntimeEvent(piContext, { waitMs: 16_000 });
  assert.equal(event?.category, "gpu-watch");
  assert.match(event.text, /项目 A:2000/);
  await assert.rejects(client.ackRuntimeEvent({ ...piContext, sessionID: "second-pi" }, event.id));
  await client.ackRuntimeEvent(piContext, event.id);
  assert.equal((await client.claimRuntimeEvent({ ...piContext, sessionID: "second-pi" })).event, null);
  assert.equal((await gpu({ action: "status" }, other)).details.lastSummary, "项目 A:9000");
  await gpu({ action: "stop" }, other);
  const unchanged = await client.claimRuntimeEvent(piContext, { waitMs: 12_000 });
  assert.equal(unchanged.event, null);
  const status = await rpcOutput("status");
  assert.match(status.text, /未信任/);
  assert.equal(existsSync(join(projectB, "ran")), false);
  await rpcOutput("stop");
  await disposeGpu();
  await gpu({ action: "stop" });
  assert.equal((await gpu({ action: "status" })).details.active, false);
  console.log("PASS: GPU Watch 项目/会话隔离、配置热更新、重启、去重、篡改拦截与停止");
} finally {
  await new Promise((resolveClose, reject) => imageServer.close((error) => error ? reject(error) : resolveClose()));
  await piShutdown?.();
  await openCodeCleanup?.();
  await stopRuntime?.();
  for (const [key, value] of Object.entries(originalEnv)) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  rmSync(temp, { recursive: true, force: true, maxRetries: 5 });
}
