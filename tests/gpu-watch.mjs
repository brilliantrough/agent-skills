#!/usr/bin/env node
/**
 * gpu-watch 离线回归：
 * - core.mjs：NVIDIA 解析、部分失败保护、自定义 JSON 探针契约、probes/ 自动发现、按卡去重状态机、侧栏格式化
 * - pi/extensions/gpu-watch.ts：/gpu-watch 命令、gpu_watch 工具、TUI 状态栏/右栏、RPC 回执与跨 session_shutdown→session_start 持久化恢复
 * - opencode/v2/gpu-watch.js + gpu-watch-cli.js + index.js：automation 持久化、服务重启状态对账、内存回退显式标出与 TUI 命令/侧栏
 */
import assert from "node:assert/strict";
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath, pathToFileURL } from "node:url";

import {
  applySample,
  formatSidebar,
  formatWakeupMessage,
  parseCustomProbeOutput,
  parseNvidiaOutput,
  probesDir,
  resolveSpec,
  runProbe,
  toAutomationEvery,
} from "../gpu-watch/core.mjs";
import ocGpuWatch, { buildRunnerCommand, watchSnapshot } from "../opencode/v2/gpu-watch.js";
import ocGpuWatchCli from "../opencode/v2/gpu-watch-cli.js";

const root = fileURLToPath(new URL("..", import.meta.url));
const tmp = mkdtempSync(join(tmpdir(), "gpu-watch-test-"));
const prevData = process.env.AGENT_SKILLS_DATA_DIR;
const prevState = process.env.AGENT_SKILLS_STATE_DIR;
const prevStateFile = process.env.GPU_WATCH_STATE;
const prevConfigFile = process.env.GPU_WATCH_CONFIG;

process.env.AGENT_SKILLS_DATA_DIR = join(tmp, "data");
process.env.AGENT_SKILLS_STATE_DIR = join(tmp, "state");
delete process.env.GPU_WATCH_STATE;
delete process.env.GPU_WATCH_CONFIG;

const makeNvidiaOut = (gpus, apps = []) =>
  `${gpus.map((g) => g.join(", ")).join("\n")}\n--compute-apps--\n${apps.join("\n")}\n`;

