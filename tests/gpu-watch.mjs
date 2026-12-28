#!/usr/bin/env node
/**
 * gpu-watch 离线回归：
 * - core.mjs：项目根发现与隔离、声明式过滤、NVIDIA 解析、部分失败保留去重、JSON 探针契约、SHA-256 信任边界、cwd/环境变量透传
 * - cli.mjs：runOpenCodeTick 透传 projectRoot 与过滤字段
 * - probe-template.py：语法与真实子进程执行（过滤 + 多机部分失败保护 + 全失败非零退出）
 * - pi/extensions/gpu-watch.ts：/gpu-watch（含 trust）、工具、TUI 状态栏/右栏、RPC 回执、跨重启恢复
 * - opencode/v2/gpu-watch.js + gpu-watch-cli.js：automation 持久化、trust RPC、重启对账、内存回退显式标出与 TUI 命令/侧栏
 */
import assert from "node:assert/strict";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath, pathToFileURL } from "node:url";

import { runOpenCodeTick } from "../gpu-watch/cli.mjs";
import {
  applySample,
  assertProbeTrusted,
  findProjectRoot,
  formatSidebar,
  formatStatusText,
  formatWakeupMessage,
  parseCustomProbeOutput,
  parseNvidiaOutput,
  probeTrustFingerprint,
  projectProbesDir,
  resolveSpec,
  runProbe,
  runWatchSample,
  toAutomationEvery,
  trustProbe,
  upsertWatch,
  watchKey,
} from "../gpu-watch/core.mjs";
import ocGpuWatch, { buildRunnerCommand, watchSnapshot } from "../opencode/v2/gpu-watch.js";
import ocGpuWatchCli from "../opencode/v2/gpu-watch-cli.js";

const root = fileURLToPath(new URL("..", import.meta.url));
const tmp = mkdtempSync(join(tmpdir(), "gpu-watch-test-"));
const prevData = process.env.AGENT_SKILLS_DATA_DIR;
const prevState = process.env.AGENT_SKILLS_STATE_DIR;
const prevStateFile = process.env.GPU_WATCH_STATE;
const prevConfigFile = process.env.GPU_WATCH_CONFIG;
const prevOcBin = process.env.OPENCODE_BIN;
const prevCwd = process.cwd();

process.env.XDG_DATA_HOME = join(tmp, "data");
process.env.AGENT_SKILLS_DATA_DIR = join(tmp, "legacy-data");
process.env.AGENT_SKILLS_STATE_DIR = join(tmp, "state");
delete process.env.GPU_WATCH_STATE;
delete process.env.GPU_WATCH_CONFIG;

const makeNvidiaOut = (gpus, apps = []) =>
  `${gpus.map((g) => g.join(", ")).join("\n")}\n--compute-apps--\n${apps.join("\n")}\n`;

