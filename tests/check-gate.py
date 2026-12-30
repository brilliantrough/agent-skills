#!/usr/bin/env python3
"""Verification 入口自身的回归：SKIP 必须可见，静默成功不算 PASS。"""
from __future__ import annotations

import os
from pathlib import Path
import re
import shutil
import subprocess
import sys
import tempfile

ROOT = Path(__file__).resolve().parents[1]
CHECK = ROOT / "scripts/check.sh"


def run(cmd, *, env=None):
    return subprocess.run(cmd, cwd=ROOT, env=env, text=True,
                          stdout=subprocess.PIPE, stderr=subprocess.STDOUT,
                          timeout=180, check=False)


def main():
    with tempfile.TemporaryDirectory(prefix="check-gate-") as td:
        tmp = Path(td)
        fake_bin = tmp / "bin"
        fake_bin.mkdir()
        fake_python = fake_bin / "python3"
        fake_python.write_text(
            "#!/usr/bin/env bash\n"
            "for arg in \"$@\"; do\n"
            "  if [ \"$arg\" = tests/setup-preflight.py ]; then\n"
            "    echo 'SKIP: simulated Windows prerequisite'\n"
            "    exit 0\n"
            "  fi\n"
            "done\n"
            "real_py=\"$(cygpath -u \"$REAL_PYTHON\" 2>/dev/null || printf '%s' \"$REAL_PYTHON\")\"\n"
            "exec \"$real_py\" \"$@\"\n",
            encoding="utf-8",
            newline="\n",
        )
        fake_python.chmod(0o755)
        env = os.environ.copy()
        env.update({
            "PATH": f"{fake_bin}{os.pathsep}{env['PATH']}",
            "REAL_PYTHON": sys.executable,
            "HOME": str(tmp / "home"),
            "XDG_CACHE_HOME": str(tmp / "cache"),
            "PYTHONPYCACHEPREFIX": str(tmp / "pycache"),
            "NODE_DISABLE_COMPILE_CACHE": "1",
            "PYTHONOPTIMIZE": "1",
        })
        result = run(["bash", "scripts/check.sh"], env=env)
        assert result.returncode == 0, result.stdout
        assert "SKIP setup-preflight.py: simulated Windows prerequisite" in result.stdout, result.stdout
        assert "PASS: 公开体检通过，但 1 项因缺前置条件 SKIP" in result.stdout, result.stdout
        assert "PASS 自研外置退役" in result.stdout, "快速 check.sh 未执行退役静态契约"
        asset_suffix = "且已入库" if os.path.lexists(ROOT / ".git") else "（非 Git 树，未核对入库）"
        assert f"PASS 入口与 Verification 资产存在{asset_suffix}" in result.stdout, result.stdout
        assert "PASS 本仓源码无 raw／archive／codeload 旁路" in result.stdout, "快速 check.sh 未执行取源闭包"

        source = CHECK.read_text(encoding="utf-8")
        match = re.search(r"^  t_run\(\) \{.*?^  \}", source, re.M | re.S)
        assert match, "生产 check.sh 中找不到 t_run"
        harness = tmp / "t-run.sh"
        harness.write_text(
            "set -uo pipefail\n"
            "fail=0\nskipped=0\n"
            "t_fail() { printf '   FAIL %s: %s\\n' \"$1\" \"$2\"; fail=1; }\n"
            "t_skip() { printf '   SKIP %s: %s\\n' \"$1\" \"$2\"; skipped=$((skipped + 1)); }\n"
            f"{match.group(0)}\n"
            "t_run quiet-noop python3 -c 'pass'\n"
            "exit \"$fail\"\n",
            encoding="utf-8",
            newline="\n",
        )
        result = run(["bash", str(harness)], env=env)
        assert result.returncode == 1, result.stdout
        assert "FAIL quiet-noop: 退出 0 但未输出 PASS" in result.stdout, result.stdout

        # Windows 回归：python3 返回 49 时的 python 回退、HAS_PY=0 判定、CRLF 与多行 preflight SKIP。
        py_block = re.search(r"^HAS_PY=1\n.*?^unset -f _py_probe$", source, re.M | re.S)
        preflight_block = re.search(
            r'^preflight_out="\$\(python3 tests/setup-preflight\.py 2>&1\)".*?^fi$',
            source,
            re.M | re.S,
        )
        assert py_block and preflight_block, "生产 check.sh 缺 HAS_PY 或 preflight 块"
        stub_dir = tmp / "py-stub"
        stub_dir.mkdir()
        (stub_dir / "python3").write_text("#!/usr/bin/env bash\nexit 49\n", encoding="utf-8", newline="\n")
        (stub_dir / "python").write_text(
            "#!/usr/bin/env bash\n"
            "real_py=\"$(cygpath -u \"$REAL_PYTHON\" 2>/dev/null || printf '%s' \"$REAL_PYTHON\")\"\n"
            "exec \"$real_py\" \"$@\"\n",
            encoding="utf-8",
            newline="\n",
        )
        (stub_dir / "python3").chmod(0o755)
        (stub_dir / "python").chmod(0o755)
        win_probe = tmp / "win-gate.sh"
        win_probe.write_text(
            "set -uo pipefail\n"
            f"{py_block.group(0)}\n"
            "[ \"$HAS_PY\" = 1 ] || exit 11\n"
            "[ \"$(python3 -c 'import sys; print(\"py-ok\")')\" = py-ok ] || exit 17\n"
            "fail=0; skipped=0; public_skipped=0\n"
            "err() { printf 'ERR: %s\\n' \"$*\"; fail=1; }\n"
            "info() { printf 'INF: %s\\n' \"$*\"; }\n"
            "t_fail() { fail=1; }\n"
            "t_skip() { skipped=$((skipped + 1)); }\n"
            f"{match.group(0)}\n"
            "python3() {\n"
            "  if [ \"${1:-}\" = tests/setup-preflight.py ]; then\n"
            "    printf 'detail\\r\\nSKIP: win multi\\r\\n'\n"
            "    return 0\n"
            "  fi\n"
            "  command python \"$@\"\n"
            "}\n"
            f"{preflight_block.group(0)}\n"
            "[ \"$public_skipped\" = 1 ] && [ \"$fail\" = 0 ] || exit 12\n"
            "python3() {\n"
            "  if [ \"${1:-}\" = tests/setup-preflight.py ]; then\n"
            "    printf 'PASS\\r\\n'\n"
            "    return 0\n"
            "  fi\n"
            "  command python \"$@\"\n"
            "}\n"
            "public_skipped=0; fail=0\n"
            f"{preflight_block.group(0)}\n"
            "[ \"$public_skipped\" = 0 ] && [ \"$fail\" = 0 ] || exit 18\n"
            "t_run crlf-bare-pass printf 'PASS\\r\\n'\n"
            "[ \"$fail\" = 0 ] && [ \"$skipped\" = 0 ] || exit 13\n"
            "t_run crlf-bare-skip printf 'PASS ok\\r\\nSKIP\\r\\n'\n"
            "[ \"$fail\" = 0 ] && [ \"$skipped\" = 1 ] || exit 16\n"
            "t_run crlf-empty printf '\\r\\n'\n"
            "[ \"$fail\" = 1 ] || exit 14\n"
            "unset -f python3 2>/dev/null || true\n"
            "PATH=\"$EMPTY_DIR\"\n"
            f"{py_block.group(0)}\n"
            "[ \"$HAS_PY\" = 0 ] || exit 15\n",
            encoding="utf-8",
            newline="\n",
        )
        empty_dir = tmp / "empty-bin"
        empty_dir.mkdir()
        win_env = dict(env, PATH=f"{stub_dir}{os.pathsep}{env['PATH']}", EMPTY_DIR=str(empty_dir))
        win_res = subprocess.run(["bash", str(win_probe)], cwd=ROOT, env=win_env, text=False,
                                 stdout=subprocess.PIPE, stderr=subprocess.STDOUT, timeout=180, check=False)
        win_out = win_res.stdout.decode("utf-8", "replace")
        assert win_res.returncode == 0, win_out
        assert b"\r" not in win_res.stdout and "SKIP setup-preflight.py: win multi\n" in win_out, repr(win_res.stdout)

        # 静态契约在隔离副本中必须能抓回退；夹具不得继承或污染调用者的 Git 仓库选择。
        static_root = tmp / "static-repo"
        static_test = static_root / "tests/source-bench.py"
        static_test.parent.mkdir(parents=True)
        shutil.copy2(ROOT / "tests/source-bench.py", static_test)
        fixture_env = os.environ.copy()
        fixture_env["GIT_INDEX_FILE"] = str(tmp / "caller-index-must-stay-absent")
        for key in ("GIT_DIR", "GIT_WORK_TREE", "GIT_INDEX_FILE", "GIT_OBJECT_DIRECTORY",
                    "GIT_ALTERNATE_OBJECT_DIRECTORIES", "GIT_COMMON_DIR", "GIT_PREFIX", "GIT_CONFIG"):
            fixture_env.pop(key, None)
        fixture_env["PYTHONOPTIMIZE"] = "0"

        def run_static(mode="--static-contract", root=static_root, env=fixture_env):
            return run([sys.executable, str(root / "tests/source-bench.py"), mode], env=env)

        def git_fixture(*args):
            subprocess.run(["git", *args], cwd=static_root, env=fixture_env, check=True,
                           stdout=subprocess.DEVNULL)

        def write_fixture(name, text="fixture\n"):
            target = static_root / name
            target.parent.mkdir(parents=True, exist_ok=True)
            target.write_text(text, encoding="utf-8")

        for name in (
            "pi/extensions/context-rewrite.ts", "opencode/v2/context-rewrite.js",
            "opencode/plugins/context-rewrite.js", "dsh/index.mjs",
        ):
            target = static_root / name
            target.parent.mkdir(parents=True, exist_ok=True)
            shutil.copy2(ROOT / name, target)
        result = run_static("--context-output-static")
        assert result.returncode == 0, result.stdout
        with (static_root / "pi/extensions/context-rewrite.ts").open("a", encoding="utf-8") as f:
            f.write("\n// context_output_read\n")
        result = run_static("--context-output-static")
        assert result.returncode != 0 and "仍引用退役外置" in result.stdout, result.stdout

        # Pi UI 静态契约：正例通过，任一主权/无边框/RPC 隔离/模板回退必须红灯拦截。
        def seed_valid_pi_ui():
            write_fixture("package.json", '{"pi":{"extensions":["pi/extensions/ui/index.ts"]}}\n')
            write_fixture("pi/extensions/ui/index.ts", 'export default function () { if (process.env.MAGIC_CONTEXT_PI_SUBAGENT === "1") return; }\n')
            write_fixture("pi/extensions/ui/composer.ts", 'export function install(ctx) { if (ctx.mode !== "tui") return; ctx.ui.setEditorComponent(() => ({})); }\n')
            write_fixture("pi/extensions/ui/atelier/extensions/index.ts", 'export function layout(ctx) { if (ctx.mode !== "tui") return; ctx.ui.setFooter(() => ({})); }\n')
            write_fixture("pi/extensions/ui/panels.ts", 'export function panels(ctx) { if (ctx.mode !== "tui") return; }\n')
            write_fixture("pi/extensions/ui/transcript.ts", 'export function install(pi, ctx) { if (ctx.mode !== "tui") return; pi.registerToolRenderer(() => undefined); }\n')
            write_fixture("pi/extensions/ui/transcript-state.ts", 'export const marker = "$";\n')
            for name in ("types.ts", "sources.ts", "store.ts", "transcript-card.ts", "viewer.ts"):
                write_fixture(f"pi/extensions/ui/subagents/{name}", "export const ok = true;\n")
            write_fixture("pi/extensions/ui/subagents/index.ts", 'export function create(ctx) { if (ctx.mode !== "tui") return; }\n')
            write_fixture("templates/pi/agent-skills-editor.json", '{"components":{"editor":{"style":"opencode-copy-friendly"},"userMessages":{"style":"framed-copy-friendly"}}}\n')
            write_fixture("templates/pi/agent-skills-ui.json", '{"sidebarStyle":"minimal","showSidebarOnStartup":true,"sidebarPanelLayout":[{"id":"agent","visible":true},{"id":"agent-skills:todos","visible":true},{"id":"subagents","visible":true},{"id":"context","visible":true},{"id":"agent-skills:cache","visible":true},{"id":"agent-skills:packages","visible":true},{"id":"activity","visible":true},{"id":"alerts","visible":true},{"id":"workspace","visible":true},{"id":"tools","visible":true}]}\n')

        seed_valid_pi_ui()
        result = run_static("--pi-ui-static")
        assert result.returncode == 0 and "PASS Pi UI 静态契约" in result.stdout, result.stdout

        for mutate, needle in (
            (lambda: write_fixture("package.json", '{"pi":{"extensions":["pi/extensions/ui/index.ts","pi/extensions/pretty-tui/index.ts"]}}\n'), "pretty-tui"),
            (lambda: write_fixture("pi/extensions/ui/atelier/extensions/index.ts", 'export function layout(ctx) { if (ctx.mode !== "tui") return; ctx.ui.setFooter(() => ({})); ctx.ui.setEditorComponent(undefined); }\n'), "setEditorComponent("),
            (lambda: write_fixture("pi/extensions/ui/transcript.ts", 'export function install(pi, ctx) { if (ctx.mode !== "tui") return; pi.registerTool({}); }\n'), "registerTool("),
            (lambda: write_fixture("pi/extensions/ui/transcript.ts", 'export function install(pi) { pi.registerToolRenderer(() => undefined); }\n'), "ctx.mode"),
            (lambda: write_fixture("pi/extensions/ui/transcript-state.ts", 'export const box = "╭──╮";\n'), "框线或竖线"),
            (lambda: write_fixture("pi/extensions/ui/subagents/viewer.ts", 'export const box = "╭──╮";\n'), "框线或竖线"),
            (lambda: write_fixture("pi/extensions/ui/subagents/viewer.ts", 'export const w = (s) => [...s].length;\n'), "按码点计数"),
            (lambda: write_fixture("pi/extensions/ui/subagents/store.ts", 'import { visibleWidth } from "@earendil-works/pi-tui"; export const x = visibleWidth;\n'), "无宿主测试边界"),
            (lambda: write_fixture("pi/extensions/ui/subagents/index.ts", 'export function create(pi, ctx) { if (ctx.mode !== "tui") return; pi.registerCommand("subagents", {}); }\n'), "冲突命令"),
            (lambda: write_fixture("pi/extensions/ui/subagents/index.ts", 'export function create(pi) { pi.registerCommand("agents", {}); }\n'), "ctx.mode"),
            (lambda: write_fixture("templates/pi/agent-skills-editor.json", '{"components":{"editor":{"style":"opencode"},"userMessages":{"style":"framed"}}}\n'), "opencode-copy-friendly"),
            (lambda: write_fixture("templates/pi/agent-skills-ui.json", '{"sidebarStyle":"boxed","showSidebarOnStartup":true,"sidebarPanelLayout":[]}\n'), "minimal"),
        ):
            seed_valid_pi_ui()
            mutate()
            result = run_static("--pi-ui-static")
            assert result.returncode != 0 and needle in result.stdout, (needle, result.stdout)
        seed_valid_pi_ui()

        # 引号路径合法；普通未跟踪、add -N 和 PYTHONOPTIMIZE 都不能冒充已入库。
        shutil.copy2(ROOT / "pi/extensions/context-rewrite.ts", static_root / "pi/extensions/context-rewrite.ts")
        write_fixture("scripts/check.sh", "  t_case \"tests/formal.mjs\" \"$why\" node tests/formal.mjs\n")
        required = [
            "setup.sh", "scripts/update-hosts.sh", "scripts/runtime-deps.sh",
            "scripts/check.sh", "scripts/verify-subagents.sh", "tests/setup-preflight.py",
            "tests/nju-ppt-editability.py", "skills/base/verification/SKILL.md",
            "skills/base/save-mem/scripts/check_size.py",
            "skills/base/discipline/scripts/check_block.py",
            "scripts/link-mem-search.mjs", "scripts/migrate-agents-tail.py",
            "skills/base/verification/references/reviewer.md", "dsh/verification-policy.mjs",
            "skills/base/trust-pyramid/references/pstack.md",
            "skills/base/trust-pyramid/references/project-setup.md",
            "skills/base/multi-agent/SKILL.md",
            "skills/base/multi-agent/references/guide.md",
            "skills/base/steady-do/SKILL.md",
            "skills/base/unslop-changes/SKILL.md",
            "skills/base/unslop-changes/references/reviewer.md",
            "skills/base/codebase-taste/SKILL.md",
            "skills/base/plan-execute/SKILL.md",
            "skills/base/plan-execute/references/orca.md",
            "skills/base/plan-execute/references/native-subagent.md",
            "skills/base/plan-execute/references/t3.md",
            "skills/base/verification-setup/SKILL.md",
            "skills/base/verification-setup/references/domain-probes.md",
            "skills/base/goal-run/SKILL.md",
            "skills/base/goal-explore/SKILL.md",
            "skills/kb/pi05-nero-state-rtc/SKILL.md",
            "skills/kb/pi05-nero-state-rtc/references/open-loop.md",
        ]
        for name in required:
            if name != "scripts/check.sh":
                if (ROOT / name).is_file():
                    target = static_root / name
                    target.parent.mkdir(parents=True, exist_ok=True)
                    shutil.copy2(ROOT / name, target)
                else:
                    write_fixture(name)
        write_fixture("tests/formal.mjs", "")
        for name in ("pi-setup.sh", "opencode-setup.sh", "codex-setup.sh", "dsh-setup.sh",
                     "skills-sync.sh", "modules/run.sh", "modules/codegraph/setup.sh"):
            target = static_root / name
            target.parent.mkdir(parents=True, exist_ok=True)
            shutil.copy2(ROOT / name, target)
        git_fixture("init", "-q")
        git_fixture("add", "--", *required)
        result = run_static()
        assert result.returncode != 0 and "tests/formal.mjs 未入库" in result.stdout, result.stdout
        optimized_env = fixture_env.copy()
        optimized_env["PYTHONOPTIMIZE"] = "1"
        result = run_static(env=optimized_env)
        assert result.returncode != 0 and "tests/formal.mjs 未入库" in result.stdout, result.stdout
        git_fixture("add", "-N", "--", "tests/formal.mjs")
        result = run_static()
        assert result.returncode != 0 and "tests/formal.mjs 未入库" in result.stdout, result.stdout
        git_fixture("add", "--", "tests/formal.mjs")
        result = run_static()
        assert result.returncode == 0, result.stdout

        # 完整仓名判定：第三方与 Release 合法，本仓 raw／archive／codeload 一律失败。
        allowed = (
            "# https://raw.githubusercontent.com/example/agent-skills-extra/main/x.sh\n"
            "# https://codeload.github.com/example/other/tar.gz\n"
            "# https://github.com/example/agent-skills/releases/download/v1/x.tar.gz\n"
            "# https://github.com/example/agent-skills.git\n"
        )
        write_fixture("modules/codegraph/setup.sh", allowed)
        result = run_static()
        assert result.returncode == 0, result.stdout
        for name, url in (
            ("modules/codegraph/setup.sh", "https://raw.githubusercontent.com/example/agent-skills/main/x.sh"),
            ("modules/run.sh", "https://github.com/example/agent-skills/archive/refs/tags/v1.tar.gz"),
            ("modules/run.sh", "https://codeload.github.com/example/agent-skills/tar.gz/refs/heads/main"),
        ):
            write_fixture(name, f"# {url}\n")
            result = run_static()
            assert result.returncode != 0 and "旁路" in result.stdout, (url, result.stdout)
        write_fixture("modules/run.sh")
        write_fixture("modules/codegraph/setup.sh")

        # 无自身 .git 的源码包合法，即使位于无关父仓库；损坏的自身索引必须显式失败。
        unrelated = tmp / "unrelated"
        unrelated.mkdir()
        subprocess.run(["git", "init", "-q"], cwd=unrelated, env=fixture_env, check=True)
        nogit_root = unrelated / "package"
        shutil.copytree(static_root, nogit_root, ignore=shutil.ignore_patterns(".git"))
        result = run_static(root=nogit_root)
        assert result.returncode == 0 and "非 Git 树，未核对入库" in result.stdout, result.stdout
        (static_root / ".git/index").write_bytes(b"broken-index")
        result = run_static()
        assert result.returncode != 0 and "索引读取失败" in result.stdout, result.stdout
        assert not (tmp / "caller-index-must-stay-absent").exists(), "夹具污染了调用者指定的 Git 索引"

        # Skill lint 正反例回归：自维护 skill 命中作坊黑话必须变红，改用标准术语与反例元文档通过。
        lint_match = re.search(r'^lint_out=\$\(python3 - <<\'PY\'\n(.*?)\nPY\n\)', source, re.M | re.S)
        assert lint_match, "生产 check.sh 中找不到第 7 节 skill lint"
        jargon_root = tmp / "jargon-repo"
        (jargon_root / "skills").mkdir(parents=True)
        (jargon_root / "skills/README.md").write_text("| `demo` | ok |\n| `readable-docs` | ok |\n", encoding="utf-8")
        (jargon_root / "skills/base/readable-docs").mkdir(parents=True)
        (jargon_root / "skills/base/readable-docs/SKILL.md").write_text(
            "---\nname: readable-docs\ndescription: meta\n---\n反例：落盘、兜底、抓手、摸底。\n",
            encoding="utf-8",
        )
        demo_md = jargon_root / "skills/base/demo/SKILL.md"
        demo_md.parent.mkdir(parents=True)
        demo_md.write_text("---\nname: demo\ndescription: demo\n---\n结果直接落盘。\n", encoding="utf-8")
        red = subprocess.run([sys.executable, "-c", lint_match.group(1)], cwd=jargon_root, env=fixture_env,
                             text=True, stdout=subprocess.PIPE, stderr=subprocess.STDOUT, timeout=60, check=False)
        assert red.returncode == 0 and "含明文禁用作坊黑话 '落盘'" in red.stdout, red.stdout
        demo_md.write_text("---\nname: demo\ndescription: demo\n---\n结果持久化至配置文件。\n", encoding="utf-8")
        green = subprocess.run([sys.executable, "-c", lint_match.group(1)], cwd=jargon_root, env=fixture_env,
                               text=True, stdout=subprocess.PIPE, stderr=subprocess.STDOUT, timeout=60, check=False)
        assert green.returncode == 0 and green.stdout.strip() == "", green.stdout

    print("PASS: preflight SKIP、静默 noop、退役回退、资产／取源闭包、黑话禁词及 Git 隔离均被门禁捕获")


if __name__ == "__main__":
    main()
