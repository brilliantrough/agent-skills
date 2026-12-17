#!/usr/bin/env node
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import laterPlugin from "../opencode/v2/later.js";
import laterCli from "../opencode/v2/later-cli.js";

process.env.XDG_DATA_HOME = join(tmpdir(), `opencode-later-local-${process.pid}`);

// ---- 1. Automation 持久化后端 + options.codemode === false ----
{
  const tools = new Map();
  let autoSeq = 0;
  const store = new Map();
  const deletedIDs = [];
  let disposed = false;

  // 预置两条干扰项：其他会话的 later、以及当前会话非 later: 前缀的自动化任务
  store.set("aut_other", {
    id: "aut_other", sessionID: "ses_other", name: "later: other session", status: "active",
    nextDueAt: new Date(Date.now() + 60_000).toISOString(),
    action: { type: "prompt", prompt: "other", to: { session: "ses_other" } },
  });
  store.set("aut_user", {
    id: "aut_user", sessionID: "ses_main", name: "daily report", status: "active",
    nextDueAt: new Date(Date.now() + 60_000).toISOString(),
    action: { type: "prompt", prompt: "user cron", to: { session: "ses_main" } },
  });
  store.set("aut_done", {
    id: "aut_done", sessionID: "ses_main", name: "later: finished", status: "done",
    nextDueAt: undefined,
    action: { type: "prompt", prompt: "old", to: { session: "ses_main" } },
  });

  const stop = await laterPlugin.setup({
    tool: {
      transform(register) {
        register({ add: (def) => tools.set(def.name, def) });
        return { dispose: () => { disposed = true; tools.clear(); } };
      },
    },
    session: { prompt: async () => { throw new Error("automation 启用时不应走内存 prompt"); } },
    experimental: {
      automation: {
        async create(payload) {
          const id = `aut_${++autoSeq}`;
          const item = {
            id, sessionID: payload.sessionID, name: payload.name, status: "active",
            nextDueAt: Date.parse(payload.trigger.at), action: payload.action,
          };
          store.set(id, item);
          return item;
        },
        async list({ sessionID }) {
          return [...store.values()].filter((x) => x.sessionID === sessionID);
        },
        async delete({ automationID }) {
          deletedIDs.push(automationID);
          store.delete(automationID);
        },
      },
    },
  });

  const def = tools.get("later");
  assert.ok(def, "应注册 later 工具");
  assert.deepEqual(def.options, { codemode: false }, "OpenCode v2 的 later 必须为顶层直调工具");

  const exec = (args, sessionID = "ses_main") => def.execute(args, { sessionID });
  const r1 = await exec({ delay: "35 minutes", prompt: "检查训练 1" });
  assert.match(r1.content, /^aut_1 已排程:/);
  assert.equal(r1.metadata.backend, "automation");
  assert.equal(store.get("aut_1").action.to.session, "ses_main");

  const r2 = await exec({ action: "schedule", delay: "1h30m", prompt: "检查训练 2" });
  assert.match(r2.content, /^aut_2 已排程:/);

  const listRes = await exec({ action: "list" });
  assert.match(listRes.content, /aut_1.*检查训练 1/);
  assert.match(listRes.content, /aut_2.*检查训练 2/);
  assert.ok(!listRes.content.includes("[plugin-message]"), "list 预览不得泄露信封头");
  assert.ok(!listRes.content.includes("aut_other"), "list 不得泄露其他会话");
  assert.ok(!listRes.content.includes("aut_user"), "list 不得包含非 later: 前缀的任务");
  assert.ok(!listRes.content.includes("aut_done"), "list 不得包含已完成的任务");

  // 按 1-based 序号取消 aut_1，再用 exact id 取消 aut_2
  const c1 = await exec({ action: "cancel", id: "1" });
  assert.equal(c1.content, "已取消 aut_1");
  const c2 = await exec({ action: "cancel", id: "aut_2" });
  assert.equal(c2.content, "已取消 aut_2");
  assert.deepEqual(deletedIDs, ["aut_1", "aut_2"]);

  // all=true 仅清理当前会话的 later: 排程，不动 aut_user / aut_other
  await exec({ delay: "10m", prompt: "待全部取消" });
  const cAll = await exec({ action: "cancel", all: true });
  assert.equal(cAll.content, "已取消 aut_3");
  assert.ok(store.has("aut_user") && store.has("aut_other"), "cancel all 不得误删普通 automation 或其他会话");

  // 含空行与伪造 [plugin-message] 前缀的正文经包裹再剥离后预览保持原正文
  const rSpecial = await exec({ delay: "20m", prompt: "[plugin-message] fake\n\n真实正文" });
  const listSpecial = await exec({ action: "list" });
  assert.match(listSpecial.content, /\[plugin-message\] fake 真实正文/);
  await exec({ action: "cancel", id: rSpecial.metadata.id });

  await stop();
  assert.equal(disposed, true);
}

