import assert from "node:assert/strict";
import { readFile, mkdtemp, mkdir, writeFile, rm, chmod } from "node:fs/promises";
import { readFileSync, readdirSync, existsSync } from "node:fs";
import { delimiter, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { tmpdir } from "node:os";
import { spawn, spawnSync } from "node:child_process";

const root = resolve(".");
const read = (path) => readFile(join(root, path), "utf8");
const skill = await read("skills/base/verification/SKILL.md");
const contract = await read("skills/base/verification/references/reviewer.md");
assert.match(skill, /按档位与风险委派/);
assert.match(skill, /具体验收条件、命令、fixture、平台和运行环境由项目决定/);
assert.match(skill, /不预制测试矩阵/);
assert.match(skill, /增量回归累积/);
assert.match(skill, /最小可执行回归/);
assert.match(contract, /受影响旧条目冒烟/);
assert.match(contract, /邻近短回归/);
assert.match(contract, /最小可重复回归/);
assert.match(contract, /供主会话补齐/);
assert.match(await read("tests/README.md"), /安装简洁性条目/);
assert.match(await read("tests/setup-preflight.py"), /^    check_setup_preferences\(\)$/m);
assert.match(await read("scripts/check.sh"), /preflight_out="\$\(python3 tests\/setup-preflight\.py 2>&1\)/);
assert.match(skill, /verification-reviewer/);
assert.match(contract, /在旧缺陷或违规输入下确实变红/);
assert.match(contract, /代码简洁度与去冗余归/);

for (const path of [
  "templates/pi/agents/verification-reviewer.md",
  "templates/claude/agents/verification-reviewer.md",
  "templates/codex/agents/verification-reviewer.toml",
]) {
  const text = await read(path);
  assert.match(text, /verification\/references\/reviewer\.md/, path);
  assert.match(text, /不得联网/, path);
  assert.match(text, /不得写入仓库/, path);
}

const unslopSkill = await read("skills/base/unslop-changes/SKILL.md");
const unslopContract = await read("skills/base/unslop-changes/references/reviewer.md");
assert.match(unslopSkill, /unslop-reviewer/);
assert.match(unslopContract, /热路径非语义诊断守卫/);
assert.match(unslopContract, /\.agents\/unslop\.md/);
for (const path of [
  "templates/pi/agents/unslop-reviewer.md",
  "templates/claude/agents/unslop-reviewer.md",
  "templates/codex/agents/unslop-reviewer.toml",
]) {
  const text = await read(path);
  assert.match(text, /unslop-changes\/references\/reviewer\.md/, path);
  assert.match(text, /\.agents\/unslop\.md/, path);
}

const piAgent = await read("templates/pi/agents/verification-reviewer.md");
const claudeAgentTemplate = await read("templates/claude/agents/verification-reviewer.md");
assert.match(piAgent, /^tools: read, grep, find, ls, bash$/m);
assert.match(claudeAgentTemplate, /^tools: Read, Grep, Glob, Bash$/m);
assert.doesNotMatch(await read("templates/codex/agents/verification-reviewer.toml"), /^sandbox_mode\s*=/m);
assert.doesNotMatch(await read("templates/codex/agents/consolidation-reviewer.toml"), /^sandbox_mode\s*=/m);
assert.doesNotMatch(await read("templates/codex/agents/unslop-reviewer.toml"), /^sandbox_mode\s*=/m);

const oc = JSON.parse(await read("templates/opencode/opencode.json"));
const agent = oc.agents["verification-reviewer"];
assert.equal(agent.mode, "subagent");
assert.equal(agent.model, "codex-newapi/gpt-6.3-astra#high");
assert.match(agent.system, /verification\/references\/reviewer\.md/);
assert.deepEqual(agent.permissions.map((rule) => [rule.action, rule.effect]), [
  ["read", "allow"], ["grep", "allow"], ["glob", "allow"], ["shell", "allow"],
  ["edit", "deny"], ["subagent", "deny"],
]);
const consAgent = oc.agents["consolidation-reviewer"];
assert.equal(consAgent.mode, "subagent");
assert.equal(consAgent.model, "codex-newapi/gpt-6.3-astra#high");
assert.match(consAgent.system, /consolidator\/references\/reviewer\.md/);
assert.match(consAgent.system, /Shell 仅用于读取差异/);
assert.deepEqual(consAgent.permissions.map((rule) => [rule.action, rule.effect]), [
  ["read", "allow"], ["grep", "allow"], ["glob", "allow"], ["shell", "allow"],
  ["edit", "deny"], ["subagent", "deny"],
]);
const unslopAgent = oc.agents["unslop-reviewer"];
assert.equal(unslopAgent.mode, "subagent");
assert.equal(unslopAgent.model, "codex-newapi/gpt-6.3-astra#high");
assert.match(unslopAgent.system, /unslop-changes\/references\/reviewer\.md/);
assert.deepEqual(unslopAgent.permissions.map((rule) => [rule.action, rule.effect]), [
  ["read", "allow"], ["grep", "allow"], ["glob", "allow"], ["shell", "allow"],
  ["edit", "deny"], ["subagent", "deny"],
]);

const dshPatch = JSON.parse(await read("templates/dsh/cordis.patch.json"));
const preset = dshPatch.find((row) => row.id === "agent-skills-verification-reviewer");
const tool = dshPatch.find((row) => row.id === "tool-verification-review");
assert.equal(preset.config.id, "verification-reviewer");
assert.equal(preset.config.plugins[1].name, "agent-skills-dsh/verification-policy");
assert.equal(tool.config.toolName, "verification_review");
assert.equal(tool.config.agentPreset, "verification-reviewer");
assert.deepEqual(tool.config.allowedAgentPresets, ["verification-reviewer"]);
assert.equal(tool.config.agentOptions.model, "gpt-6.3-astra");
assert.equal(tool.config.agentOptions.reasoningEffort, "high");
const consTool = dshPatch.find((row) => row.id === "tool-consolidation-review");
assert.equal(consTool.config.agentOptions.model, "gpt-6.3-astra");
assert.equal(consTool.config.agentOptions.reasoningEffort, "high");
const unslopPreset = dshPatch.find((row) => row.id === "agent-skills-unslop-reviewer");
const unslopTool = dshPatch.find((row) => row.id === "tool-unslop-review");
assert.equal(unslopPreset.config.id, "unslop-reviewer");
assert.equal(unslopPreset.config.plugins[1].name, "agent-skills-dsh/verification-policy");
assert.equal(unslopTool.config.toolName, "unslop_review");
assert.equal(unslopTool.config.agentPreset, "unslop-reviewer");
assert.equal(unslopTool.config.agentOptions.model, "gpt-6.3-astra");
assert.equal(unslopTool.config.agentOptions.reasoningEffort, "high");
assert.match(await read("dsh/bundle.yml"), /tool-verification-review/);
assert.match(await read("dsh/bundle.yml"), /tool-unslop-review/);
const pkg = JSON.parse(await read("dsh/package.json"));
assert.equal(pkg.exports["./verification-policy"], "./verification-policy.mjs");

const restrictions = [];
const policy = await import(pathToFileURL(join(root, "dsh/verification-policy.mjs")).href);
policy.apply({ tools: { restrict: (rule) => restrictions.push(rule) } });
assert.equal(restrictions.length, 1);
const expectedShell = process.platform === "win32" ? "pwsh" : "bash";
const otherShell = process.platform === "win32" ? "bash" : "pwsh";
assert.ok(restrictions[0].allow.includes(expectedShell));
assert.ok(!restrictions[0].allow.includes(otherShell));
assert.ok(!restrictions[0].allow.includes("write"));
assert.ok(!restrictions[0].allow.includes("edit"));

assert.ok((await read("pi-setup.sh")).includes('"$AGENT_DIR/agents/verification-reviewer.md"'));
assert.ok((await read("pi-setup.sh")).includes('"$AGENT_DIR/agents/unslop-reviewer.md"'));
assert.match(await read("codex-setup.sh"), /for _role in consolidation-reviewer verification-reviewer unslop-reviewer/);
assert.match(await read("skills-sync.sh"), /verification-reviewer\) claude_skill=verification ;;/);
assert.match(await read("skills-sync.sh"), /unslop-reviewer\) claude_skill=unslop-changes ;;/);
assert.match(await read("skills-sync.sh"), /exp-reviewer\) claude_skill=paper-exp-strategy ;;/);
assert.match(await read("skills-sync.sh"), /perf-reviewer\) claude_skill=pytorch-perf-tuning ;;/);
assert.match(await read("skills-sync.sh"), /for claude_role in consolidation-reviewer verification-reviewer unslop-reviewer/);
const expRevTpl = await read("templates/claude/agents/exp-reviewer.md");
assert.match(expRevTpl, /paper-exp-strategy\/references\/exp-reviewer\.md/);
assert.match(expRevTpl, /严格只读/);
const perfRevTpl = await read("templates/claude/agents/perf-reviewer.md");
assert.match(perfRevTpl, /pytorch-perf-tuning\/references\/perf-reviewer\.md/);
assert.match(perfRevTpl, /pytorch-perf-tuning\/references\/code-hotspot-cues\.md/);
assert.match(perfRevTpl, /OPTIMIZE_FIRST/);
assert.doesNotMatch(perfRevTpl, /草稿/);
assert.match(await read("opencode-setup.sh"), /for role in \('consolidation-reviewer', 'verification-reviewer', 'unslop-reviewer'\)/);
// 与 scripts/check.sh 第 4 节同一规则：路径变量拼接不能写成 /home/<x>/ 形态
assert.doesNotMatch(await read("scripts/verify-subagents.sh"), /\/home\/[a-z]+\//);

const tmp = await mkdtemp(join(tmpdir(), "verification-agent-"));
const run = (script, env = {}) => {
  const result = spawnSync("bash", [script], {
    env: { ...process.env, ROOT: root, WORK: tmp, ...env },
    encoding: "utf8",
  });
  assert.equal(result.status, 0, result.stdout + result.stderr);
};
const extract = (source, start, end) => {
  const from = source.indexOf(start);
  const to = source.indexOf(end, from);
  assert.ok(from >= 0 && to > from, `找不到生产部署段: ${start}`);
  return source.slice(from, to);
};
try {
  const claudeHome = join(tmp, "claude-home");
  await mkdir(join(claudeHome, ".claude"), { recursive: true });
  await mkdir(join(tmp, "live/consolidator"), { recursive: true });
  await mkdir(join(tmp, "live/verification"), { recursive: true });
  await mkdir(join(tmp, "live/unslop-changes"), { recursive: true });
  const claudeBlock = extract(await read("skills-sync.sh"),
    "# Claude Code 独立审查与评议代理;", 'echo "== 外部 skills:');
  const claudeHarness = join(tmp, "claude-deploy.sh");
  await writeFile(claudeHarness,
    "set -euo pipefail\nsource_root=\"$ROOT\"\nLIVE=\"$WORK/live\"\nHOME=\"$WORK/claude-home\"\nCOMMON=1; CLAUDE_ROLES=1; claude_home=\"$HOME/.claude\"\n" + claudeBlock);
  run(claudeHarness, { TS: "first" });
  const claudeAgent = join(claudeHome, ".claude/agents/verification-reviewer.md");
  const claudeUnslop = join(claudeHome, ".claude/agents/unslop-reviewer.md");
  const claudeExpRev = join(claudeHome, ".claude/agents/exp-reviewer.md");
  const claudePerfRev = join(claudeHome, ".claude/agents/perf-reviewer.md");
  assert.equal(readFileSync(claudeAgent, "utf8"), await read("templates/claude/agents/verification-reviewer.md"));
  assert.equal(readFileSync(claudeUnslop, "utf8"), await read("templates/claude/agents/unslop-reviewer.md"));
  assert.equal(existsSync(claudeExpRev), false, "paper-exp-strategy skill 缺失时不得安装 exp-reviewer");
  assert.equal(existsSync(claudePerfRev), false, "pytorch-perf-tuning skill 缺失时不得安装 perf-reviewer");
  await mkdir(join(tmp, "live/paper-exp-strategy"), { recursive: true });
  await mkdir(join(tmp, "live/pytorch-perf-tuning"), { recursive: true });
  await writeFile(claudeAgent, "local\n");
  await writeFile(claudeUnslop, "local-unslop\n");
  run(claudeHarness, { TS: "second" });
  assert.equal(readFileSync(claudeAgent, "utf8"), await read("templates/claude/agents/verification-reviewer.md"));
  assert.equal(readFileSync(`${claudeAgent}.bak-second`, "utf8"), "local\n");
  assert.equal(readFileSync(claudeUnslop, "utf8"), await read("templates/claude/agents/unslop-reviewer.md"));
  assert.equal(readFileSync(`${claudeUnslop}.bak-second`, "utf8"), "local-unslop\n");
  assert.equal(readFileSync(claudeExpRev, "utf8"), expRevTpl);
  assert.equal(readFileSync(claudePerfRev, "utf8"), perfRevTpl);
  await rm(claudeAgent);
  await rm(claudeUnslop);
  await rm(claudeExpRev);
  await rm(claudePerfRev);
  await rm(join(tmp, "live/verification"), { recursive: true });
  await rm(join(tmp, "live/unslop-changes"), { recursive: true });
  await rm(join(tmp, "live/paper-exp-strategy"), { recursive: true });
  await rm(join(tmp, "live/pytorch-perf-tuning"), { recursive: true });
  run(claudeHarness, { TS: "third" });
  assert.equal(existsSync(claudeAgent), false, "verification skill 缺失时不得经 consolidator 目录安装角色");
  assert.equal(existsSync(claudeUnslop), false, "unslop-changes skill 缺失时不得安装 unslop-reviewer");
  assert.equal(existsSync(claudeExpRev), false, "paper-exp-strategy skill 移除后不得继续安装 exp-reviewer");
  assert.equal(existsSync(claudePerfRev), false, "pytorch-perf-tuning skill 移除后不得继续安装 perf-reviewer");

  const codexSrc = await read("codex-setup.sh");
  const codexSyncFn = codexSrc.match(/^sync_codex_reviewers\(\) \{\n[\s\S]*?^\}$/m)[0];
  const codexBlock = codexSrc.match(/^if \[ "\$PLAN_REVIEWER" = 1 \]; then\n[\s\S]*?^fi$/m)[0];
  const codexHarness = join(tmp, "codex-deploy.sh");
  await writeFile(codexHarness,
    "set -euo pipefail\nPLAN_REVIEWER=1\nversion=\"${CODEX_VERSION:-0.158.0}\"\nCFG=\"$WORK/codex\"\nRAW=\"$ROOT/templates\"\n" +
    "npath() { printf '%s' \"$1\"; }\nrpath() { printf '%s' \"$1\"; }\nwarn() { printf 'WARN: %s\\n' \"$*\"; }\n" +
    "curl() { local out= url=; for url in \"$@\"; do :; done; while [ $# -gt 0 ]; do case \"$1\" in -o) out=\"$2\"; shift 2;; *) shift;; esac; done; cp \"$url\" \"$out\"; }\n" +
    codexSyncFn + "\n" + codexBlock);
  const codexAgent = join(tmp, "codex/agents/verification-reviewer.toml");
  const codexUnslop = join(tmp, "codex/agents/unslop-reviewer.toml");
  run(codexHarness, { CODEX_VERSION: "0.1.0" });
  assert.equal(existsSync(codexAgent), false, "低于 0.158.0 不得安装原生角色");
  assert.equal(existsSync(codexUnslop), false, "低于 0.158.0 不得安装原生 unslop 角色");
  run(codexHarness);
  assert.equal(readFileSync(codexAgent, "utf8"), await read("templates/codex/agents/verification-reviewer.toml"));
  assert.equal(readFileSync(codexUnslop, "utf8"), await read("templates/codex/agents/unslop-reviewer.toml"));
  await writeFile(codexAgent, "local = true\n");
  run(codexHarness);
  assert.equal(readFileSync(codexAgent, "utf8"), await read("templates/codex/agents/verification-reviewer.toml"));
  const backups = readdirSync(join(tmp, "codex/agents")).filter((name) => name.startsWith("verification-reviewer.toml.bak-"));
  assert.equal(backups.length, 1);
  assert.equal(readFileSync(join(tmp, "codex/agents", backups[0]), "utf8"), "local = true\n");

  const verifyHome = join(tmp, "verify-home");
  const verifyData = join(tmp, "verify-data");
  const verifyPi = join(verifyHome, ".pi/agent");
  const verifyEnv = {
    ...process.env,
    HOME: verifyHome,
    XDG_DATA_HOME: verifyData,
    PI_CODING_AGENT_DIR: verifyPi,
    CODEX_HOME: join(verifyHome, ".codex"),
    NODE_DISABLE_COMPILE_CACHE: "1",
  };
  const verifier = join(root, "scripts/verify-subagents.sh");
  const verify = () => spawnSync("bash", [verifier, "pi", "codex", "claude", "dsh"], { env: verifyEnv, encoding: "utf8" });
  const empty = verify();
  assert.equal(empty.status, 1, empty.stdout + empty.stderr);
  assert.match(empty.stderr, /漏装或漂移/);
  // 在独立会话中脱离控制终端 /dev/tty，即使测试在交互终端或 PTY 中运行也能稳定命中非交互拒绝对话分支
  const unsafeApply = await new Promise((resolveDone, rejectDone) => {
    const child = spawn("bash", [verifier, "--apply", "pi"], {
      env: verifyEnv,
      detached: process.platform !== "win32",
      stdio: ["ignore", "pipe", "pipe"],
    });
    let stdout = "", stderr = "";
    const timer = setTimeout(() => {
      if (process.platform !== "win32" && child.pid) { try { process.kill(-child.pid, "SIGKILL"); } catch {} }
      else child.kill("SIGKILL");
      rejectDone(new Error("unsafeApply 超时未退出"));
    }, 15000);
    child.stdout.on("data", (chunk) => { stdout += chunk; });
    child.stderr.on("data", (chunk) => { stderr += chunk; });
    child.on("error", (err) => { clearTimeout(timer); rejectDone(err); });
    child.on("close", (status) => { clearTimeout(timer); resolveDone({ status, stdout, stderr }); });
  });
  assert.equal(unsafeApply.status, 2, unsafeApply.stdout + unsafeApply.stderr);
  assert.match(unsafeApply.stderr, /--apply --yes/);
  for (const role of ["verification-reviewer", "consolidation-reviewer", "unslop-reviewer"]) {
    for (const [dir, file] of [
      [join(verifyPi, "agents"), `${role}.md`],
      [join(verifyHome, ".codex/agents"), `${role}.toml`],
      [join(verifyHome, ".claude/agents"), `${role}.md`],
    ]) {
      await mkdir(dir, { recursive: true });
      await writeFile(join(dir, file), "test\n");
    }
  }
  await writeFile(join(verifyPi, "models.json"), JSON.stringify({ providers: { "codex-newapi": { models: [{ id: "gpt-6.3-astra" }] } } }));
  await writeFile(join(verifyPi, "settings.json"), JSON.stringify({ packages: ["npm:pi-subagents"] }));
  const verifySkill = join(verifyHome, ".agents/skills/verification/references");
  await mkdir(verifySkill, { recursive: true });
  await writeFile(join(verifySkill, "reviewer.md"), "test\n");
  const unslopRefSkill = join(verifyHome, ".agents/skills/unslop-changes/references");
  await mkdir(unslopRefSkill, { recursive: true });
  await writeFile(join(unslopRefSkill, "reviewer.md"), "test\n");
  const dshRoot = join(verifyData, "agent-skills/dsh");
  for (const profile of ["headless", "web", "tui"]) {
    const dir = join(dshRoot, "home/profiles", profile);
    await mkdir(dir, { recursive: true });
    await writeFile(join(dir, "cordis.patch.yml"), "agent-skills-verification-reviewer\ntool-verification-review\nagent-skills-reviewer\nagent-skills-unslop-reviewer\ntool-unslop-review\n");
  }
  await mkdir(join(dshRoot, "runtime/bundle/dsh"), { recursive: true });
  await writeFile(join(dshRoot, "runtime/bundle/dsh/verification-policy.mjs"), "export {}\n");
  const installed = verify();
  assert.equal(installed.status, 0, installed.stdout + installed.stderr);
  assert.match(installed.stdout, /PASS：所选宿主/);
  const savedHosts = join(verifyHome, "preferences.conf");
  await writeFile(savedHosts, "SHARED_HOSTS=antigravity\n");
  const discoveryOnly = spawnSync("bash", [verifier], { env: { ...verifyEnv, AGENT_SKILLS_PREFERENCES: savedHosts }, encoding: "utf8" });
  assert.equal(discoveryOnly.status, 0, discoveryOnly.stderr);
  assert.match(discoveryOnly.stdout, /未选择需要 Reviewer/);
  await writeFile(savedHosts, "SHARED_HOSTS=all\n");
  const fakeOcBin = join(tmp, "verify-all-oc");
  await mkdir(fakeOcBin, { recursive: true });
  await writeFile(join(fakeOcBin, "opencode"),
    "#!/usr/bin/env bash\nprintf '[{\"id\":\"verification-reviewer\",\"mode\":\"subagent\",\"model\":{\"providerID\":\"codex-newapi\",\"id\":\"gpt-6.3-astra\",\"variant\":\"high\"}},{\"id\":\"consolidation-reviewer\",\"mode\":\"subagent\",\"model\":{\"providerID\":\"codex-newapi\",\"id\":\"gpt-6.3-astra\",\"variant\":\"high\"}},{\"id\":\"unslop-reviewer\",\"mode\":\"subagent\",\"model\":{\"providerID\":\"codex-newapi\",\"id\":\"gpt-6.3-astra\",\"variant\":\"high\"}}]'\n");
  await chmod(join(fakeOcBin, "opencode"), 0o755);
  const allInstalled = spawnSync("bash", [verifier], {
    env: { ...verifyEnv, PATH: `${fakeOcBin}${delimiter}${process.env.PATH}`, AGENT_SKILLS_PREFERENCES: savedHosts },
    encoding: "utf8",
  });
  assert.equal(allInstalled.status, 0, allInstalled.stdout + allInstalled.stderr);
  assert.match(allInstalled.stdout, /PASS：所选宿主/);
  assert.equal(spawnSync("bash", [verifier, "--yes"], { env: verifyEnv }).status, 2);

  // 默认只读检查必须与 live/项目隔离：不读项目级角色，也不把宿主状态写进真实 HOME
  const ocBin = join(tmp, "ocbin");
  const ocHome = join(tmp, "oc-home-iso");
  const ocCfg = join(tmp, "oc-cfg-iso");
  const ocProj = join(tmp, "oc-project");
  const ocRecord = join(tmp, "oc-record");
  await mkdir(ocBin, { recursive: true });
  await mkdir(join(ocProj, ".opencode/agent"), { recursive: true });
  await mkdir(ocCfg, { recursive: true });
  await mkdir(ocRecord, { recursive: true });
  await writeFile(join(ocProj, ".opencode/agent/verification-reviewer.md"), "---\nmode: subagent\n---\n");
  await writeFile(join(ocProj, ".opencode/agent/consolidation-reviewer.md"), "---\nmode: subagent\n---\n");
  await writeFile(join(ocBin, "opencode"), `#!/usr/bin/env bash
# 模拟宿主：状态目录取 XDG_STATE_HOME，缺省落 $HOME/.local/state；还会写全局配置目录
if [ -n "\${XDG_STATE_HOME:-}" ]; then state="$XDG_STATE_HOME/opencode"; else state="$HOME/.local/state/opencode"; fi
mkdir -p "$state" "$OPENCODE_CONFIG_DIR"
touch "$OPENCODE_CONFIG_DIR/.host-write"
oc_rec="$(cygpath -u "$OC_RECORD" 2>/dev/null || printf '%s' "$OC_RECORD")"
printf '%s' "$PWD" > "$oc_rec/pwd"
test_node="$(cygpath -u "$TEST_NODE" 2>/dev/null || printf '%s' "$TEST_NODE")"
cfg_native="$(cygpath -m "$OPENCODE_CONFIG_DIR" 2>/dev/null || printf '%s' "$OPENCODE_CONFIG_DIR")"
pwd_native="$(cygpath -m "$PWD" 2>/dev/null || printf '%s' "$PWD")"
"$test_node" -e '
const fs = require("node:fs");
const path = require("node:path");
const [cfg, pwd] = process.argv.slice(1);
const roles = new Set();
const cfgPath = path.join(cfg, "opencode.json");
if (fs.existsSync(cfgPath)) {
  const data = JSON.parse(fs.readFileSync(cfgPath, "utf8"));
  const extra = Object.keys(data).filter((k) => k !== "agents");
  if (extra.length) {
    console.error("临时配置混入非 agents 键：" + extra.sort().join(","));
    process.exit(1);
  }
  for (const r of Object.keys(data.agents || {})) roles.add(r);
}
const agentDir = path.join(pwd, ".opencode/agent");
if (fs.existsSync(agentDir)) {
  for (const name of fs.readdirSync(agentDir)) {
    if (name.endsWith(".md")) roles.add(name.slice(0, -3));
  }
}
const model = { providerID: "codex-newapi", id: "gpt-6.3-astra", variant: "high" };
console.log(JSON.stringify([...roles].sort().map((id) => ({ id, mode: "subagent", model }))));
' "$cfg_native" "$pwd_native"
`);
  await chmod(join(ocBin, "opencode"), 0o755);
  await writeFile(join(ocCfg, "opencode.json"), JSON.stringify({ agents: {} }));
  // 调用方若导出了 live 的 XDG_STATE_HOME，检查也不能把宿主状态写进去
  const liveState = join(tmp, "oc-live-state");
  await mkdir(liveState, { recursive: true });
  const isoEnv = { ...verifyEnv, XDG_STATE_HOME: liveState };
  const isoRun = () => spawnSync("bash", [verifier, "opencode"], {
    cwd: ocProj, encoding: "utf8",
    env: {
      ...isoEnv,
      HOME: ocHome,
      OPENCODE_CONFIG_DIR: ocCfg,
      OC_RECORD: ocRecord,
      TEST_NODE: process.execPath,
      PATH: `${ocBin}${delimiter}${process.env.PATH}`,
    },
  });
  const projectOnly = isoRun();
  assert.equal(projectOnly.status, 1, projectOnly.stdout + projectOnly.stderr);
  assert.match(projectOnly.stderr, /opencode：未注册 verification-reviewer/);
  assert.notEqual(readFileSync(join(ocRecord, "pwd"), "utf8"), ocProj, "检查不得在调用处的项目目录内运行");
  assert.equal(existsSync(join(liveState, "opencode")), false, "宿主状态写进了调用方的 XDG_STATE_HOME");
  assert.equal(existsSync(join(ocCfg, ".host-write")), false, "宿主写入落在了全局配置目录");
  await writeFile(join(ocCfg, "opencode.json"), JSON.stringify({ agents: {
    "verification-reviewer": { mode: "subagent" }, "consolidation-reviewer": { mode: "subagent" }, "unslop-reviewer": { mode: "subagent" },
  } }));
  const globalOnly = isoRun();
  assert.equal(globalOnly.status, 0, globalOnly.stdout + globalOnly.stderr);
  // live 配置可能是带注释的 JSONC；注释和尾逗号不能让检查误报“无法解析”
  await rm(join(ocCfg, "opencode.json"));
  await writeFile(join(ocCfg, "opencode.jsonc"),
    '{\n  // 全局角色\n  "theme": "x//y",\n  "agents": {\n    "verification-reviewer": { "mode": "subagent" },\n    "consolidation-reviewer": { "mode": "subagent" },\n    "unslop-reviewer": { "mode": "subagent" },\n  },\n}\n');
  const jsonc = isoRun();
  assert.equal(jsonc.status, 0, jsonc.stdout + jsonc.stderr);

  if (process.env.OPENCODE_TEST_BIN) {
    const configDir = join(tmp, "oc-config");
    await mkdir(configDir);
    await mkdir(join(tmp, "oc-home"));
    const { general, explore } = oc.agents;
    await writeFile(join(configDir, "opencode.json"), JSON.stringify({ agents: { "verification-reviewer": agent, "consolidation-reviewer": consAgent, "unslop-reviewer": unslopAgent, general, explore } }));
    const loaded = spawnSync(process.env.OPENCODE_TEST_BIN, ["--standalone", "debug", "agents"], {
      cwd: configDir,
      env: {
        ...process.env,
        HOME: join(tmp, "oc-home"),
        PWD: configDir,
        XDG_CONFIG_HOME: configDir,
        XDG_DATA_HOME: join(tmp, "oc-data"),
        XDG_CACHE_HOME: join(tmp, "oc-cache"),
        XDG_STATE_HOME: join(tmp, "oc-state"),
        OPENCODE_CONFIG_DIR: configDir,
        OPENCODE_CONFIG_CONTENT: "{}",
        NODE_DISABLE_COMPILE_CACHE: "1",
      },
      encoding: "utf8",
      timeout: 30000,
    });
    assert.equal(loaded.status, 0, loaded.stdout + loaded.stderr);
    const loadedAgents = JSON.parse(loaded.stdout);
    for (const revId of ["verification-reviewer", "consolidation-reviewer", "unslop-reviewer"]) {
      const rev = loadedAgents.find((entry) => entry.id === revId);
      assert.ok(rev, `OpenCode 原生 agents 列表必须包含 ${revId}`);
      assert.equal(rev.mode, "subagent", revId);
      const revRules = new Set(rev.permissions.map((rule) => `${rule.action}:${rule.effect}`));
      for (const rule of ["shell:allow", "edit:deny", "subagent:deny"]) assert.ok(revRules.has(rule), `${revId}:${rule}`);
    }
    for (const [role, modelID] of [["general", "gpt-6.3-astra"], ["explore", "gpt-6.1-terra"], ["consolidation-reviewer", "gpt-6.3-astra"], ["unslop-reviewer", "gpt-6.3-astra"]]) {
      const entry = loadedAgents.find(({ id }) => id === role);
      assert.equal(entry?.mode, "subagent", role);
      assert.equal(entry.model?.providerID, "codex-newapi", role);
      assert.equal(entry.model?.id, modelID, role);
    }
    console.log("PASS HOST: OpenCode 原生 Reviewer 与 general/explore 模型加载");
  } else {
    console.log("SKIP HOST: OpenCode 原生角色加载（设 OPENCODE_TEST_BIN=opencode）");
  }
} finally {
  await rm(tmp, { recursive: true, force: true });
}

console.log("PASS: verification-reviewer 规范、五宿主模板、执行权限与隔离部署循环");