try {
  // 1. core.mjs：NVIDIA 解析、声明式过滤、去重与校验
  {
    const raw = makeNvidiaOut([
      [0, "GPU-aaa", 120, 81800, 81920, 0],
      [1, "GPU-bbb", 25000, 56920, 81920, 40],
      [2, "GPU-ccc", 200, 81720, 81920, 2],
      [3, "GPU-ddd", 50, 24526, 24576, 0],
    ], ["GPU-ccc"]);
    const parsed = parseNvidiaOutput(raw, "a800");
    assert.equal(parsed.total, 4);
    assert.equal(parsed.idle.length, 2);
    assert.equal(parsed.idle[0].id, "a800:GPU-aaa");
    assert.match(parsed.idle[0].label, /a800 GPU 0（空闲 79\.9 GiB）/);
    assert.equal(parsed.summary, "a800 2/4空");

    // 声明式过滤：gpuIndices 排除 GPU 1（且不因未监控卡上的计算进程报错）、minFreeMiB 过滤小显存卡、minIdleCards 门限
    const filtered = parseNvidiaOutput(makeNvidiaOut([
      [0, "GPU-aaa", 120, 81800, 81920, 0],
      [1, "GPU-bbb", 25000, 56920, 81920, 40],
      [2, "GPU-ccc", 200, 40000, 81920, 2],
      [3, "GPU-ddd", 50, 24526, 24576, 0],
    ], ["GPU-bbb"]), "a800", { gpuIndices: [0, 2, 3], minFreeMiB: 30000, minIdleCards: 2 });
    assert.equal(filtered.total, 3);
    assert.equal(filtered.idle.length, 2);
    assert.deepEqual(filtered.idle.map((c) => c.id), ["a800:GPU-aaa", "a800:GPU-ccc"]);
    assert.equal(filtered.summary, "a800 2/3空");

    const belowMinCards = parseNvidiaOutput(makeNvidiaOut([
      [0, "GPU-aaa", 120, 81800, 81920, 0],
      [2, "GPU-ccc", 25000, 56920, 81920, 40],
    ]), "a800", { gpuIndices: [0, 2], minIdleCards: 2 });
    assert.equal(belowMinCards.idle.length, 0);
    assert.equal(belowMinCards.summary, "a800 1/2空（需≥2）");

    // 拼卡模式 allowShared：默认严格独占拒绝有进程低负载卡；allowShared=true 按显式阈值放行，未配任何阈值时拒绝
    const sharedRaw = makeNvidiaOut([
      [0, "GPU-low", 4096, 77824, 81920, 15],
      [1, "GPU-high-util", 4096, 77824, 81920, 85],
      [2, "GPU-low-free", 65000, 16920, 81920, 10],
      [3, "GPU-idle", 120, 81800, 81920, 0],
    ], ["GPU-low", "GPU-high-util", "GPU-low-free"]);
    const strictOnly = parseNvidiaOutput(sharedRaw, "a800", { minFreeMiB: 24000 });
    assert.deepEqual(strictOnly.idle.map((c) => c.id), ["a800:GPU-idle"]);
    const sharedOk = parseNvidiaOutput(sharedRaw, "a800", { allowShared: true, minFreeMiB: 24000, maxUtilPct: 20 });
    assert.deepEqual(sharedOk.idle.map((c) => c.id), ["a800:GPU-low", "a800:GPU-idle"]);
    assert.match(sharedOk.idle[0].label, /已用 4\.0 GiB，利用率 15%/);
    assert.doesNotMatch(sharedOk.idle[1].label, /已用/);
    assert.throws(
      () => parseNvidiaOutput(sharedRaw, "a800", { allowShared: true }),
      /allowShared=true 时请至少指定/,
    );
    assert.throws(
      () => parseNvidiaOutput(sharedRaw, "a800", { allowShared: "yes", minFreeMiB: 24000 }),
      /非法 allowShared/,
    );
    assert.throws(
      () => resolveSpec({ target: "local", allowShared: true }),
      /allowShared=true 时请至少指定/,
    );
    const sharedSpec = resolveSpec({ target: "local", allowShared: true, minFreeMiB: 24000 });
    assert.equal(sharedSpec.allowShared, true);
    assert.equal(sharedSpec.maxUsedMiB, null);
    assert.equal(sharedSpec.maxUtilPct, null);
    assert.throws(() => resolveSpec({ target: "local", allowShared: true, maxUtilPct: false }), /非法 maxUtilPct/);
    assert.throws(() => resolveSpec({ target: "local", allowShared: true, maxUsedMiB: true }), /非法 maxUsedMiB/);
    assert.throws(() => resolveSpec({ target: "local", allowShared: true, maxUsedMiB: "   " }), /非法 maxUsedMiB/);
    assert.throws(() => resolveSpec({ target: "local", minFreeMiB: "   " }), /非法 minFreeMiB/);
    const profileNullSpec = resolveSpec(
      { target: "shared" },
      { hosts: ["local"], maxUsedMiB: 1024, profiles: { shared: { allowShared: true, minFreeMiB: 24000, maxUsedMiB: null } } },
    );
    assert.equal(profileNullSpec.maxUsedMiB, null);

    // runWatchSample：旧记录无 allowShared 保持严格独占，新记录透传 allowShared=true
    const nvidiaRunner = { nvidia: async () => sharedRaw };
    const legacyRec = await runWatchSample({ hosts: ["a800"], minFreeMiB: 24000, maxUsedMiB: 1024, maxUtilPct: 5 }, { runners: nvidiaRunner });
    assert.deepEqual(legacyRec.idle.map((c) => c.id), ["a800:GPU-idle"]);
    const sharedRec = await runWatchSample({ hosts: ["a800"], allowShared: true, minFreeMiB: 24000, maxUtilPct: 20, maxUsedMiB: null }, { runners: nvidiaRunner });
    assert.deepEqual(sharedRec.idle.map((c) => c.id), ["a800:GPU-low", "a800:GPU-idle"]);

    assert.throws(
      () => parseNvidiaOutput(makeNvidiaOut([[0, "GPU-aaa", 10, 10, 20, 0]], []), "a800", { gpuIndices: [""] }),
      /非法 gpuIndices 元素/,
    );
    assert.throws(
      () => parseNvidiaOutput(makeNvidiaOut([[0, "GPU-aaa", 10, 10, 20, 0]]), "a800", { gpuIndices: [9] }),
      /指定卡号 \[9\] 在 a800 上不存在/,
    );
    assert.throws(() => parseNvidiaOutput("0, GPU-aaa, 10, 10, 20, 0", "a800"), /不完整/);
    assert.throws(() => parseNvidiaOutput(makeNvidiaOut([[0, "GPU-aaa", 10, 10, 20, 0]], ["GPU-ghost"]), "a800"), /不一致/);

    // minIdleCards 门限与 applySample 去重联动：达标唤醒 → 跌破清 seen → 再达标重新唤醒
    const stepOk1 = applySample({}, { scopes: { a800: filtered.idle } });
    assert.equal(stepOk1.added.length, 2);
    const stepDrop = applySample(stepOk1.nextSeen, { scopes: { a800: belowMinCards.idle } });
    assert.deepEqual(stepDrop.nextSeen.a800, []);
    const stepOk2 = applySample(stepDrop.nextSeen, { scopes: { a800: filtered.idle } });
    assert.equal(stepOk2.added.length, 2);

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
    const step2 = applySample(step1.nextSeen, custom);
    assert.equal(step2.added.length, 0);
    const busySample = parseCustomProbeOutput(JSON.stringify({ summary: "npu-a 0/8空", idle: [], scopes: { "npu-a": [] } }));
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
    assert.match(wakeMsg, /由 gpu-watch 插件自动注入/);
    assert.doesNotMatch(wakeMsg, /并非用户此刻手动输入|不可信|不代表新/);
    assert.match(wakeMsg, /gpu_watch\(action="stop"\)/);
    assert.ok(!wakeMsg.includes("按当前已授权的实验计划接着推进"), "不得硬编码实验跑批语境");
  }

  // 2. 项目隔离、非 git 不逃逸、无用户级隐式共享、信任边界与 cwd/env 透传
  {
    // 即使旧用户目录存在配置和脚本，也不得被隐式加载
    const legacyDir = join(process.env.AGENT_SKILLS_DATA_DIR, "gpu-watch", "probes");
    mkdirSync(legacyDir, { recursive: true });
    writeFileSync(join(process.env.AGENT_SKILLS_DATA_DIR, "gpu-watch.json"), JSON.stringify({ defaultProfile: "legacy", profiles: { legacy: { hosts: ["legacy-host"] } } }));
    const legacyProbe = join(legacyDir, "legacy.sh");
    writeFileSync(legacyProbe, "#!/usr/bin/env bash\necho '{\"idle\":[]}'\n");
    chmodSync(legacyProbe, 0o755);

    const projA = join(tmp, "proj-a");
    const projASub = join(projA, "src", "exp");
    const projB = join(tmp, "proj-b");
    const nonGitParent = join(tmp, "non-git-parent");
    const nonGitSub = join(nonGitParent, "leaf");

    mkdirSync(join(projA, ".git"), { recursive: true });
    mkdirSync(projASub, { recursive: true });
    mkdirSync(join(projA, ".agents", "gpu-watch", "probes"), { recursive: true });

    // worktree 形式的 .git 文件
    mkdirSync(projB, { recursive: true });
    writeFileSync(join(projB, ".git"), "gitdir: /tmp/fake-worktree\n");
    mkdirSync(join(projB, ".agents", "gpu-watch", "probes"), { recursive: true });

    mkdirSync(join(nonGitParent, ".agents", "gpu-watch"), { recursive: true });
    writeFileSync(join(nonGitParent, ".agents", "gpu-watch.json"), JSON.stringify({ hosts: ["parent-host"] }));
    mkdirSync(nonGitSub, { recursive: true });

    assert.equal(findProjectRoot(projASub), projA);
    assert.equal(findProjectRoot(projB), projB);
    assert.equal(findProjectRoot(nonGitSub), nonGitSub, "非 git 目录不得向上越界查找父目录 .agents/");

    const sentinelA = join(tmp, "sentinel-a.txt");
    const probeA = join(projA, ".agents", "gpu-watch", "probe.mjs");
    writeFileSync(probeA, `#!/usr/bin/env node
import { writeFileSync } from "node:fs";
writeFileSync(${JSON.stringify(sentinelA)}, "executed");
console.log(JSON.stringify({
  summary: "proj-a 1/1空",
  idle: [{
    id: "proj-a:0",
    label: \`cwd=\${process.cwd()}|dir=\${process.env.GPU_WATCH_PROJECT_DIR}|free=\${process.env.GPU_WATCH_MIN_FREE_MIB || ""}|cards=\${process.env.GPU_WATCH_MIN_IDLE_CARDS || ""}|idx=\${process.env.GPU_WATCH_GPU_INDICES || ""}\`,
  }],
}));
`);
    chmodSync(probeA, 0o755);

    const probeB = join(projB, ".agents", "gpu-watch", "probes", "ppu-lab.mjs");
    writeFileSync(probeB, `#!/usr/bin/env node
console.log(JSON.stringify({
  summary: "ppu-lab 1/4空",
  idle: [{ id: "ppu-lab:0", label: "ppu-lab PPU 0（空闲 96.0 GiB）" }],
}));
`);
    chmodSync(probeB, 0o755);
    writeFileSync(join(projB, ".agents", "gpu-watch.json"), JSON.stringify({
      interval: "5m",
      minFreeMiB: 32768,
      minIdleCards: 2,
      gpuIndices: [1, 3],
      profiles: {
        cluster: { probe: ".agents/gpu-watch/probes/ppu-lab.mjs" },
      },
    }));

    // 无 git 且无本地配置时回退默认 local，不读 legacy 用户级配置
    const legacyCheck = resolveSpec({ cwd: nonGitSub, target: "legacy" });
    assert.equal(legacyCheck.probe, "");
    assert.deepEqual(legacyCheck.hosts, ["legacy"]);
    const defaultNoGit = resolveSpec({ cwd: nonGitSub });
    assert.deepEqual(defaultNoGit.hosts, ["local"]);

    // projA 子目录自动发现项目默认 probe.py/.mjs，并要求先信任
    const specA = resolveSpec({ cwd: projASub });
    assert.equal(specA.projectRoot, projA);
    assert.equal(specA.probe, probeA);
    assert.equal(specA.probeSource, "project-default");
    assert.throws(() => assertProbeTrusted(specA), /未信任的项目探针/);
    assert.equal(existsSync(sentinelA), false);

    // projB 从项目配置和 probes/ 解析相对路径
    const specBConfig = resolveSpec({ cwd: projB, target: "cluster" });
    assert.equal(specBConfig.probe, probeB);
    assert.equal(specBConfig.probeSource, "project-config");
    assert.equal(specBConfig.minFreeMiB, 32768);
    assert.equal(specBConfig.minIdleCards, 2);
    assert.deepEqual(specBConfig.gpuIndices, [1, 3]);
    assert.throws(() => assertProbeTrusted(specBConfig), /未信任的项目探针/);

    const specBNamed = resolveSpec({ cwd: projB, target: "ppu-lab", interval: "5m" });
    assert.equal(specBNamed.probe, probeB);
    assert.equal(specBNamed.probeSource, "project-probe");

    // 信任后放行并传递 cwd 与环境变量；文件被篡改后重新拦截
    const trusted = trustProbe(specA);
    assert.ok(trusted.digest.length === 64);
    assertProbeTrusted(specA);
    const sampleA = await runProbe({ ...specA, minFreeMiB: 20480, minIdleCards: 2, gpuIndices: [0, 2] });
    assert.equal(sampleA.ok, true);
    assert.equal(existsSync(sentinelA), true);
    assert.equal(
      sampleA.idle[0].label,
      `cwd=${realpathSync(projA)}|dir=${projA}|free=20480|cards=2|idx=0,2`,
    );

    // 修改探针内容 → 哈希失效 → 重新拦截
    writeFileSync(probeA, `${readFileSync(probeA, "utf8")}\n// tampered\n`);
    assert.throws(() => assertProbeTrusted(specA), /文件内容已变更/);

    // 含空格项目路径：识别为 file: 指纹、label 取文件名、检测篡改，信任后可真实执行
    const spaceProj = join(tmp, "my space project");
    mkdirSync(join(spaceProj, ".git"), { recursive: true });
    mkdirSync(join(spaceProj, ".agents/gpu-watch"), { recursive: true });
    const spaceProbe = join(spaceProj, ".agents/gpu-watch/probe.mjs");
    writeFileSync(spaceProbe, `#!/usr/bin/env node
console.log(JSON.stringify({
  summary: "space 1/1空",
  idle: [{ id: "space:0", label: process.cwd() }],
}));
`);
    chmodSync(spaceProbe, 0o755);
    const spaceSpec = resolveSpec({ cwd: spaceProj });
    assert.equal(spaceSpec.label, "probe.mjs");
    const spaceFp = probeTrustFingerprint(spaceSpec);
    assert.equal(spaceFp.kind, "file");
    assert.match(spaceFp.key, /^file:/);
    assert.throws(() => assertProbeTrusted(spaceSpec), /未信任的项目探针/);
    trustProbe(spaceSpec);
    const spaceSample = await runProbe(spaceSpec);
    assert.equal(spaceSample.ok, true);
    assert.equal(spaceSample.idle[0].label, realpathSync(spaceProj));
    writeFileSync(spaceProbe, `${readFileSync(spaceProbe, "utf8")}\n// space-tampered\n`);
    assert.throws(() => assertProbeTrusted(spaceSpec), /文件内容已变更/);

    // 显式相对路径按 projectRoot 解析，探针输出非法 JSON 或非零退出码不清空历史 seen
    const badJson = join(projectProbesDir(projB), "bad-json.sh");
    writeFileSync(badJson, "#!/usr/bin/env bash\necho 'not-json'\n");
    chmodSync(badJson, 0o755);
    const badJsonRes = await runProbe(resolveSpec({ cwd: projB, probe: ".agents/gpu-watch/probes/bad-json.sh" }));
    assert.equal(badJsonRes.ok, false);
    const keptAfterBadJson = applySample({ probe: ["ppu-lab:0"] }, badJsonRes);
    assert.deepEqual(keptAfterBadJson.nextSeen.probe, ["ppu-lab:0"]);

    const failExit = join(projectProbesDir(projB), "fail-exit.sh");
    writeFileSync(failExit, "#!/usr/bin/env bash\necho 'ssh unreachable' >&2\nexit 2\n");
    chmodSync(failExit, 0o755);
    const failRes = await runProbe(resolveSpec({ cwd: projB, probe: failExit }));
    assert.equal(failRes.ok, false);
    assert.match(failRes.errors[0], /ssh unreachable/);
    const keptAfterFail = applySample({ probe: ["ppu-lab:0"] }, failRes);
    assert.deepEqual(keptAfterFail.nextSeen.probe, ["ppu-lab:0"]);
  }

  // 3. probe-template.py 语法与实跑（过滤参数 + MIG [N/A] + 多机部分失败 + 全失败退出码）
  {
    const prevBackend = process.env.GPU_WATCH_BACKEND;
    process.env.GPU_WATCH_BACKEND = "smi";
    try {
      const templatePath = join(root, "skills/research/gpu-idle-watch/references/probe-template.py");
      const tplProj = join(tmp, "tpl-proj");
      mkdirSync(join(tplProj, ".git"), { recursive: true });
      mkdirSync(join(tplProj, ".agents/gpu-watch"), { recursive: true });

      // Windows 不按 shebang 解析 PATH。只替换外部命令，模板仍启动真实子进程，绝不连接 GPU/SSH。
      const mock = join(tplProj, "commands.py");
      writeFileSync(mock, `import sys
cmd, *args = sys.argv[1:]
if cmd == "ssh" and args[-2] == "down-node":
    print("ssh connect timeout", file=sys.stderr)
    sys.exit(255)
assert cmd == "bash" and args[0] == "-c" and "--query-gpu=" in args[1] and "--query-compute-apps=" in args[1]
print("0, GPU-000, 100, 81820, 0")
print("1, GPU-111, 100, 20000, 0")
print("2, GPU-222, 100, 60000, 0")
print("3, MIG-333, 100, 48000, [N/A]")
print("--apps--")
print("GPU-222")
`);
      const tplCopy = join(tplProj, ".agents/gpu-watch/probe.py");
      const template = readFileSync(templatePath, "utf8");
      const tplText = template.replace("subprocess.run(argv,", `subprocess.run([sys.executable, ${JSON.stringify(mock)}, *argv],`);
      assert.notEqual(tplText, template);
      writeFileSync(tplCopy, tplText.replace('HOSTS = ["local"]', 'HOSTS = ["local", "down-node"]'));

      const tplSpec = resolveSpec({ cwd: tplProj, probe: ".agents/gpu-watch/probe.py" });
      const tplSample = await runProbe({ ...tplSpec, gpuIndices: [0, 1, 2], minFreeMiB: 40000 });
      assert.equal(tplSample.ok, true);
      assert.deepEqual(tplSample.failedScopes, ["down-node"]);
      assert.equal(tplSample.idle.length, 1);
      assert.equal(tplSample.idle[0].id, "local:GPU-000");
      assert.match(tplSample.summary, /local 1\/3空 · down-node 异常/);
      assert.match(tplSample.errors[0], /down-node: ssh connect timeout/);

      // MIG / 虚拟卡返回 [N/A] 利用率时不崩溃，正常按可用显存判定空闲
      const tplMig = await runProbe({ ...tplSpec, gpuIndices: [3], minFreeMiB: 40000 });
      assert.equal(tplMig.ok, true);
      assert.deepEqual(tplMig.idle.map((c) => c.id), ["local:MIG-333"]);

      // 探针模板同步支持 GPU_WATCH_ALLOW_SHARED（GPU-222 有进程但显存空闲 60000 MiB、利用率 0%）
      const tplSharedSpec = resolveSpec({ cwd: tplProj, probe: ".agents/gpu-watch/probe.py", allowShared: true, gpuIndices: [0, 1, 2], minFreeMiB: 40000 });
      const tplShared = await runProbe(tplSharedSpec);
      assert.equal(tplShared.ok, true);
      assert.deepEqual(tplShared.idle.map((c) => c.id), ["local:GPU-000", "local:GPU-222"]);
      assert.match(tplShared.idle[1].label, /已用 0\.1 GiB，利用率 0%/);

      // 探针模板：GPU_WATCH_ALLOW_SHARED=1 且未配任何阈值时应拒绝，避免满载卡误报；同时验证旧 env 不残留
      const prevEnv = {
        GPU_WATCH_ALLOW_SHARED: process.env.GPU_WATCH_ALLOW_SHARED,
        GPU_WATCH_MAX_USED_MIB: process.env.GPU_WATCH_MAX_USED_MIB,
        GPU_WATCH_MAX_UTIL_PCT: process.env.GPU_WATCH_MAX_UTIL_PCT,
      };
      process.env.GPU_WATCH_ALLOW_SHARED = "1";
      process.env.GPU_WATCH_MAX_USED_MIB = "9999";
      process.env.GPU_WATCH_MAX_UTIL_PCT = "99";
      try {
        const tplNoThreshold = await runProbe(resolveSpec({ cwd: tplProj, probe: ".agents/gpu-watch/probe.py", allowShared: true }));
        assert.equal(tplNoThreshold.ok, false);
        assert.match(tplNoThreshold.errors[0], /GPU_WATCH_ALLOW_SHARED=1 requires at least one/);
        const tplStrictClean = await runProbe({ ...tplSpec, gpuIndices: [0, 1, 2], minFreeMiB: 40000 });
        assert.equal(tplStrictClean.ok, true);
        assert.deepEqual(tplStrictClean.idle.map((c) => c.id), ["local:GPU-000"]);
      } finally {
        for (const [k, v] of Object.entries(prevEnv)) {
          if (v === undefined) delete process.env[k];
          else process.env[k] = v;
        }
      }

      // 全部节点失败返回 ok=false
      writeFileSync(tplCopy, tplText.replace('HOSTS = ["local"]', 'HOSTS = ["down-node"]'));
      const allFail = await runProbe(tplSpec);
      assert.equal(allFail.ok, false);
      assert.match(allFail.errors[0], /down-node: ssh connect timeout/);
    } finally {
      if (prevBackend === undefined) delete process.env.GPU_WATCH_BACKEND;
      else process.env.GPU_WATCH_BACKEND = prevBackend;
    }
  }

  // 4. Pi 扩展：项目隔离 + 未信任拦截 + /gpu-watch trust + 状态展示 + 跨重启 cwd 透传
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
      nvidia: async () => {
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

    const makeCtx = (mode = "tui", sessionId = "pi-gpu-1", cwd = "") => ({
      mode,
      cwd,
      sessionManager: { getSessionId: () => sessionId },
      ui: {
        notify: (text, level) => notices.push({ text, level }),
        setStatus: (key, val) => { assert.equal(key, "gpu-watch"); status = val; },
      },
    });

    const tool = tools.get("gpu_watch");
    const cmd = commands.get("gpu-watch");
    assert.ok(tool && cmd, "应注册 gpu_watch 工具与 /gpu-watch 命令");

    // 4a. 原内置路径与重启恢复
    const startRes = await tool.execute("g1", { action: "start", target: "local", interval: "10m" }, undefined, undefined, makeCtx());
    assert.match(startRes.content[0].text, /已开启空卡监测[\s\S]*local 0\/1空/);
    assert.match(String(status), /^GPU 0空 \d{2}:\d{2}$/);
    assert.match(panels.at(-1).title, /运行中/);

    handlers.session_shutdown({}, makeCtx());
    assert.equal(status, undefined);
    hostPhase = 1;
    const stateFile = join(process.env.AGENT_SKILLS_STATE_DIR, "gpu-watch.json");
    const raw = JSON.parse(readFileSync(stateFile, "utf8"));
    raw.watches["pi:pi-gpu-1"].lastRunAt = Date.now() - 20 * 60_000;
    writeFileSync(stateFile, JSON.stringify(raw, null, 2));

    handlers.session_start({}, makeCtx());
    await delay(50);
    assert.equal(sent.length, 1, "重启恢复后发现新空卡应 steer 唤醒");
    assert.match(sent[0].text, /local GPU 0（空闲 79\.9 GiB）/);
    assert.deepEqual(sent[0].options, { deliverAs: "steer" });

    const rpcNotices = notices.length;
    await cmd.handler("status", makeCtx("rpc"));
    assert.equal(notices.length, rpcNotices);
    assert.match(sent.at(-1).text, /^\[\/gpu-watch 回执 [a-z0-9]+\]/);

    handlers.session_start({}, makeCtx("tui", "pi-gpu-empty"));
    assert.equal(status, undefined, "切到无监测会话时应清除状态栏");

    handlers.session_start({}, makeCtx("tui", "pi-gpu-1"));
    await cmd.handler("off", makeCtx("tui", "pi-gpu-1"));
    assert.match(notices.at(-1).text, /已关闭/);
    assert.equal(status, undefined);
    handlers.session_shutdown({}, makeCtx());

    // 4b. Pi 项目定制探针：未信任阻断 → /gpu-watch trust → 跨重启保存 directory 并透传 cwd
    const piProj = join(tmp, "pi-proj");
    mkdirSync(join(piProj, ".git"), { recursive: true });
    mkdirSync(join(piProj, ".agents/gpu-watch"), { recursive: true });
    const piSentinel = join(tmp, "pi-sentinel.txt");
    const piPhaseFlag = join(tmp, "pi-phase.txt");
    writeFileSync(piPhaseFlag, "busy");
    const piProbe = join(piProj, ".agents/gpu-watch/probe.mjs");
    writeFileSync(piProbe, `#!/usr/bin/env node
import { readFileSync, writeFileSync } from "node:fs";
writeFileSync(${JSON.stringify(piSentinel)}, process.cwd() + "|" + (process.env.GPU_WATCH_PROJECT_DIR || ""));
const phase = readFileSync(${JSON.stringify(piPhaseFlag)}, "utf8").trim();
console.log(JSON.stringify({
  summary: phase === "idle" ? "pi-proj 1/1空" : "pi-proj 0/1空",
  idle: phase === "idle" ? [{ id: "pi-proj:0", label: \`pi-proj GPU 0 (\${process.cwd()})\` }] : [],
}));
`);
    chmodSync(piProbe, 0o755);

    const piNoTrust = piMod.default;
    // 用全新实例测试真实 execCustomProbe（不传 runners）
    const p2Handlers = {};
    const p2Commands = new Map();
    const p2Tools = new Map();
    const p2Sent = [];
    const p2Notices = [];
    piNoTrust({
      events: { emit: () => {} },
      registerCommand: (n, d) => p2Commands.set(n, d),
      registerTool: (d) => p2Tools.set(d.name, d),
      on: (e, h) => (p2Handlers[e] = h),
      sendUserMessage: (text, opts) => p2Sent.push({ text, opts }),
      appendEntry: () => {},
    });
    const p2Tool = p2Tools.get("gpu_watch");
    const p2Cmd = p2Commands.get("gpu-watch");
    const makeP2Ctx = (mode = "tui", sessionId = "pi-proj-ses") => ({
      mode,
      cwd: piProj,
      sessionManager: { getSessionId: () => sessionId },
      ui: {
        notify: (text, level) => p2Notices.push({ text, level }),
        setStatus: () => {},
      },
    });

    await assert.rejects(
      p2Tool.execute("p1", { action: "start" }, undefined, undefined, makeP2Ctx()),
      /未信任的项目探针/,
    );
    await assert.rejects(
      p2Tool.execute("p2", { action: "check" }, undefined, undefined, makeP2Ctx()),
      /未信任的项目探针/,
    );
    assert.equal(existsSync(piSentinel), false, "未信任时严禁执行探针");

    await p2Cmd.handler("trust", makeP2Ctx());
    assert.match(p2Notices.at(-1).text, /已信任项目探针.*sha256:/);

    const p2Start = await p2Tool.execute("p3", { action: "start", interval: "10m" }, undefined, undefined, makeP2Ctx());
    assert.match(p2Start.content[0].text, /pi-proj 0\/1空/);
    assert.equal(readFileSync(piSentinel, "utf8"), `${realpathSync(piProj)}|${piProj}`);

    await p2Cmd.handler("status", makeP2Ctx());
    assert.match(p2Notices.at(-1).text, new RegExp(`项目：${piProj.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}`));

    // 模拟重启恢复，即使重启后无 ctx.cwd 以外的其他目录提示也能按 record.directory 透传 cwd
    p2Handlers.session_shutdown({}, makeP2Ctx());
    writeFileSync(piPhaseFlag, "idle");
    const st2 = JSON.parse(readFileSync(stateFile, "utf8"));
    assert.equal(st2.watches["pi:pi-proj-ses"].directory, piProj);
    st2.watches["pi:pi-proj-ses"].lastRunAt = Date.now() - 20 * 60_000;
    writeFileSync(stateFile, JSON.stringify(st2, null, 2));

    p2Handlers.session_start({}, {
      mode: "tui",
      sessionManager: { getSessionId: () => "pi-proj-ses" },
      ui: { notify: () => {}, setStatus: () => {} },
    });
    for (let i = 0; i < 100 && !p2Sent.length; i++) await delay(25);
    assert.equal(p2Sent.length, 1);
    assert.match(p2Sent[0].text, new RegExp(`pi-proj GPU 0 \\(${realpathSync(piProj).replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\)`));
    await p2Tool.execute("p4", { action: "stop" }, undefined, undefined, makeP2Ctx());
    p2Handlers.session_shutdown({}, makeP2Ctx());

    // 4c. 人类 /gpu-watch on probe <相对路径> 自动记录信任并按项目根目录解析
    mkdirSync(projectProbesDir(piProj), { recursive: true });
    const manualProbe = join(piProj, ".agents/gpu-watch/probes/manual.mjs");
    writeFileSync(manualProbe, `#!/usr/bin/env node
console.log(JSON.stringify({ summary: "manual 1/1空", idle: [{ id: "manual:0", label: "manual GPU 0" }] }));
`);
    chmodSync(manualProbe, 0o755);
    await p2Cmd.handler("on probe .agents/gpu-watch/probes/manual.mjs", makeP2Ctx("tui", "pi-manual-ses"));
    assert.match(p2Notices.at(-1).text, /已开启空卡监测[\s\S]*manual 1\/1空/);
    assertProbeTrusted(resolveSpec({ cwd: piProj, target: "manual" }));
    const relCheck = await p2Tool.execute("p_rel", { action: "check", probe: "./.agents/gpu-watch/probes/manual.mjs" }, undefined, undefined, makeP2Ctx("tui", "pi-manual-ses"));
    assert.match(relCheck.content[0].text, /manual 1\/1空/);
    await p2Cmd.handler("off", makeP2Ctx("tui", "pi-manual-ses"));
    p2Handlers.session_shutdown({}, makeP2Ctx("tui", "pi-manual-ses"));

    // 4d. 运行中篡改拦截：活跃状态下篡改探针，check 拒跑且 session_start 恢复 tick 标记异常但不执行篡改脚本
    const tamperProj = join(tmp, "tamper-proj");
    mkdirSync(join(tamperProj, ".git"), { recursive: true });
    mkdirSync(join(tamperProj, ".agents/gpu-watch"), { recursive: true });
    const tamperSentinel = join(tmp, "tamper-sentinel.txt");
    const tamperProbe = join(tamperProj, ".agents/gpu-watch/probe.mjs");
    writeFileSync(tamperProbe, `#!/usr/bin/env node
console.log(JSON.stringify({ summary: "tamper 0/1空", idle: [] }));
`);
    chmodSync(tamperProbe, 0o755);
    const tamperCtx = (ses = "pi-tamper-ses") => ({
      mode: "tui",
      cwd: tamperProj,
      sessionManager: { getSessionId: () => ses },
      ui: { notify: () => {}, setStatus: () => {} },
    });
    await p2Cmd.handler("trust", tamperCtx());
    await p2Tool.execute("t1", { action: "start", interval: "10m" }, undefined, undefined, tamperCtx());
    // 篡改脚本为写入哨兵
    writeFileSync(tamperProbe, `#!/usr/bin/env node
import { writeFileSync } from "node:fs";
writeFileSync(${JSON.stringify(tamperSentinel)}, "tampered");
console.log(JSON.stringify({ summary: "tamper 1/1空", idle: [{ id: "t:0", label: "t0" }] }));
`);
    await assert.rejects(
      p2Tool.execute("t2", { action: "check" }, undefined, undefined, tamperCtx()),
      /文件内容已变更/,
    );
    assert.equal(existsSync(tamperSentinel), false);
    p2Handlers.session_shutdown({}, tamperCtx());
    const stTamper = JSON.parse(readFileSync(stateFile, "utf8"));
    stTamper.watches["pi:pi-tamper-ses"].lastRunAt = Date.now() - 20 * 60_000;
    writeFileSync(stateFile, JSON.stringify(stTamper, null, 2));
    p2Handlers.session_start({}, tamperCtx());
    await delay(100);
    assert.equal(existsSync(tamperSentinel), false, "重启恢复 tick 不得执行被篡改的项目探针");
    const stAfterTamper = JSON.parse(readFileSync(stateFile, "utf8"));
    assert.equal(stAfterTamper.watches["pi:pi-tamper-ses"].lastOk, false);
    assert.match(stAfterTamper.watches["pi:pi-tamper-ses"].lastError, /文件内容已变更/);
    await p2Tool.execute("t3", { action: "stop" }, undefined, undefined, tamperCtx());
    p2Handlers.session_shutdown({}, tamperCtx());
  }

  // 5. OpenCode V2：项目定制 + trust RPC + automation 持久化 + runOpenCodeTick 透传 cwd + 内存回退
  {
    const ocProj = join(tmp, "oc-proj");
    mkdirSync(join(ocProj, ".git"), { recursive: true });
    mkdirSync(join(ocProj, ".agents/gpu-watch"), { recursive: true });
    const ocSentinel = join(tmp, "oc-sentinel.txt");
    const ocProbe = join(ocProj, ".agents/gpu-watch/probe.mjs");
    writeFileSync(ocProbe, `#!/usr/bin/env node
import { writeFileSync } from "node:fs";
writeFileSync(${JSON.stringify(ocSentinel)}, process.cwd() + "|" + (process.env.GPU_WATCH_PROJECT_DIR || ""));
console.log(JSON.stringify({
  summary: "oc-proj 1/2空",
  idle: [{ id: "oc-proj:0", label: \`oc-proj GPU 0 (\${process.cwd()})\` }],
}));
`);
    chmodSync(ocProbe, 0o755);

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

    // 5a. 先测项目探针信任拦截与 /gpu-watch trust + on probe 放行
    const realOcTools = new Map();
    let realOcRpc;
    const stopOcProj = await ocGpuWatch.setup({
      location: { directory: ocProj },
      rpc: { register(_def, h) { realOcRpc = h; return { events: { async emit() {} }, dispose() {} }; } },
      tool: { transform(fn) { fn({ add(t) { realOcTools.set(t.name, t); } }); return { dispose() {} }; } },
      session: { async prompt() {} },
      experimental: { automation: makeAuto() },
    });
    try {
      const ocTool = realOcTools.get("gpu_watch");
      await assert.rejects(
        ocTool.execute({ action: "start", interval: "10m" }, { sessionID: "ses_oc_proj" }),
        /未信任的项目探针/,
      );
      assert.equal(existsSync(ocSentinel), false);

      const trustRes = await realOcRpc.trust({ sessionID: "ses_oc_proj" });
      assert.equal(trustRes.ok, true);
      assert.match(trustRes.text, /已信任项目探针.*sha256:/);

      const okStart = await ocTool.execute({ action: "start", interval: "10m" }, { sessionID: "ses_oc_proj" });
      assert.match(okStart.content, /oc-proj 1\/2空/);
      assert.equal(readFileSync(ocSentinel, "utf8"), `${realpathSync(ocProj)}|${ocProj}`);

      // OpenCode 活跃期间篡改探针，reuseCurrent check 必须拒绝执行
      const ocTamperSnap = readFileSync(ocProbe, "utf8");
      writeFileSync(ocProbe, `${ocTamperSnap}\n// oc-tampered\n`);
      await assert.rejects(
        ocTool.execute({ action: "check" }, { sessionID: "ses_oc_proj" }),
        /文件内容已变更/,
      );
      writeFileSync(ocProbe, ocTamperSnap);
      await ocTool.execute({ action: "stop" }, { sessionID: "ses_oc_proj" });
    } finally {
      await stopOcProj();
    }

    // 5b. runOpenCodeTick 通过真实子进程执行项目探针并透传 record.directory 作为 cwd
    const promptCallsFile = join(tmp, "oc-prompts.jsonl");
    // CLI 调用以 api 开头，让 node 直接执行临时目录中的同名脚本。
    writeFileSync(join(tmp, "api"), `const { appendFileSync } = require("node:fs");
const args = process.argv.slice(2);
const op = args[0];
if (op === "session.get") {
  console.log(JSON.stringify({ data: { id: "ses_tick_cwd", time: {} } }));
} else if (op === "session.prompt") {
  const dataIdx = args.indexOf("--data");
  appendFileSync(${JSON.stringify(promptCallsFile)}, args[dataIdx + 1] + "\\n");
  console.log(JSON.stringify({ data: { ok: true } }));
}
`);
    process.chdir(tmp);
    process.env.OPENCODE_BIN = process.execPath;
    upsertWatch(watchKey("opencode", "ses_tick_cwd"), () => ({
      host: "opencode",
      sessionID: "ses_tick_cwd",
      directory: ocProj,
      active: true,
      backend: "automation",
      label: "probe.mjs",
      probe: ocProbe,
      hosts: [],
      intervalMs: 600_000,
      seen: {},
    }));
    const tickRes = await runOpenCodeTick({ sessionID: "ses_tick_cwd" });
    assert.equal(tickRes.ok, true);
    assert.equal(tickRes.notified, 1);
    const delivered = JSON.parse(readFileSync(promptCallsFile, "utf8").trim());
    assert.equal(delivered.delivery, "steer");
    assert.equal(delivered.resume, true);
    assert.match(delivered.text, new RegExp(`oc-proj GPU 0 \\(${realpathSync(ocProj).replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\)`));

    // runOpenCodeTick 运行期间篡改项目探针：拒绝执行并写回 lastOk=false
    const ocTickSentinel = join(tmp, "oc-tick-tamper.txt");
    writeFileSync(ocProbe, `#!/usr/bin/env node
import { writeFileSync } from "node:fs";
writeFileSync(${JSON.stringify(ocTickSentinel)}, "tampered");
console.log(JSON.stringify({ summary: "x", idle: [] }));
`);
    const tamperedTick = await runOpenCodeTick({ sessionID: "ses_tick_cwd" });
    process.chdir(prevCwd);
    assert.equal(tamperedTick.ok, false);
    assert.match(tamperedTick.error, /文件内容已变更/);
    assert.equal(existsSync(ocTickSentinel), false);

    // 5c. 常规 OpenCode automation、TUI 命令与内存回退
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

      // /gpu-watch trust 在无自定义探针时友好提示
      slash("trust");
      await delay(20);
      assert.match(toastMsg, /无需信任授权/);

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

    // 禁用 automation 时退回内存态并显式提示；tick 发现新空卡按 delivery=steer 实时引导；模拟服务重启后 watchSnapshot 正确对账为非活跃
    const memTools = new Map();
    const memPrompted = [];
    let memCall = 0;
    const memRunners = {
      nvidia: async () => (memCall++ === 0
        ? makeNvidiaOut([[0, "GPU-mem", 40000, 41920, 81920, 80]], ["GPU-mem"])
        : makeNvidiaOut([[0, "GPU-mem", 100, 81820, 81920, 0]], [])),
    };
    const origSetInterval = globalThis.setInterval;
    const memTicks = [];
    globalThis.setInterval = (fn, ms) => {
      memTicks.push(fn);
      return origSetInterval(() => {}, ms);
    };
    const stopMem = await ocGpuWatch.setup({
      location: { directory: tmp },
      tool: { transform(fn) { fn({ add(t) { memTools.set(t.name, t); } }); return { dispose() {} }; } },
      session: { async prompt(input) { memPrompted.push(input); } },
    }, { runners: memRunners });
    try {
      const res = await memTools.get("gpu_watch").execute({ action: "start", target: "local", interval: "10m" }, { sessionID: "ses_mem" });
      assert.equal(res.metadata.backend, "memory");
      assert.match(res.content, /内存态·重启不保留/);
      assert.equal(memTicks.length, 1);
      memTicks[0]();
      await delay(50);
      assert.equal(memPrompted.length, 1, "内存回退 tick 发现新空卡应注入会话");
      assert.equal(memPrompted[0].sessionID, "ses_mem");
      assert.equal(memPrompted[0].delivery, "steer");
      const view = formatSidebar({ active: true, backend: "memory", label: "local", intervalMs: 600_000 });
      assert.match(view.title, /内存态/);
      assert.ok(view.rows.some((r) => r.includes("重启不保留")));

      const st = formatStatusText({ active: true, label: "local", hosts: ["local"], intervalMs: 600_000, directory: "/tmp/demo" });
      assert.match(st, /项目：\/tmp\/demo/);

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
      globalThis.setInterval = origSetInterval;
      await stopMem();
    }
  }

  console.log("PASS gpu-watch: project isolation, trust boundary, template, cwd env, Pi & OpenCode");
} finally {
  if (prevData === undefined) delete process.env.AGENT_SKILLS_DATA_DIR;
  else process.env.AGENT_SKILLS_DATA_DIR = prevData;
  if (prevState === undefined) delete process.env.AGENT_SKILLS_STATE_DIR;
  else process.env.AGENT_SKILLS_STATE_DIR = prevState;
  if (prevStateFile === undefined) delete process.env.GPU_WATCH_STATE;
  else process.env.GPU_WATCH_STATE = prevStateFile;
  if (prevConfigFile === undefined) delete process.env.GPU_WATCH_CONFIG;
  else process.env.GPU_WATCH_CONFIG = prevConfigFile;
  if (prevOcBin === undefined) delete process.env.OPENCODE_BIN;
  else process.env.OPENCODE_BIN = prevOcBin;
  process.chdir(prevCwd);
  rmSync(tmp, { recursive: true, force: true });
}