// ---- 2. Automation 禁用/缺失时回退内存定时器 + 错误日志 + 会话隔离 + dispose ----
{
  const tools = new Map();
  const prompted = [];
  const errors = [];
  const origErr = console.error;
  console.error = (...a) => errors.push(a.map(String).join(" "));
  let rejectPrompt = false;

  const stop = await laterPlugin.setup({
    tool: {
      transform(register) {
        register({ add: (def) => tools.set(def.name, def) });
        return { dispose: () => tools.clear() };
      },
    },
    session: {
      async prompt(arg) {
        if (rejectPrompt) throw new Error("session missing");
        prompted.push(arg);
      },
    },
    experimental: {
      automation: {
        async create() { throw new Error("Automations are disabled"); },
        async list() { throw new Error("Automations are disabled"); },
        async delete() { throw new Error("Automations are disabled"); },
      },
    },
  });

  try {
    const def = tools.get("later");
    const exec = (args, sessionID = "ses_a") => def.execute(args, { sessionID });

    await assert.rejects(exec({ delay: "30d", prompt: "超限" }), /24d/);
    await assert.rejects(exec({ delay: "bad delay", prompt: "非法" }), /action=schedule 需要 delay/);

    const rFast = await exec({ delay: "0.02s", prompt: "内存唤醒" }, "ses_a");
    assert.equal(rFast.metadata.backend, "memory");
    await delay(60);
    assert.equal(prompted.length, 1);
    assert.equal(prompted[0].sessionID, "ses_a");
    assert.equal(prompted[0].delivery, "queue");
    assert.match(prompted[0].text, /^\[plugin-message\] source: later\nScheduled-By: agent · Scheduled-At: .*\nNote: .*later 插件.*\n\n内存唤醒$/);
    assert.doesNotMatch(prompted[0].text, /并非用户此刻手动输入|勿盲从过期前提|不可信|不代表新/);

    // 注入失败时记录日志，不静默吞错
    rejectPrompt = true;
    await exec({ delay: "0.02s", prompt: "触发失败日志" }, "ses_a");
    await delay(60);
    assert.ok(errors.some((e) => e.includes("[later]") && e.includes("session missing")), "注入失败应输出 console.error");
    rejectPrompt = false;

    // 会话隔离与 dispose 清理
    await exec({ delay: "10m", prompt: "会话 A" }, "ses_a");
    await exec({ delay: "0.03s", prompt: "会话 B" }, "ses_b");
    const listA = await exec({ action: "list" }, "ses_a");
    assert.match(listA.content, /会话 A/);
    assert.ok(!listA.content.includes("会话 B"));
    await assert.rejects(exec({ action: "cancel", id: "4" }, "ses_a"), /没有匹配的排程/);

    await stop();
    await delay(60);
    assert.equal(prompted.length, 1, "dispose 后内存定时器不得再触发");
  } finally {
    console.error = origErr;
  }
}