try {
  // 1. core.mjs：NVIDIA 解析、校验与去重
  {
    const raw = makeNvidiaOut([
      [0, "GPU-aaa", 120, 81800, 81920, 0],
      [1, "GPU-bbb", 25000, 56920, 81920, 40],
      [2, "GPU-ccc", 200, 81720, 81920, 2],
    ], ["GPU-ccc"]);
    const parsed = parseNvidiaOutput(raw, "a800");
    assert.equal(parsed.total, 3);
    assert.equal(parsed.idle.length, 1);
    assert.equal(parsed.idle[0].id, "a800:GPU-aaa");
    assert.match(parsed.idle[0].label, /a800 GPU 0（空闲 79\.9 GiB）/);
    assert.equal(parsed.summary, "a800 1/3空");

    assert.throws(() => parseNvidiaOutput("0, GPU-aaa, 10, 10, 20, 0", "a800"), /不完整/);
    assert.throws(() => parseNvidiaOutput(makeNvidiaOut([[0, "GPU-aaa", 10, 10, 20, 0]], ["GPU-ghost"]), "a800"), /不一致/);

    // 自定义 JSON 探针契约 + 部分失败保留去重
    const custom = parseCustomProbeOutput(JSON.stringify({
      summary: "npu-a 1/8空 · npu-b 异常",
      idle: [{ id: "npu-a:chip-3", label: "npu-a NPU 3（空闲 61.0 GiB）" }],
      scopes: { "npu-a": [{ id: "npu-a:chip-3", label: "npu-a NPU 3（空闲 61.0 GiB）" }] },
      failedScopes: ["npu-b"],
      errors: ["npu-b: ssh timeout"],
    }));
    assert.equal(custom.ok, true);
    assert.equal(custom.idle.length, 1);

    const step1 = applySample({ "npu-b": ["npu-b:chip-0"] }, custom);
    assert.equal(step1.added.length, 1);
    assert.deepEqual(step1.nextSeen["npu-b"], ["npu-b:chip-0"], "失败主机不得清空历史去重记录");
    // 同一张卡持续空闲不重复提醒
    const step2 = applySample(step1.nextSeen, custom);
    assert.equal(step2.added.length, 0);
    // 变忙后清除记录，再次变空重新提醒
    const busySample = parseCustomProbeOutput(JSON.stringify({
      summary: "npu-a 0/8空",
      idle: [],
      scopes: { "npu-a": [] },
    }));
    const step3 = applySample(step2.nextSeen, busySample);
    assert.deepEqual(step3.nextSeen["npu-a"], []);
    const step4 = applySample(step3.nextSeen, custom);
    assert.equal(step4.added.length, 1);

    assert.equal(toAutomationEvery(600_000), "10 minutes");
    assert.equal(toAutomationEvery(3_600_000), "1 hour");
    assert.equal(toAutomationEvery(30_000), "30 seconds");

    assert.throws(() => resolveSpec({ target: "-oProxyCommand=evil" }), /非法主机名/);
    const wakeMsg = formatWakeupMessage(step1.added, { target: "npu-a" });
    assert.match(wakeMsg, /^\[plugin-message\] source: gpu-watch\nTarget: npu-a · Sampled-At: /);
    assert.match(wakeMsg, /并非用户此刻手动输入/);
    assert.match(wakeMsg, /gpu_watch\(action="stop"\)/);
    assert.ok(!wakeMsg.includes("按当前已授权的实验计划接着推进"), "不得硬编码实验跑批语境");
  }

  // 2. 用户 probes/ 目录自动发现 + 真实子进程执行自定义探针脚本
  {
    mkdirSync(probesDir(), { recursive: true });
    const script = join(probesDir(), "ppu-lab.mjs");
    writeFileSync(script, `#!/usr/bin/env node
console.log(JSON.stringify({
  summary: "ppu-lab 1/4空",
  idle: [{ id: "ppu-lab:0", label: "ppu-lab PPU 0（空闲 96.0 GiB）" }],
}));
`);
    chmodSync(script, 0o755);
    const spec = resolveSpec({ target: "ppu-lab", interval: "5m" });
    assert.equal(spec.probe, script);
    const sample = await runProbe(spec);
    assert.equal(sample.ok, true);
    assert.equal(sample.summary, "ppu-lab 1/4空");
    assert.equal(sample.idle[0].id, "ppu-lab:0");

    // 探针输出非法 JSON 或非零退出码时不得清空历史 seen
    const badJson = join(probesDir(), "bad-json.sh");
    writeFileSync(badJson, "#!/usr/bin/env bash\necho 'not-json'\n");
    chmodSync(badJson, 0o755);
    const badJsonRes = await runProbe(resolveSpec({ probe: badJson }));
    assert.equal(badJsonRes.ok, false);
    const keptAfterBadJson = applySample({ probe: ["ppu-lab:0"] }, badJsonRes);
    assert.deepEqual(keptAfterBadJson.nextSeen.probe, ["ppu-lab:0"]);

    const failExit = join(probesDir(), "fail-exit.sh");
    writeFileSync(failExit, "#!/usr/bin/env bash\necho 'ssh unreachable' >&2\nexit 2\n");
    chmodSync(failExit, 0o755);
    const failRes = await runProbe(resolveSpec({ probe: failExit }));
    assert.equal(failRes.ok, false);
    assert.match(failRes.errors[0], /ssh unreachable/);
    const keptAfterFail = applySample({ probe: ["ppu-lab:0"] }, failRes);
    assert.deepEqual(keptAfterFail.nextSeen.probe, ["ppu-lab:0"]);
  }

  // 3. Pi 扩展：命令/工具/侧栏/底栏/RPC 回执 + session_shutdown→session_start 恢复
  {
    const piMod = await import(pathToFileURL(join(root, "pi/extensions/gpu-watch.ts")).href);
    const handlers = {};
    const commands = new Map();
    const tools = new Map();
    const sent = [];
    const notices = [];
    const panels = [];
    let status = "UNSET";

    let hostPhase = 0;
    const runners = {
      nvidia: async (host) => {
        if (hostPhase === 0) return makeNvidiaOut([[0, "GPU-1", 40000, 41920, 81920, 80]]);
        return makeNvidiaOut([[0, "GPU-1", 100, 81820, 81920, 0]]);
      },
    };

    const pi = {
      events: { emit: (name, data) => { assert.equal(name, "agent-skills:gpu-watch"); panels.push(data); } },
      registerCommand: (name, def) => commands.set(name, def),
      registerTool: (def) => tools.set(def.name, def),
      on: (event, handler) => (handlers[event] = handler),
      sendUserMessage: (text, options) => sent.push({ text, options }),
      appendEntry: () => {},
    };
    piMod.default(pi, { runners });

    const makeCtx = (mode = "tui", sessionId = "pi-gpu-1") => ({
      mode,
      sessionManager: { getSessionId: () => sessionId },
      ui: {
        notify: (text, level) => notices.push({ text, level }),
        setStatus: (key, val) => { assert.equal(key, "gpu-watch"); status = val; },
      },
    });

    const tool = tools.get("gpu_watch");
    const cmd = commands.get("gpu-watch");
    assert.ok(tool && cmd, "应注册 gpu_watch 工具与 /gpu-watch 命令");

    const startRes = await tool.execute("g1", { action: "start", target: "local", interval: "10m" }, undefined, undefined, makeCtx());
    assert.match(startRes.content[0].text, /已开启空卡监测[\s\S]*local 0\/1空/);
    assert.match(String(status), /^GPU 0空 \d{2}:\d{2}$/);
    assert.match(panels.at(-1).title, /运行中/);

    // 模拟 Pi 重载/重启：shutdown 清状态栏，但保留落盘；session_start 自动恢复并检测到新空卡
    handlers.session_shutdown({}, makeCtx());
    assert.equal(status, undefined);
    hostPhase = 1;
    // 把 lastRunAt 拨回过去，模拟停机期间超过一个周期
    const stateFile = join(process.env.AGENT_SKILLS_STATE_DIR, "gpu-watch.json");
    const raw = JSON.parse((await import("node:fs")).readFileSync(stateFile, "utf8"));
    raw.watches["pi:pi-gpu-1"].lastRunAt = Date.now() - 20 * 60_000;
    writeFileSync(stateFile, JSON.stringify(raw, null, 2));

    handlers.session_start({}, makeCtx());
    await delay(50);
    assert.equal(sent.length, 1, "重启恢复后发现新空卡应 followUp 唤醒");
    assert.match(sent[0].text, /local GPU 0（空闲 79\.9 GiB）/);
    assert.deepEqual(sent[0].options, { deliverAs: "followUp" });

    // RPC 模式命令回执不弹 notify、不触碰 TUI status
    const rpcNotices = notices.length;
    await cmd.handler("status", makeCtx("rpc"));
    assert.equal(notices.length, rpcNotices);
    assert.match(sent.at(-1).text, /^\[\/gpu-watch 回执 [a-z0-9]+\]/);

    // 直接切到无监测会话时清除状态栏，不得残留原会话状态
    handlers.session_start({}, makeCtx("tui", "pi-gpu-empty"));
    assert.equal(status, undefined, "切到无监测会话时应清除状态栏");

    // 切回有监测会话后人类 /gpu-watch off 关闭
    handlers.session_start({}, makeCtx("tui", "pi-gpu-1"));
    await cmd.handler("off", makeCtx("tui", "pi-gpu-1"));
    assert.match(notices.at(-1).text, /已关闭/);
    assert.equal(status, undefined);
    handlers.session_shutdown({}, makeCtx());
  }

  // 4. OpenCode V2：automation 持久化 + 重启对账 + TUI 侧栏/命令 + 内存回退显式标出
  {
    const tools = new Map();
    const store = new Map();
    let seq = 0;
    let rpcHandler;
    let changedCb;
    let snapshot;
    let slash;
    let enter;
    let toastMsg = "";
    const input = { plainText: "", getClipboardText: () => "", setText(v) { this.plainText = v; } };

    const runners = {
      nvidia: async () => makeNvidiaOut([[0, "GPU-oc", 50000, 31920, 81920, 90]]),
    };
    const makeAuto = () => ({
      async create(payload) {
        const id = `aut_gpu_${++seq}`;
        const item = { id, ...payload, status: "active", nextDueAt: Date.now() + 600_000 };
        store.set(id, item);
        return item;
      },
      async list({ sessionID }) {
        return [...store.values()].filter((x) => x.sessionID === sessionID);
      },
      async delete({ automationID }) {
        store.delete(automationID);
      },
    });

    const stopServer = await ocGpuWatch.setup({
      location: { directory: tmp },
      rpc: { register(_def, h) { rpcHandler = h; return { events: { async emit(_, data) { changedCb?.({ data }); } }, dispose() {} }; } },
      tool: { transform(fn) { fn({ add(t) { tools.set(t.name, t); } }); return { dispose() {} }; } },
      session: { async prompt() {} },
      experimental: { automation: makeAuto() },
    }, { runners });

    const sessionID = "ses_oc_gpu";
    const stopCli = ocGpuWatchCli.setup({
      client: { rpc: () => ({ ...rpcHandler, events: { on(_, fn) { changedCb = fn; return () => {}; } } }) },
      data: { session: { get() {} } },
      renderer: { currentFocusedRenderable: input },
      keymap: {
        layer(fn) {
          const cmds = fn().commands;
          slash = cmds.find((c) => c.slash?.name === "gpu-watch").run;
          enter = cmds.find((c) => c.bind === "enter").run;
        },
      },
      ui: {
        router: { current: () => ({ type: "session", sessionID }) },
        toast: { show({ message }) { toastMsg = message; } },
      },
    }, (read) => { snapshot = read; return { changed() {}, dispose() {} }; });

    try {
      const def = tools.get("gpu_watch");
      assert.deepEqual(def.options, { codemode: false });
      assert.equal((await snapshot(sessionID)).text, "");

      const startRes = await def.execute({ action: "start", target: "local", interval: "10m" }, { sessionID });
      assert.equal(startRes.metadata.backend, "automation");
      assert.ok(startRes.metadata.automationID);
      assert.equal(store.size, 1);

      // OpenCode automation 最短间隔校验：拒绝 < 1m（如 30s），不透传非法值给 auto.create
      await assert.rejects(
        def.execute({ action: "start", target: "local", interval: "30s" }, { sessionID }),
        /最短间隔为 1m/,
      );

      // 编译版 Bun 二进制下 buildRunnerCommand 必须前缀 BUN_BE_BUN=1 并透传 OPENCODE_BIN
      const compiledCmd = buildRunnerCommand({
        runner: "/tmp/gpu-watch-runner.mjs",
        sessionID: "ses_1",
        execPath: "/opt/bin/opencode",
        compiledBun: true,
      });
      assert.match(compiledCmd, /^BUN_BE_BUN=1 OPENCODE_BIN='\/opt\/bin\/opencode' '\/opt\/bin\/opencode' '\/tmp\/gpu-watch-runner\.mjs' tick/);

      const sb = await snapshot(sessionID);
      assert.match(sb.text, /GPU Watch · 运行中[\s\S]*local · 每 10m[\s\S]*local 0\/1空/);
      assert.ok(typeof sb.nativeDue === "number");

      // 普通句子不应被 Enter 拦截
      input.plainText = "please check gpu-watch later";
      assert.equal(enter(), false);

      // /gpu-watch off 关闭并删除 automation
      slash("off");
      await delay(20);
      assert.match(toastMsg, /已关闭/);
      assert.equal(store.size, 0);
    } finally {
      stopCli();
      await stopServer();
    }

    // 禁用 automation 时退回内存态并显式提示；模拟服务重启后 watchSnapshot 正确对账为非活跃
    const memTools = new Map();
    const stopMem = await ocGpuWatch.setup({
      location: { directory: tmp },
      tool: { transform(fn) { fn({ add(t) { memTools.set(t.name, t); } }); return { dispose() {} }; } },
      session: { async prompt() {} },
    }, { runners });
    try {
      const res = await memTools.get("gpu_watch").execute({ action: "start", target: "local", interval: "10m" }, { sessionID: "ses_mem" });
      assert.equal(res.metadata.backend, "memory");
      assert.match(res.content, /内存态·重启不保留/);
      const view = formatSidebar({ active: true, backend: "memory", label: "local", intervalMs: 600_000 });
      assert.match(view.title, /内存态/);
      assert.ok(view.rows.some((r) => r.includes("重启不保留")));

      // 模拟重启后 memoryTimers 为空：watchSnapshot 必须对账为 active=false 且默认隐藏侧栏
      const afterRestart = await watchSnapshot({ auto: undefined, sessionID: "ses_mem", memoryTimers: new Map() });
      assert.equal(afterRestart.record.active, false);
      assert.match(afterRestart.record.lastAction, /服务重启后已停止/);
      assert.equal(afterRestart.view, null);

      // 状态文件缺失但存在 memoryTimers 时不抛异常
      const missingRecordSnap = await watchSnapshot({
        auto: undefined,
        sessionID: "ses_missing_state",
        memoryTimers: new Map([["ses_missing_state", { nextDueAt: Date.now() + 60_000 }]]),
      });
      assert.equal(missingRecordSnap.record.active, true);
      assert.equal(missingRecordSnap.record.label, "local");

      await memTools.get("gpu_watch").execute({ action: "stop" }, { sessionID: "ses_mem" });
    } finally {
      await stopMem();
    }
  }

  console.log("PASS gpu-watch: core, custom probe, Pi persistence, and OpenCode automation/sidebar");
} finally {
  if (prevData === undefined) delete process.env.AGENT_SKILLS_DATA_DIR;
  else process.env.AGENT_SKILLS_DATA_DIR = prevData;
  if (prevState === undefined) delete process.env.AGENT_SKILLS_STATE_DIR;
  else process.env.AGENT_SKILLS_STATE_DIR = prevState;
  if (prevStateFile === undefined) delete process.env.GPU_WATCH_STATE;
  else process.env.GPU_WATCH_STATE = prevStateFile;
  if (prevConfigFile === undefined) delete process.env.GPU_WATCH_CONFIG;
  else process.env.GPU_WATCH_CONFIG = prevConfigFile;
  rmSync(tmp, { recursive: true, force: true });
}