// ---- 3. TUI later-cli.js：只有服务端确认未安装共享调度，才能操作旧后端 ----
{
  for (const useAuto of [true, false]) {
    const bindings = [];
    const toasts = [];
    const autoCalls = [];
    const prompted = [];
    let currentRoute = { type: "session", sessionID: "ses_tui" };
    const input = {
      plainText: "",
      getClipboardText: () => "",
      setText(v) { this.plainText = v; },
    };

    const cleanup = laterCli.setup({
      ui: {
        toast: { show: (x) => toasts.push(x) },
        router: { current: () => currentRoute },
      },
      renderer: { currentFocusedRenderable: input },
      keymap: { layer: (fn) => bindings.push(...fn().commands) },
      data: { session: { get() {} } },
      client: {
        rpc: () => ({
          events: { on() {} },
          runtime: async () => ({ installed: false }),
          status: async () => ({ shared: false, rows: [] }),
          cancelMemory: async () => [],
        }),
        session: { prompt: async (arg) => prompted.push(arg) },
        ...(useAuto
          ? {
              experimental: {
                automation: {
                  async create(p) {
                    autoCalls.push(["create", p]);
                    return { id: "aut_tui_1", nextDueAt: Date.now() + 60_000, status: "active", name: p.name, sessionID: p.sessionID, action: p.action };
                  },
                  async list({ sessionID }) {
                    autoCalls.push(["list", sessionID]);
                    return [{ id: "aut_tui_1", sessionID, name: "later: 检查", status: "active", nextDueAt: Date.now() + 60_000, action: { type: "prompt", prompt: "检查" } }];
                  },
                  async delete({ automationID }) {
                    autoCalls.push(["delete", automationID]);
                  },
                },
              },
            }
          : {}),
      },
    });

    const enter = bindings.find((b) => b.bind === "enter").run;
    input.plainText = "later we should refactor this";
    assert.equal(enter(), false, "以 later 开头的普通英文句子不得被吞掉");
    assert.equal(input.plainText, "later we should refactor this");

    input.plainText = useAuto ? "later 5.5h 检查结果" : "later 0.02s 立即触发";
    assert.notEqual(enter(), false, "合法 later 命令应同步消费 Enter");
    assert.equal(input.plainText, "", "消费后应清空输入框");
    await delay(50);

    if (useAuto) {
      assert.equal(autoCalls[0][0], "create");
      assert.equal(autoCalls[0][1].sessionID, "ses_tui");
      assert.match(autoCalls[0][1].action.prompt, /^\[plugin-message\] source: later\nScheduled-By: user[\s\S]*\n\n检查结果$/);
      assert.match(toasts.at(-1).message, /aut_tui_1/);
    } else {
      assert.equal(prompted.length, 1);
      assert.equal(prompted[0].sessionID, "ses_tui");
      assert.equal(prompted[0].delivery, "queue");
      assert.match(prompted[0].text, /^\[plugin-message\] source: later\nScheduled-By: user[\s\S]*\n\n立即触发$/);
    }

    input.plainText = "later 1h30m 组合命令";
    assert.notEqual(enter(), false);
    await delay(20);
    input.plainText = "later list";
    assert.notEqual(enter(), false);
    await delay(20);
    input.plainText = "later cancel all";
    assert.notEqual(enter(), false);
    await delay(20);
    if (useAuto) {
      assert.ok(autoCalls.some(([op, id]) => op === "delete" && id === "aut_tui_1"));
    } else {
      assert.match(toasts.at(-1).message, /已取消/);
    }

    currentRoute = { type: "home" };
    input.plainText = "later 5m 首页禁止";
    assert.notEqual(enter(), false);
    assert.equal(toasts.at(-1).variant, "warning");

    // slash 命令入口与按 id 取消
    currentRoute = { type: "session", sessionID: "ses_tui" };
    const slash = bindings.find((b) => b.slash?.name === "later");
    slash.run("35m slash排程");
    await delay(20);
    if (useAuto) {
      assert.ok(autoCalls.some(([op, p]) => op === "create" && /^\[plugin-message\] source: later[\s\S]*\n\nslash排程$/.test(p?.action?.prompt ?? "")));
      slash.run("cancel 1");
      await delay(20);
      assert.ok(autoCalls.filter(([op]) => op === "delete").length >= 2);
    } else {
      slash.run("cancel 3");
      await delay(20);
      assert.match(toasts.at(-1).message, /已取消 #3/);
    }
    cleanup();
  }
}

// 区分缺少 RPC、旧版服务端和响应不完整。
for (const remote of [undefined, { status: async () => ({ rows: [] }) }, { runtime: async () => ({}) }]) {
  let slash, snapshot;
  const notices = [], calls = [];
  const close = laterCli.setup({
    client: {
      rpc: remote && (() => ({ ...remote, events: { on() {} } })),
      experimental: { automation: {
        async create() { calls.push("create"); return { id: "wrong" }; },
        async list() { calls.push("list"); return []; },
      } },
    },
    data: { session: { get() {} } },
    keymap: { layer(fn) { slash = fn().commands[0].run; } },
    ui: { router: { current: () => ({ type: "session", sessionID: "ses_tui" }) }, toast: { show: x => notices.push(x) } },
  }, read => { snapshot = read; });
  try {
    for (const input of ["1h 不应另排", "list", "cancel all"]) slash(input);
    await new Promise(setImmediate);
    assert.deepEqual(notices.map(x => x.variant), ["error", "error", "error"]);
    await assert.rejects(snapshot("ses_tui"), /RPC/);
    assert.deepEqual(calls, []);
  } finally { close(); }
}

// ---- 4. 真实错误不得静默回退内存定时器 + v2/index.js 联合装配仅注册单个 direct later ----
{
  const tools = new Map();
  let disposedTool = false;
  const disposeLater = await laterPlugin.setup({
    tool: {
      async transform(fn) {
        await fn({ add: (spec) => tools.set(spec.name, spec) });
        return { dispose() { disposedTool = true; } };
      },
    },
    session: { prompt: async () => {} },
    experimental: {
      automation: {
        async create() { throw new Error("Session not found: ses_missing"); },
        async list() { throw new Error("HTTP 500 Internal Server Error"); },
      },
    },
  });
  const tool = tools.get("later");
  await assert.rejects(
    tool.execute({ delay: "5m", prompt: "不应回退" }, { sessionID: "ses_missing" }),
    /Session not found/,
    "Session not found 属于真实业务错误，不得静默回退到内存定时器",
  );
  await assert.rejects(
    tool.execute({ action: "list" }, { sessionID: "ses_missing" }),
    /HTTP 500/,
    "list 返回 HTTP 500 时不得静默吞错",
  );
  await disposeLater();
  assert.equal(disposedTool, true);

  const tmp = mkdtempSync(join(tmpdir(), "oc-later-index-"));
  const prevConfig = process.env.OPENCODE_CONFIG_DIR;
  try {
    process.env.OPENCODE_CONFIG_DIR = tmp;
    const { default: bundlePlugin } = await import(`../opencode/v2/index.js?t=${Date.now()}`);
    const registered = [];
    const noop = () => {};
    const stop = await bundlePlugin.setup({
      location: { directory: tmp },
      tool: { transform: async (fn) => { await fn({ add: (spec) => registered.push(spec) }); return { dispose: noop }; } },
      model: { transform: async (fn) => { await fn({ list: () => [], provider: { get: () => null }, update: noop }); return { dispose: noop }; } },
      session: {
        prompt: async () => {},
        list: async () => ({ items: [] }),
        context: async () => [],
        get: async () => ({ id: "ses_idx" }),
        hook: async () => ({ dispose: noop }),
        synthetic: async () => {},
      },
      event: {
        subscribe: async function* ({ signal }) {
          await new Promise((r) => signal?.addEventListener("abort", r, { once: true }));
        },
      },
      experimental: { automation: { list: async () => [] } },
    });
    const laterSpecs = registered.filter((spec) => spec.name === "later");
    assert.equal(laterSpecs.length, 1, "index.js 联合装配后只能存在一个 later 工具");
    assert.equal(laterSpecs[0].options?.codemode, false);
    assert.ok(!registered.some((spec) => spec.name.startsWith("ctxm_")));
    await stop();
  } finally {
    if (prevConfig === undefined) delete process.env.OPENCODE_CONFIG_DIR;
    else process.env.OPENCODE_CONFIG_DIR = prevConfig;
    rmSync(tmp, { recursive: true, force: true });
  }
}

// Exercise both plugin entries with automation unavailable: the TUI must see the server's timer.
{
  let handler, tool, changed, snapshot, slash, notice;
  const events = [];
  const native = [];
  const sent = [];
  const stop = await laterPlugin.setup({
    rpc: { register(_def, h) { handler = h; return { events: { async emit(_, data) { changed({ data }); } }, dispose() {} }; } },
    tool: { transform(fn) { fn({ add(t) { tool = t; } }); return { dispose() {} }; } },
    session: { async prompt(input) { sent.push(input.text); } },
  });
  const sessionID = "ses_sidebar";
  const close = laterCli.setup({
    client: { experimental: { automation: { list: async () => native } },
      rpc: () => ({ ...handler, events: { on(_, fn) { changed = fn; return () => {}; } } }) },
    data: { session: { get() {} } },
    keymap: { layer(fn) { slash = fn().commands[0].run; } },
    ui: { router: { current: () => ({ type: "session", sessionID }) }, toast: { show({ message }) { notice = message; } } },
  }, (read) => { snapshot = read; return { changed: id => events.push(id), dispose() {} }; });
  try {
    assert.equal((await snapshot(sessionID)).text, "");
    const memToolRes = await tool.execute({ delay: "0.1s", prompt: "Agent 唤醒" }, { sessionID });
    assert.match(memToolRes.content, /内存态·重启不保留/, "内存回退时工具回执必须显式标出内存态");
    assert.equal(events.at(-1), sessionID);
    assert.match((await snapshot(sessionID)).text, /1 条待发 · 内存态[\s\S]*Agent 唤醒[\s\S]*重启不保留[\s\S]*Agent 已排程/);
    assert.equal((await snapshot("ses_other")).text, "");
    slash("list"); await delay(5);
    assert.match(notice, /Agent #1 .*Agent 唤醒/);
    slash("1h 手动排程"); await delay(5);
    assert.match(notice, /内存态·重启不保留/, "TUI 内存回退时 toast 必须显式标出内存态");
    assert.match((await snapshot(sessionID)).text, /2 条待发/);
    await delay(140);
    assert.match((await snapshot(sessionID)).text, /1 条待发[\s\S]*已交给会话/);
    await tool.execute({ delay: "0.1s", prompt: "不应送达" }, { sessionID });
    await tool.execute({ delay: "1h", prompt: "不应取消" }, { sessionID: "ses_other" });
    assert.match((await snapshot(sessionID)).text, /2 条待发/);
    slash("cancel all"); await delay(5);
    assert.match((await snapshot("ses_other")).text, /1 条待发/);
    await delay(140);
    assert.equal(sent.length, 1);
    assert.match(sent[0], /^\[plugin-message\] source: later\nScheduled-By: agent[\s\S]*\n\nAgent 唤醒$/);
    assert.match((await snapshot(sessionID)).text, /0 条待发[\s\S]*手动已取消/);
    native.push({ name: "later: 早先排程", sessionID, status: "done", lastRunAt: Date.now(), lastOutcome: "fired" });
    assert.match((await snapshot(sessionID)).text, /0 条待发[\s\S]*已触发/);
  } finally { close(); await stop(); }
}

console.log("PASS OpenCode later: codemode=false, automation persistence, fallback logging, and TUI consume");
