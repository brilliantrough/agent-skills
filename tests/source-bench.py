#!/usr/bin/env python3
"""源码基准回归：默认受管 clone、复用/fetch、显式本地工作树零修改、离线复用、file:// 模板可取。

生产实现是四个 setup 与 skills-sync.sh 共用的 file_url/acquire_source（check.sh 校验逐字节一致）；
本测试直接调用真实函数，fixture 是一个本地 git 仓库，经 AGENT_SKILLS_REPO 以 file:// 传入。
`--static-contract` 只运行入口资产、取源与大输出退役静态契约，供快速 check.sh 复用；
`--context-output-static` 仅保留输出退役单项，便于隔离变异回归。
"""
import json
import os
import pathlib
import re
import shlex
import shutil
import subprocess
import sys
import tempfile
from urllib.parse import urlsplit

ROOT = pathlib.Path(__file__).resolve().parent.parent
FILES = ("pi-setup.sh", "opencode-setup.sh", "codex-setup.sh", "dsh-setup.sh", "skills-sync.sh")


def function(path, name):
    lines = path.read_text(encoding="utf-8").splitlines(keepends=True)
    start = next(i for i, line in enumerate(lines) if re.match(rf"^{name}\(\)\s*\{{", line))
    heredoc = None
    for i in range(start + 1, len(lines)):
        stripped = lines[i].strip()
        if heredoc:
            if stripped == heredoc:
                heredoc = None
            continue
        marker = re.search(r"<<-?\s*['\"]?([A-Za-z_][A-Za-z0-9_]*)", lines[i])
        if marker:
            heredoc = marker.group(1)
            continue
        if lines[i].rstrip("\n") == "}":
            return "".join(lines[start:i + 1])
    raise AssertionError(f"{path.name}: 函数 {name} 未闭合")


def shared_scope():
    """五个脚本的取源实现必须逐字节一致;skills-sync 直接跑真实脚本。"""
    blocks = {name: (function(ROOT / name, "file_url"), function(ROOT / name, "acquire_source"))
              for name in FILES}
    first = blocks[FILES[0]]
    for name in FILES[1:]:
        assert blocks[name] == first, f"{name} 的取源实现与 {FILES[0]} 不一致"
    return first


def git(repo, *args, env=None):
    return subprocess.run(["git", "-C", str(repo), *args], capture_output=True, text=True,
                          env=env, check=False)


def commit(repo, name, content):
    if name is not None:
        (repo / name).write_text(content, encoding="utf-8")
    env = dict(os.environ, GIT_AUTHOR_NAME="t", GIT_AUTHOR_EMAIL="t@example.invalid",
               GIT_COMMITTER_NAME="t", GIT_COMMITTER_EMAIL="t@example.invalid")
    assert git(repo, "add", "-A").returncode == 0
    assert git(repo, "commit", "-qm", str(name), env=env).returncode == 0


def make_source(tmp):
    """最小本仓工作树:skills/<组>/<名>/SKILL.md、templates/ 与 skills-external.sh,提交成 main。"""
    repo = tmp / "fixture-repo"
    (repo / "skills/base/demo").mkdir(parents=True)
    (repo / "skills/base/demo/SKILL.md").write_text("demo skill\n", encoding="utf-8")
    # 审查代理只在对应 skill 已装时写入，夹具需要这两个名字
    for skill in ("verification", "consolidator"):
        (repo / "skills/base" / skill).mkdir()
        (repo / "skills/base" / skill / "SKILL.md").write_text(f"{skill}\n", encoding="utf-8")
    for skill in (
        "load-mem", "steady-do", "unslop-changes", "codebase-taste", "plan-execute",
        "verification-setup", "trust-pyramid", "goal-run", "goal-explore", "multi-agent",
    ):
        shutil.copytree(ROOT / "skills/base" / skill, repo / "skills/base" / skill)
    shutil.copytree(ROOT / "skills/research/exp-workflow", repo / "skills/research/exp-workflow")
    shutil.copytree(ROOT / "skills/accel/accel-platform-install", repo / "skills/accel/accel-platform-install")
    rtc = "skills/kb/pi05-nero-state-rtc"
    shutil.copytree(ROOT / rtc, repo / rtc)
    (repo / "templates/pi").mkdir(parents=True)
    (repo / "templates/pi/settings.json").write_text('{"demo": true}\n', encoding="utf-8")
    (repo / "templates/claude/agents").mkdir(parents=True)
    for role in ("consolidation-reviewer", "verification-reviewer", "unslop-reviewer"):
        (repo / "templates/claude/agents" / f"{role}.md").write_text(f"role {role}\n", encoding="utf-8")
    # skills-sync.sh 无条件调用同一棵树里的外部依赖脚本；用户级规则同步也来自这棵树
    (repo / "skills-external.sh").write_text(
        '#!/usr/bin/env bash\nprintf "%s\\n" "$*" >> "${EXTERNAL_LOG:-/dev/null}"\nexit 0\n',
        encoding="utf-8", newline="\n")
    (repo / "scripts").mkdir(parents=True)
    shutil.copy2(ROOT / "scripts/migrate-agents-tail.py", repo / "scripts/migrate-agents-tail.py")
    (repo / ".gitattributes").write_text("* text=auto eol=lf\n", encoding="utf-8", newline="\n")
    assert subprocess.run(["git", "init", "-q", "-b", "main", str(repo)], check=True).returncode == 0
    commit(repo, None, "seed\n")
    return repo


def same_fs_path(got, expected):
    val = str(got)
    if os.name == "nt" and val.startswith("/"):
        res = subprocess.run(["cygpath", "-w", val], capture_output=True, text=True, check=False)
        if res.returncode == 0 and res.stdout.strip():
            val = res.stdout.strip()
    return pathlib.Path(val).resolve() == pathlib.Path(expected).resolve()


def with_win_env(env):
    if os.name == "nt":
        for k in ("SYSTEMDRIVE", "SYSTEMROOT", "WINDIR", "PROGRAMDATA", "COMSPEC", "TEMP", "TMP", "PATHEXT", "MSYSTEM"):
            if k in os.environ:
                env[k] = os.environ[k]
    return env


def run_source(ctx, runner_extra="", env_extra=None):
    """在子 Bash 里执行真实的取源实现,并输出解析结果。"""
    file_url_fn, acquire_fn = ctx["funcs"]
    script = ctx["tmp"] / "acquire.sh"
    is_win = "1" if os.name == "nt" else "0"
    script.write_text(
        "set -uo pipefail\n"
        f"IS_WIN={is_win}\n"
        f"{file_url_fn}\n{acquire_fn}\n"
        "acquire_source || { echo \"ACQUIRE-FAILED\"; exit 3; }\n"
        "printf 'ROOT=%s\\nSELF_RAW=%s\\nRAW=%s\\n' \"$SOURCE_ROOT\" \"$SELF_RAW\" \"$RAW\"\n"
        f"{runner_extra}\n",
        encoding="utf-8",
        newline="\n",
    )
    env = with_win_env({"PATH": os.environ["PATH"], "HOME": str(ctx["home"]),
                        "XDG_DATA_HOME": str(ctx["xdg"]), "AGENT_SKILLS_REPO": ctx["repo_url"]})
    env.update(env_extra or {})
    return subprocess.run(["bash", str(script)], capture_output=True, text=True, env=env, cwd=ROOT,
                          stdin=subprocess.DEVNULL, timeout=60, check=False)


def parse(out):
    return dict(re.findall(r"^(ROOT|SELF_RAW|RAW)=(.*)$", out, re.M))


def check_json_template_crossed(out, xdg, want):
    """curl 用解析出的 file:// 取模板——同一个 URL 机制,不需要 mock。"""
    values = parse(out)
    url = values["RAW"] + "/pi/settings.json"
    got = subprocess.run(["curl", "-fsSL", "--connect-timeout", "5", "-m", "20", url],
                         capture_output=True, text=True, check=False)
    assert got.returncode == 0, (url, got.stderr)
    assert got.stdout == want, (url, got.stdout)


def context_output_retirement():
    bad = []
    if (ROOT / "context-rewrite/output-store.mjs").exists():
        bad.append("自研 output-store 不应恢复")
    for name in ("pi/extensions/context-rewrite.ts", "opencode/v2/context-rewrite.js",
                 "opencode/plugins/context-rewrite.js", "dsh/index.mjs"):
        source = (ROOT / name).read_text(encoding="utf-8")
        if re.search(r"createOutputStore|READ_TOOL|context_output_read", source):
            bad.append(f"{name} 仍引用退役外置")
        if not re.search(r"name: TOOL|\[TOOL\]", source):
            bad.append(f"{name} 不应误删 context_rewrite")
    if bad:
        raise RuntimeError("大输出退役静态契约失败：\n" + "\n".join(bad))
    print("PASS 自研外置退役:保留 context_rewrite")


def entry_asset_closure():
    """入口直接引用的正式资产必须在干净检出中存在；Git 交付候选里不能只靠本机未跟踪文件。"""
    text = (ROOT / "scripts/check.sh").read_text(encoding="utf-8")
    refs = {
        "tests/setup-preflight.py", "tests/nju-ppt-editability.py",
        "scripts/verify-subagents.sh", "skills/base/verification/SKILL.md",
        "skills/base/save-mem/scripts/check_size.py",
        "skills/base/discipline/scripts/check_block.py",
        "scripts/link-mem-search.mjs",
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
        "setup.sh", "scripts/update-hosts.sh", "scripts/runtime-deps.sh",
    }
    for line in text.splitlines():
        stripped = line.lstrip()
        if not stripped.startswith("t_case "):
            continue
        try:
            words = shlex.split(stripped, comments=True)
        except ValueError as exc:
            raise RuntimeError(f"t_case 行无法按 shell 字面参数读取：{stripped}") from exc
        if len(words) < 2 or "$" in words[1]:
            raise RuntimeError(f"t_case 首参数必须是可静态核对的路径：{line.strip()}")
        refs.add(words[1])
    tracked = None
    if os.path.lexists(ROOT / ".git"):
        env = os.environ.copy()
        for key in ("GIT_DIR", "GIT_WORK_TREE", "GIT_INDEX_FILE", "GIT_OBJECT_DIRECTORY",
                    "GIT_ALTERNATE_OBJECT_DIRECTORIES", "GIT_COMMON_DIR", "GIT_PREFIX", "GIT_CONFIG"):
            env.pop(key, None)
        try:
            out = subprocess.check_output(["git", "ls-files", "--stage", "--debug", "--"], cwd=ROOT, env=env,
                                          text=True, stderr=subprocess.DEVNULL)
        except (OSError, subprocess.CalledProcessError) as exc:
            raise RuntimeError("检测到 Git 元数据，但索引读取失败；修复索引后再交付") from exc
        tracked = set()
        current = None
        for line in out.splitlines():
            if not line.startswith(" "):
                meta, sep, path = line.partition("\t")
                fields = meta.split()
                # stage 0 且有实际 blob 才可能是交付内容；空文件正常 staged 也合法。
                current = path if sep and len(fields) == 3 and fields[2] == "0" and fields[1].strip("0") else None
                if current:
                    tracked.add(current)
            elif current and "flags:" in line:
                flags = int(line.rsplit("flags:", 1)[1].strip(), 16)
                if flags & 0x20000000:  # CE_INTENT_TO_ADD：add -N 不会把文件写入 index tree。
                    tracked.discard(current)
    bad = []
    for name in sorted(refs):
        if not (ROOT / name).is_file():
            bad.append(f"{name} 缺失")
        elif tracked is not None and name not in tracked:
            bad.append(f"{name} 未入库；完整 git add 后再作为交付候选（add -N 不算）")
    if bad:
        raise RuntimeError("入口资产闭包失败：\n" + "\n".join(bad))
    suffix = "且已入库" if tracked is not None else "（非 Git 树，未核对入库）"
    print(f"PASS 入口与 Verification 资产存在{suffix}")


def source_channel_contract():
    """本仓源码只走受管 Git／显式源码树；Release 与第三方仓库不受此禁令影响。"""
    files = [ROOT / name for name in FILES] + [ROOT / "modules/run.sh", ROOT / "setup.sh",
                                                ROOT / "scripts/update-hosts.sh",
                                                ROOT / "scripts/runtime-deps.sh"]
    files += sorted((ROOT / "modules").glob("*/setup.sh"))
    bad = []
    for path in files:
        text = path.read_text(encoding="utf-8")
        for url in re.findall(r"https?://[^\s\"'<>]+", text):
            parsed = urlsplit(url)
            host = (parsed.hostname or "").lower()
            parts = [part for part in parsed.path.split("/") if part]
            own_repo = len(parts) >= 2 and parts[1].lower() == "agent-skills"
            forbidden = False
            if host == "raw.githubusercontent.com":
                forbidden = own_repo
            elif host == "codeload.github.com":
                forbidden = own_repo
            elif host == "github.com" and own_repo and len(parts) >= 3:
                forbidden = parts[2].lower() in {"archive", "raw"}
            if forbidden:
                bad.append(f"{path.relative_to(ROOT)}: 本仓 raw／archive／codeload 旁路：{url}")
    if bad:
        raise RuntimeError("源码取源必须回到受管 Git／显式源码树：\n" + "\n".join(bad))
    print("PASS 本仓源码无 raw／archive／codeload 旁路；Release 与第三方来源保留")


def agents_tail_contract():
    """公共块只写宿主用户级文件；旧缓存源码树必须被拒绝，不能再写回当前项目。"""
    sync = (ROOT / "skills-sync.sh").read_text(encoding="utf-8")
    bad = []
    if "scripts/migrate-agents-tail.py" not in sync:
        bad.append("skills-sync.sh 未委派 scripts/migrate-agents-tail.py")
    if re.search(r"\$PWD/AGENTS\.md", sync):
        bad.append("skills-sync.sh 仍写当前项目 AGENTS.md")
    for host, name in (("pi", "pi-setup.sh"), ("opencode", "opencode-setup.sh"),
                       ("codex", "codex-setup.sh"), ("dsh", "dsh-setup.sh")):
        text = (ROOT / name).read_text(encoding="utf-8")
        if re.search(r"ask [^\n]*\$PWD/AGENTS\.md", text):
            bad.append(f"{name} 仍询问写入当前项目 AGENTS.md")
        if not re.search(rf"AGENTS_TAIL_HOST={host}\b", text):
            bad.append(f"{name} 未用 AGENTS_TAIL_HOST={host} 指明安装宿主")
        # 旧缓存源码树里的 skills-sync 会把块写回项目：必须先识别并拒绝
        if "migrate-agents-tail.py" not in text:
            bad.append(f"{name} 未拦截缺少用户级同步实现的旧源码树")
    if bad:
        raise RuntimeError("公共块分发契约失败：\n" + "\n".join(bad))
    print("PASS 公共块只写宿主用户级文件；旧缓存源码树被四个 setup 拒绝")


def _strip_ts_comments(text: str) -> str:
    """移除 JS/TS 注释，保留字符串与模板字面量中的内容。"""
    out = []
    i = 0
    n = len(text)
    quote = ""
    while i < n:
        ch = text[i]
        nxt = text[i + 1] if i + 1 < n else ""
        if quote:
            out.append(ch)
            if ch == "\\" and i + 1 < n:
                out.append(nxt)
                i += 2
                continue
            if ch == quote:
                quote = ""
            i += 1
            continue
        if ch in ("'", '"', "`"):
            quote = ch
            out.append(ch)
            i += 1
            continue
        if ch == "/" and nxt == "/":
            i += 2
            while i < n and text[i] != "\n":
                i += 1
            continue
        if ch == "/" and nxt == "*":
            end = text.find("*/", i + 2)
            if end == -1:
                break
            out.append("\n" * text[i:end + 2].count("\n"))
            i = end + 2
            continue
        out.append(ch)
        i += 1
    return "".join(out)


def pi_ui_static_contract():
    """Pi UI 单主权、无边框、RPC 隔离与模板契约。"""
    bad = []
    pkg_path = ROOT / "package.json"
    if not pkg_path.is_file():
        bad.append("package.json: 缺失；需在 pi.extensions 声明 pi/extensions/ui/index.ts")
    else:
        try:
            pkg = json.loads(pkg_path.read_text(encoding="utf-8"))
        except Exception as exc:
            bad.append(f"package.json: JSON 解析失败 ({exc})")
            pkg = {}
        exts = pkg.get("pi", {}).get("extensions", [])
        if not isinstance(exts, list):
            bad.append("package.json: pi.extensions 不是数组")
            exts = []
        if "pi/extensions/ui/index.ts" not in exts:
            bad.append("package.json: pi.extensions 缺少 pi/extensions/ui/index.ts")
        if any("pretty-tui" in str(item) for item in exts):
            bad.append("package.json: pi.extensions 仍含已退役的 pretty-tui；改为只保留 pi/extensions/ui/index.ts")

    if (ROOT / "pi/extensions/pretty-tui").exists():
        bad.append("pi/extensions/pretty-tui/: 退役扩展目录仍存在；改为由 pi/extensions/ui/transcript.ts 承担并删除旧目录")

    ui_root = ROOT / "pi/extensions/ui"
    required_files = (
        "pi/extensions/ui/index.ts",
        "pi/extensions/ui/composer.ts",
        "pi/extensions/ui/atelier/extensions/index.ts",
        "pi/extensions/ui/panels.ts",
        "pi/extensions/ui/transcript.ts",
        "pi/extensions/ui/transcript-state.ts",
        "pi/extensions/ui/subagents/types.ts",
        "pi/extensions/ui/subagents/sources.ts",
        "pi/extensions/ui/subagents/store.ts",
        "pi/extensions/ui/subagents/transcript-card.ts",
        "pi/extensions/ui/subagents/viewer.ts",
        "pi/extensions/ui/subagents/index.ts",
    )
    codes = {}
    if ui_root.is_dir():
        for path in sorted(ui_root.rglob("*.ts")):
            rel = path.relative_to(ROOT).as_posix()
            codes[rel] = _strip_ts_comments(path.read_text(encoding="utf-8"))

    for rel in required_files:
        if rel not in codes:
            bad.append(f"{rel}: 缺失；Pi UI 核心模块必须存在")

    for rel, code in codes.items():
        if "setEditorComponent(" in code and rel != "pi/extensions/ui/composer.ts":
            bad.append(f"{rel}: 非授权调用 setEditorComponent(；唯一主权在 pi/extensions/ui/composer.ts")
        if "setFooter(" in code and rel != "pi/extensions/ui/atelier/extensions/index.ts":
            bad.append(f"{rel}: 非授权调用 setFooter(；唯一主权在 pi/extensions/ui/atelier/extensions/index.ts")
        if "UserMessageComponent.prototype" in code and rel not in {
            "pi/extensions/ui/editor/user-message.ts",
            "pi/extensions/ui/message-actions.ts",
        }:
            bad.append(f"{rel}: 非授权修改 UserMessageComponent.prototype；仅允许 editor/user-message.ts 与 message-actions.ts")
        if re.search(r"\bregisterTool\s*\(", code):
            bad.append(f"{rel}: 禁止调用 registerTool(；转录展示须使用 pi.registerToolRenderer(")
        if re.search(r"""\bregisterCommand\s*\(\s*["']subagents["']""", code):
            bad.append(f"{rel}: 禁止注册冲突命令 subagents；统一面板命令须为 /agents")
        if re.search(r"""\bregisterShortcut\s*\(\s*["']ctrl\+,["']""", code):
            bad.append(f"{rel}: 禁止注册冲突快捷键 ctrl+,；统一面板快捷键须为 alt+a")

    tui_mode_re = re.compile(r'ctx\.mode\s*(?:!==|===)\s*"tui"')
    for rel in (
        "pi/extensions/ui/composer.ts",
        "pi/extensions/ui/atelier/extensions/index.ts",
        "pi/extensions/ui/panels.ts",
        "pi/extensions/ui/transcript.ts",
        "pi/extensions/ui/subagents/index.ts",
    ):
        code = codes.get(rel)
        if code is not None and not tui_mode_re.search(code):
            bad.append(f"{rel}: 缺少 ctx.mode !== \"tui\" 守卫；T3 Code RPC 与非 TUI 模式必须零副作用")

    headless_subagent_modules = (
        "pi/extensions/ui/subagents/types.ts",
        "pi/extensions/ui/subagents/sources.ts",
        "pi/extensions/ui/subagents/store.ts",
        "pi/extensions/ui/subagents/transcript-card.ts",
        "pi/extensions/ui/subagents/viewer.ts",
    )
    for rel in headless_subagent_modules:
        code = codes.get(rel)
        if code is not None and re.search(r"@earendil-works/pi-(?:tui|coding-agent)|\bInteractiveMode\b", code):
            bad.append(f"{rel}: 无宿主测试边界禁止导入 @earendil-works/* 或 InteractiveMode；通过窄接口或 transcript-state 复用")

    idx_code = codes.get("pi/extensions/ui/index.ts")
    if idx_code is not None and "MAGIC_CONTEXT_PI_SUBAGENT" not in idx_code:
        bad.append("pi/extensions/ui/index.ts: 缺少 MAGIC_CONTEXT_PI_SUBAGENT 跳过守卫")

    tr_code = codes.get("pi/extensions/ui/transcript.ts")
    if tr_code is not None:
        if "registerToolRenderer(" not in tr_code:
            bad.append("pi/extensions/ui/transcript.ts: 必须通过 pi.registerToolRenderer( 接管工具折叠视图")
        if re.search(r"\bsetInterval\s*\(", tr_code):
            bad.append("pi/extensions/ui/transcript.ts: 禁止使用 setInterval(；动画与重绘须事件驱动")

    for rel, code in sorted(codes.items()):
        if (
            rel in ("pi/extensions/ui/transcript.ts", "pi/extensions/ui/transcript-state.ts")
            or rel.startswith("pi/extensions/ui/transcript/")
            or rel.startswith("pi/extensions/ui/subagents/")
        ):
            for ch in ("╭", "╮", "╰", "╯", "│"):
                if ch in code:
                    bad.append(f"{rel}: 含框线或竖线字符 {ch!r}；转录与 subagent 层须保持无边框可复制渲染")
                    break
            if re.search(r"\[\s*\.\.\.[^\]]+\]\.length|\bfunction\s+visibleWidth\s*\(", code):
                bad.append(f"{rel}: 禁止自写按码点计数的 visibleWidth 或 [...s].length；须复用 transcript-state.ts 的 displayWidth/truncateDisplayWidth")

    editor_cfg = ROOT / "templates/pi/agent-skills-editor.json"
    if not editor_cfg.is_file():
        bad.append("templates/pi/agent-skills-editor.json: 缺失")
    else:
        try:
            ed = json.loads(editor_cfg.read_text(encoding="utf-8"))
        except Exception as exc:
            bad.append(f"templates/pi/agent-skills-editor.json: JSON 解析失败 ({exc})")
            ed = {}
        comps = ed.get("components", {}) if isinstance(ed, dict) else {}
        if comps.get("editor", {}).get("style") != "opencode-copy-friendly":
            bad.append("templates/pi/agent-skills-editor.json: components.editor.style 必须为 opencode-copy-friendly")
        if comps.get("userMessages", {}).get("style") != "framed-copy-friendly":
            bad.append("templates/pi/agent-skills-editor.json: components.userMessages.style 必须为 framed-copy-friendly")

    ui_cfg = ROOT / "templates/pi/agent-skills-ui.json"
    if not ui_cfg.is_file():
        bad.append("templates/pi/agent-skills-ui.json: 缺失")
    else:
        try:
            ui = json.loads(ui_cfg.read_text(encoding="utf-8"))
        except Exception as exc:
            bad.append(f"templates/pi/agent-skills-ui.json: JSON 解析失败 ({exc})")
            ui = {}
        if ui.get("sidebarStyle") != "minimal":
            bad.append("templates/pi/agent-skills-ui.json: sidebarStyle 必须为 minimal")
        if ui.get("showSidebarOnStartup") is not True:
            bad.append("templates/pi/agent-skills-ui.json: showSidebarOnStartup 必须为 true")
        layout = ui.get("sidebarPanelLayout", [])
        visible_ids = {
            item.get("id") for item in layout
            if isinstance(item, dict) and item.get("visible") is True
        } if isinstance(layout, list) else set()
        expected_panels = (
            "agent", "agent-skills:todos", "subagents", "context", "agent-skills:cache",
            "agent-skills:packages", "activity", "alerts", "workspace", "tools",
        )
        missing_panels = [p for p in expected_panels if p not in visible_ids]
        if missing_panels:
            bad.append(
                f"templates/pi/agent-skills-ui.json: sidebarPanelLayout 缺少默认可见面板 {', '.join(missing_panels)}"
            )

    if bad:
        raise RuntimeError("Pi UI 静态契约失败：\n" + "\n".join(bad))
    print("PASS Pi UI 静态契约：单主权、无边框、RPC 隔离与模板要求均成立")


def static_contract():
    context_output_retirement()
    entry_asset_closure()
    source_channel_contract()
    agents_tail_contract()
    pi_ui_static_contract()


def main():
    static_contract()
    funcs = shared_scope()
    with tempfile.TemporaryDirectory(prefix="source-bench-") as d:
        tmp = pathlib.Path(d)
        repo = make_source(tmp)
        ctx = {"tmp": tmp, "funcs": funcs, "home": tmp / "home", "xdg": tmp / "xdg",
               "repo_url": repo.as_uri()}
        ctx["home"].mkdir()
        managed = ctx["xdg"] / "agent-skills/source"

        # 1) 首次 clone:默认受管路径,取自 AGENT_SKILLS_REPO
        out = run_source(ctx)
        assert out.returncode == 0, out.stderr + out.stdout
        values = parse(out.stdout)
        assert same_fs_path(values["ROOT"], managed), values
        assert (managed / "skills/base/demo/SKILL.md").is_file()
        assert values["RAW"].startswith("file://") and values["RAW"].endswith("/templates"), values
        check_json_template_crossed(out.stdout, ctx["xdg"], '{"demo": true}\n')
        first_commit = git(managed, "rev-parse", "HEAD").stdout.strip()
        print("PASS 首次 clone:受管路径、skills/templates 就位、file:// 模板可被 curl 取到")

        # 2) 复用并更新:第二次只需 fetch,不重新 clone;能取到新提交
        commit(repo, "second", "second\n")
        out = run_source(ctx)
        assert out.returncode == 0, out.stderr + out.stdout
        assert (managed / "second").is_file(), "未 fetch 到新提交"
        assert git(managed, "rev-parse", "HEAD").stdout.strip() != first_commit
        assert "首次克隆" not in out.stdout, out.stdout
        print("PASS 复用/fetch:同一受管 clone 更新到新提交,不重复克隆")

        # 3) 显式本地工作树:只读,不 pull、不改动候选工作树的 .git 与文件
        candidate = repo
        head_before = git(candidate, "rev-parse", "HEAD").stdout
        status_before = git(candidate, "status", "--porcelain").stdout
        refs_before = sorted(p.name for p in (candidate / ".git/refs").rglob("*"))
        try:
            cand_src = os.path.relpath(candidate, ROOT)
        except ValueError:
            cand_src = str(candidate)
        out = run_source(ctx, env_extra={"AGENT_SKILLS_SOURCE": cand_src,
                                         "AGENT_SKILLS_REPO": "file:///nonexistent/repo"})
        assert out.returncode == 0, out.stderr + out.stdout
        values = parse(out.stdout)
        assert same_fs_path(values["ROOT"], candidate), values
        if os.name == "nt":
            assert values["SELF_RAW"].lower() == candidate.as_uri().lower(), values
        else:
            assert values["SELF_RAW"] == f"file://{candidate}", values
        assert git(candidate, "rev-parse", "HEAD").stdout == head_before
        assert git(candidate, "status", "--porcelain").stdout == status_before, "候选工作树被改动"
        assert sorted(p.name for p in (candidate / ".git/refs").rglob("*")) == refs_before
        assert "只读" in out.stdout and "首次克隆" not in out.stdout, out.stdout
        print("PASS 显式 AGENT_SKILLS_SOURCE:零 git 修改、零网络,直接使用候选工作树")
        special = tmp / ("candidate [x] #%" if os.name == "nt" else "candidate [x] #?%")
        shutil.copytree(repo, special)
        out = run_source(ctx, env_extra={"AGENT_SKILLS_SOURCE": str(special)})
        assert out.returncode == 0, out.stderr + out.stdout
        values = parse(out.stdout)
        assert "%5B" in values["SELF_RAW"] and "%5D" in values["SELF_RAW"], values
        check_json_template_crossed(out.stdout, ctx["xdg"], '{"demo": true}\n')
        q_out = subprocess.run(
            ["bash", "-c", function(ROOT / "setup.sh", "file_url") + '\nIS_WIN=0 file_url "/tmp/candidate [x] #?%"'],
            capture_output=True, text=True, check=False,
        )
        assert q_out.returncode == 0 and q_out.stdout == "file:///tmp/candidate%20%5Bx%5D%20%23%3F%25", (q_out.returncode, q_out.stdout, q_out.stderr)
        print("PASS file:// 特殊路径:方括号、空格、#、?、% 均可读取")

        # 4) 离线但已有受管 clone:WARN 并继续用已有提交,不静默当成最新
        stale = git(managed, "rev-parse", "--short", "HEAD").stdout.strip()
        out = run_source(ctx, env_extra={"AGENT_SKILLS_REPO": "file:///nonexistent/repo"})
        assert out.returncode == 0, out.stderr + out.stdout
        assert "WARN" in out.stderr and stale in out.stderr, (out.stdout, out.stderr)
        assert same_fs_path(parse(out.stdout)["ROOT"], managed)
        print("PASS 离线已有 clone:WARN 并报出所用 commit,继续可用")

        # 5) 离线且没有 clone:明确失败,不退回到任何陈旧内容
        empty = tmp / "empty-xdg"
        env = {"AGENT_SKILLS_REPO": "file:///nonexistent/repo", "XDG_DATA_HOME": str(empty)}
        out = run_source(ctx, env_extra=env)
        assert out.returncode == 3, out.stdout + out.stderr
        assert "ERROR" in out.stderr and not (empty / "agent-skills/source").exists()
        # 显式来源无效时同样拒绝,不猜路径
        out = run_source(ctx, env_extra={"AGENT_SKILLS_SOURCE": str(tmp)})
        assert out.returncode == 3 and "不是本仓工作树" in out.stderr, out.stderr
        print("PASS 无可用源:不会静默使用不存在/不完整的内容")

        # 6) skills-sync.sh 的真实入口:默认 clone 取源,不再下载 tarball;同步到隔离 HOME
        sync_home = tmp / "sync-home"
        sync_home.mkdir()
        env = with_win_env({"PATH": os.environ["PATH"], "HOME": str(sync_home), "XDG_DATA_HOME": str(empty),
                            "AGENT_SKILLS_REPO": repo.as_uri(), "ASSUME_YES": "1", "AGENTS_TAIL": "0",
                            "SKILLS_EXTERNAL": "skip"})
        proc = subprocess.run(["bash", str(ROOT / "skills-sync.sh"), "base"], capture_output=True,
                              text=True, env=env, stdin=subprocess.DEVNULL, timeout=180, check=False)
        assert proc.returncode == 0, proc.stdout + proc.stderr
        assert "codeload" not in proc.stdout and "tarball" not in proc.stdout, proc.stdout
        assert (sync_home / ".agents/skills/demo/SKILL.md").read_text() == "demo skill\n"
        skills = ("load-mem", "steady-do", "unslop-changes", "codebase-taste", "plan-execute",
                  "verification-setup", "trust-pyramid", "goal-run", "goal-explore", "multi-agent")
        for skill in skills:
            assert (sync_home / f".agents/skills/{skill}/SKILL.md").read_bytes() == (ROOT / f"skills/base/{skill}/SKILL.md").read_bytes()
        tp_skill = (sync_home / ".agents/skills/trust-pyramid/SKILL.md").read_text(encoding="utf-8")
        tp_header = tp_skill.split("---", 2)[1]
        assert "Project Rules Setup" in tp_header and "project rules setup" in tp_header
        assert "references/project-setup.md" in tp_skill
        rules_skill = (sync_home / ".agents/skills/trust-pyramid/references/project-setup.md").read_text(encoding="utf-8")
        assert rules_skill == (ROOT / "skills/base/trust-pyramid/references/project-setup.md").read_text(encoding="utf-8")
        for token in (
            "**兼容**：对外承诺的 API、CLI", "**隔离**：哪些状态、文件、数据库",
            "**独立**：需要独立测试、构建", "**模块化**：谁拥有状态和职责",
            "**Codebase**：调整 API、类型", "**Static Analysis**：适用于可机械、确定地判断",
            "**Verification**：行为、隔离、兼容、故障传播和资源副作用须由真实入口",
            "**Prose**：只有需要上下文判断的原则、原因",
            "**Human Review**：保留对需求是否合理、风险是否可接受",
            "先认项目已有约定；成熟的 `tools/lint/`、`scripts/checks/`、monorepo package-local config 等优先沿用",
            "持久 checker 统一放在 `scripts/checks/`", "Python 可用 `test_*.py`", "JavaScript 常用 `*.test.ts`",
            "`.tsx` 是 JSX/TSX 源模块", "静态检查器实现随手写成 `.sh`",
            "合法例通过和一个违规例失败",
        ):
            assert token in rules_skill, token
        recall = (sync_home / ".agents/skills/load-mem/SKILL.md").read_text(encoding="utf-8")
        assert "上次做到哪了" in recall.split("---", 2)[1]
        assert "Before writing a brief for a named topic, search that topic unless the user supplied a complete handoff." in recall
        assert "Project instructions and profiles are not topic evidence" in recall
        assert "With no range, start at the latest relevant decision, failure or handoff" in recall
        assert "If the user provides a complete handoff, use it without mining older chats." in recall
        assert "Don't ask the user to repeat a named topic or choose a time range." in recall
        assert "Cite records you actually consulted; never guess a path or a date." in recall
        assert "one concrete next move" in recall
        assert "merged but deployment is unverified" in recall
        assert "missing evidence does not prove it never shipped" in recall
        assert "what was tried (including why an attempt failed or was reverted)" in recall
        assert "does not authorize taking that next step" in recall
        assert "Keep the brief in the conversation" in recall
        assert "do not archive the brief itself by default" in recall
        pe_skill = (sync_home / ".agents/skills/plan-execute/SKILL.md").read_text(encoding="utf-8")
        pe_header = pe_skill.split("---", 2)[1]
        assert "disable-model-invocation" not in pe_header
        assert "Use ONLY when" in pe_header and "steady-do" in pe_header
        for token in (
            "Context Isolation",
            "Stateful Executor Reuse",
            "常驻执行体",
            "轮换新执行体",
            "双通道上报与规划者治理分诊",
            "Management by Exception",
            "非平凡排障轨迹",
            "治理与演进信号",
            "规划者治理分诊",
            "只读审方案",
            "无阻塞即放行",
            "无阻塞性 bug 即放行",
            "定稿与只读互审均不等于授权写代码",
            "unslop-reviewer",
            "verification-reviewer",
            "显式轻量档",
            "references/orca.md",
            "references/native-subagent.md",
            "references/t3.md",
        ):
            assert token in pe_skill, token
        pe_orca = (sync_home / ".agents/skills/plan-execute/references/orca.md").read_text(encoding="utf-8")
        assert pe_orca == (ROOT / "skills/base/plan-execute/references/orca.md").read_text(encoding="utf-8")
        for token in (
            "角色不可反用",
            "ORCA_CLI_COMMAND",
            "ORCA_AGENT_SESSION_ID",
            "ORCA_TERMINAL_HANDLE",
            "skills get orchestration",
            "--reference references/placement-and-remote.md",
            "worker-start",
            "--keep-open",
            "orchestration send",
            "orchestration ask",
            "orchestration reply",
            "task-update --note",
            "5 槽位",
            "dispatch:<dispatch_id>",
            "--interrupt",
            "--worktree new-child",
            "--spec-file -",
            "--agent opencode",
            "--agent pi",
            "结束本回合等待 Orca 唤醒",
        ):
            assert token in pe_orca, token
        pe_native = (sync_home / ".agents/skills/plan-execute/references/native-subagent.md").read_text(encoding="utf-8")
        assert pe_native == (ROOT / "skills/base/plan-execute/references/native-subagent.md").read_text(encoding="utf-8")
        for token in (
            "send_message",
            "sessionID",
            'action: "resume"',
            "SendMessage",
            "send_input",
            "agent_send",
            'to: ".."',
            "提前返回阻塞",
            "5 槽位",
            "嵌套深度受限",
        ):
            assert token in pe_native, token
        pe_t3 = (sync_home / ".agents/skills/plan-execute/references/t3.md").read_text(encoding="utf-8")
        assert pe_t3 == (ROOT / "skills/base/plan-execute/references/t3.md").read_text(encoding="utf-8")
        for token in (
            "providerInstanceId",
            "codex-newapi/gpt-6.3-astra",
            "verification-reviewer",
            "EnableWriteTools",
            "invoke_subagent",
            "t3_thread_send",
            "轻量档",
            "goal-run",
            "3-5",
            "5 槽位",
        ):
            assert token in pe_t3, token
        assert not (ROOT / "skills/base/orca-plan-execute").exists(), "orca-plan-execute 已并入 plan-execute，不应恢复独立目录"
        assert not (ROOT / "skills/base/t3-plan-execute").exists(), "t3-plan-execute 已并入 plan-execute，不应恢复独立目录"
        vs_skill = (sync_home / ".agents/skills/verification-setup/SKILL.md").read_text(encoding="utf-8")
        vs_probes = (sync_home / ".agents/skills/verification-setup/references/domain-probes.md").read_text(encoding="utf-8")
        assert vs_probes == (ROOT / "skills/base/verification-setup/references/domain-probes.md").read_text(encoding="utf-8")
        for token in ("验证蓝图待确认", "同一层级", "红灯证明", "反推规划", "轻量版", "不是所有任务的必经门槛", "Evaluation", "references/domain-probes.md", "P0 最小必需项", "按需停顿"):
            assert token in vs_skill, token
        for token in ("PyTorch", "插件", "桌面", "反伪绿灯"):
            assert token in vs_probes, token
        gr_skill = (sync_home / ".agents/skills/goal-run/SKILL.md").read_text(encoding="utf-8")
        gr_header = gr_skill.split("---", 2)[1]
        assert "disable-model-invocation" not in gr_header
        for token in ("只读发散探索", "verification-setup", "可判定出口谓词", "禁止中途停下请示", "3 轮", "/goal", "plan-execute", "跨模型方案互审", "本步只读，不授权写代码或建 worktree", "最小垂直切片", "守卫改动与风险清单"):
            assert token in gr_skill, token
        ge_skill = (sync_home / ".agents/skills/goal-explore/SKILL.md").read_text(encoding="utf-8")
        ge_header = ge_skill.split("---", 2)[1]
        assert "disable-model-invocation" not in ge_header
        for token in (
            "探索策略蓝图",
            "方法论决策树",
            "Hard Gate",
            "禁止中途停下请示",
            "decisions.tsv",
            "Keep/Revert",
            "前沿态势",
            "前沿态势报告",
            "3 轮",
            "/goal",
            "exp-calibration",
            "pytorch-perf-tuning",
            "Escalate-only",
            "核实既有检查的真实用途",
            "守卫／校验改动与风险清单",
            "unslop-changes",
            "verification-reviewer",
            "plan-execute",
            "跨模型蓝图互审",
            "只读互审不争抢独占硬件，也不授权改动代码",
        ):
            assert token in ge_skill, token
        for name, workflow in (("goal-run", gr_skill), ("goal-explore", ge_skill)):
            handoff, execution = workflow.split("\n## 阶段 3：", 1)
            handoff = handoff.partition("\n## 阶段 2：")[2]
            assert "认可方案不等于启动" in handoff and f"`/goal {name} 按 " in handoff, name
            assert "有就绪工作就直接执行" in execution and "已登记唤醒" in execution, name
        assert "必做项标为阻塞" in gr_skill.partition("3. **按依赖处理阻塞**")[2].splitlines()[0]
        assert "继续不受影响的授权分支" in ge_skill.partition("2. **Diagnose")[2].splitlines()[0]
        assert "即使已有 `Keep` 也不启动" in ge_skill.partition("退出迭代环后，先检查是否还能验收：")[2]
        loop, exits = ge_skill.split("### 四类收口出口与交付标准", 1)
        assert "../trust-pyramid/SKILL.md" in loop.partition("## 阶段 2：")[0]
        assert "直接执行下一次探针" in loop.partition("### 核心迭代环")[2]
        assert "单枝三次回退不是全局熔断" in exits.partition("4. **触发熔断或越界上报**")[2].splitlines()[0]
        us_skill = (sync_home / ".agents/skills/unslop-changes/SKILL.md").read_text(encoding="utf-8")
        us_ref = (sync_home / ".agents/skills/unslop-changes/references/reviewer.md").read_text(encoding="utf-8")
        assert "unslop-reviewer" in us_skill and "复用" in us_skill
        assert "热路径非语义诊断守卫" in us_ref and "默认删除" in us_ref and ".agents/unslop.md" in us_ref
        assert not (ROOT / "skills/base/project-rules-setup").exists(), "project-rules-setup 已并入 trust-pyramid，不应恢复独立目录"
        ct_skill = (sync_home / ".agents/skills/codebase-taste/SKILL.md").read_text(encoding="utf-8")
        assert "不进入日常开发自动流程" in ct_skill and "只读提案" in ct_skill and "consolidator" in ct_skill
        # 老机器原地更新：使用独立 HOME 验证已退役的受管 base/research 技能与镜像链接被备份移出，他源副本保留
        retire_home = tmp / "retire-home"
        retired_base = ("project-rules-setup", "deepseek-efficiency", "quick-do", "orca-plan-execute", "t3-plan-execute")
        retired_res = ("exp-discuss", "exp-probe", "exp-batch", "exp-campaign")
        for rname in retired_base + retired_res:
            old_live = retire_home / ".agents/skills" / rname
            old_live.mkdir(parents=True)
            (old_live / "SKILL.md").write_text("legacy\n", encoding="utf-8")
            old_agy = retire_home / ".gemini/config/skills" / rname
            old_agy.parent.mkdir(parents=True, exist_ok=True)
            if os.name != "nt" and not sys.platform.startswith(("msys", "cygwin")):
                old_agy.symlink_to(old_live)
            else:
                shutil.copytree(old_live, old_agy)
        old_foreign = retire_home / ".claude/skills/project-rules-setup"
        old_foreign.mkdir(parents=True, exist_ok=True)
        (old_foreign / "SKILL.md").write_text("my-local-fork\n", encoding="utf-8")
        retire_env = dict(env, HOME=str(retire_home), AGENT_SKILLS_COMMON="1", AGENTS_TAIL="0")
        proc = subprocess.run(["bash", str(ROOT / "skills-sync.sh"), "base", "research"], capture_output=True,
                              text=True, env=retire_env, stdin=subprocess.DEVNULL, timeout=180, check=False)
        assert proc.returncode == 0, proc.stdout + proc.stderr
        for rname in retired_base + retired_res:
            assert not (retire_home / ".agents/skills" / rname).exists(), f"旧受管 {rname} 应已备份移出"
            old_agy = retire_home / ".gemini/config/skills" / rname
            assert not old_agy.exists() and not old_agy.is_symlink(), f"指向旧 {rname} 的受管镜像应清理"
            assert list((retire_home / ".local/share/agent-skills/.backups").glob(f"retired-{rname}-*")), f"退役 {rname} 前须保留备份"
        assert (old_foreign / "SKILL.md").read_text(encoding="utf-8") == "my-local-fork\n", "他源同名副本不得被误删"
        ma_skill = (sync_home / ".agents/skills/multi-agent/SKILL.md").read_text(encoding="utf-8")
        ma_guide = (sync_home / ".agents/skills/multi-agent/references/guide.md").read_text(encoding="utf-8")
        assert ma_guide == (ROOT / "skills/base/multi-agent/references/guide.md").read_text(encoding="utf-8")
        assert "divergent exploration" in ma_skill and "3-5" in ma_skill and "at most two" in ma_skill and "goal-run" in ma_skill
        assert "Divergent exploration" in ma_guide and "3-5" in ma_guide and "at most two" in ma_guide and "goal-run" in ma_guide
        assert "Tool calls extend capability" in ma_skill and "self-check" in ma_skill and "collapse back to a single-agent pass" in ma_skill
        assert "handoff distortion" in ma_guide.lower() and "collapse execution back into a single-agent pass" in ma_guide and "self-check" in ma_guide
        # 第二次在同一 HOME 上跑:复用 clone,未变不重写
        proc = subprocess.run(["bash", str(ROOT / "skills-sync.sh"), "base"], capture_output=True,
                              text=True, env=env, stdin=subprocess.DEVNULL, timeout=180, check=False)
        assert proc.returncode == 0 and "unchanged: base/demo" in proc.stdout, proc.stdout
        print("PASS skills-sync.sh:真实入口从受管 clone 取源并幂等同步")

        exp_wf_installed = sync_home / ".agents/skills/exp-workflow"
        rtc = sync_home / ".agents/skills/pi05-nero-state-rtc"
        assert not exp_wf_installed.exists() and not rtc.exists(), "base 不应安装科研组或知识库组技能"
        for action in ("installed", "unchanged"):
            proc = subprocess.run(["bash", str(ROOT / "skills-sync.sh"), "research"], capture_output=True,
                                  text=True, env=env, stdin=subprocess.DEVNULL, timeout=60, check=False)
            assert proc.returncode == 0, proc.stdout + proc.stderr
            assert f"{action}: research/exp-workflow" in proc.stdout, proc.stdout
        assert not rtc.exists(), "pi05-nero-state-rtc 已归入 kb 组，research 同步不应混装"
        for action in ("installed", "unchanged"):
            proc = subprocess.run(["bash", str(ROOT / "skills-sync.sh"), "kb"], capture_output=True,
                                  text=True, env=env, stdin=subprocess.DEVNULL, timeout=60, check=False)
            assert proc.returncode == 0, proc.stdout + proc.stderr
            assert f"{action}: kb/{rtc.name}" in proc.stdout, proc.stdout
        for file in ("SKILL.md", "references/open-loop.md"):
            assert (rtc / file).read_bytes() == (ROOT / "skills/kb" / rtc.name / file).read_bytes()
        # accel 组采用先备份本地漂移再覆盖刷新（bak=1），确保跨平台方法论持续升级且旧本机改动不丢。
        accel_installed = sync_home / ".agents/skills/accel-platform-install"
        proc = subprocess.run(["bash", str(ROOT / "skills-sync.sh"), "accel"], capture_output=True,
                              text=True, env=env, stdin=subprocess.DEVNULL, timeout=60, check=False)
        assert proc.returncode == 0 and "installed: accel/accel-platform-install" in proc.stdout, proc.stdout + proc.stderr
        (accel_installed / "SKILL.md").write_text("host-local-drift\n", encoding="utf-8")
        proc = subprocess.run(["bash", str(ROOT / "skills-sync.sh"), "accel"], capture_output=True,
                              text=True, env=env, stdin=subprocess.DEVNULL, timeout=60, check=False)
        assert proc.returncode == 0 and "updated: accel/accel-platform-install" in proc.stdout, proc.stdout + proc.stderr
        assert (accel_installed / "SKILL.md").read_bytes() == (ROOT / "skills/accel/accel-platform-install/SKILL.md").read_bytes()
        assert list((sync_home / ".local/share/agent-skills/.backups/accel").glob("accel-platform-install.bak-*")), "accel 漂移刷新前须保留备份"
        print("PASS research/kb/accel:按组分流安装，pi05-nero-state-rtc 归位 kb，accel 漂移先备份再刷新")

        # 公共块只写用户级文件:候选源码树里的 AGENTS.md 不被创建,隔离 HOME 的宿主文件才是目标。
        (repo / "AGENTS.tail.md").write_text(
            "<!-- memory-system:start -->\nTEST-BLOCK\n<!-- memory-system:end -->\n", encoding="utf-8")
        (sync_home / ".pi/agent").mkdir(parents=True)
        gemini = sync_home / ".gemini"
        gemini.mkdir()
        candidate_env = dict(env, AGENT_SKILLS_SOURCE=str(repo), AGENTS_TAIL="1")
        proc = subprocess.run(["bash", str(ROOT / "skills-sync.sh"), "base"], capture_output=True,
                              text=True, env=candidate_env, cwd=repo, stdin=subprocess.DEVNULL,
                              timeout=60, check=False)
        assert proc.returncode == 0, proc.stdout + proc.stderr
        assert not (repo / "AGENTS.md").exists(), "候选源码树被写入 AGENTS.md"
        assert (sync_home / ".pi/agent/AGENTS.md").read_text().count("TEST-BLOCK") == 1
        assert not list(gemini.iterdir()), "不能把 Gemini CLI 当成 Antigravity"
        print("PASS 候选源码树:公共块只进隔离 HOME 的用户级文件")

        # 模拟 WindowsApps 失效 python3（退出 49）：单跑 skills-sync.sh 时自动回退到可用 python。
        py_stub_dir = tmp / "py-stub-bin"
        py_stub_dir.mkdir()
        (py_stub_dir / "python3").write_text("#!/usr/bin/env bash\nexit 49\n", encoding="utf-8", newline="\n")
        (py_stub_dir / "python3").chmod(0o755)
        (py_stub_dir / "python").write_text(
            "#!/usr/bin/env bash\n"
            f"real_py=\"$(cygpath -u {shlex.quote(sys.executable)} 2>/dev/null || printf '%s' {shlex.quote(sys.executable)})\"\n"
            'exec "$real_py" "$@"\n',
            encoding="utf-8", newline="\n",
        )
        (py_stub_dir / "python").chmod(0o755)
        stub_home = tmp / "stub-py-home"
        (stub_home / ".pi/agent").mkdir(parents=True)
        stub_env = dict(candidate_env, HOME=str(stub_home),
                        PATH=f"{py_stub_dir}{os.pathsep}{candidate_env['PATH']}")
        stub_env.pop("BASH_FUNC_python3%%", None)
        proc = subprocess.run(["bash", str(ROOT / "skills-sync.sh"), "base"], capture_output=True,
                              text=True, env=stub_env, cwd=repo, stdin=subprocess.DEVNULL,
                              timeout=60, check=False)
        assert proc.returncode == 0, proc.stdout + proc.stderr
        assert (stub_home / ".pi/agent/AGENTS.md").read_text(encoding="utf-8").count("TEST-BLOCK") == 1
        print("PASS skills-sync.sh:python3 失效时自动回退可用 python 完成规则同步")

        (sync_home / ".agents/skills/extra-installed").mkdir(parents=True)
        (sync_home / ".agents/skills/extra-installed/SKILL.md").write_text("extra\n", encoding="utf-8")
        manifest = gemini / "config/skills.json"
        manifest.parent.mkdir()
        original = {"entries": [{"path": "local", "exclude": ["internal"]}], "inherits": []}
        with_legacy = {"entries": [*original["entries"], {"path": str(sync_home / ".agents/skills")}], "inherits": []}
        manifest.write_text(json.dumps(with_legacy))
        (gemini / "AGENTS.md").write_text("LOCAL\n")
        def antigravity(env):
            return subprocess.run(["bash", str(ROOT / "skills-sync.sh"), "--antigravity", "base"],
                                  env=env, cwd=repo, capture_output=True, text=True, timeout=60)
        assert antigravity(dict(candidate_env, AGENTS_TAIL="0")).returncode == 0
        assert json.loads(manifest.read_bytes()) == original
        assert any(p.name.startswith("antigravity-skills.json.bak-") for p in (empty / "agent-skills/.backups").iterdir())
        assert (gemini / "config/skills/demo/SKILL.md").read_text() == "demo skill\n"
        assert (gemini / "config/skills/extra-installed/SKILL.md").read_text() == "extra\n"
        assert (gemini / "AGENTS.md").read_text() == "LOCAL\n"
        manifest.write_text(json.dumps({"entries": [{"path": str(sync_home / ".agents/skills")}]}))
        assert antigravity(candidate_env).returncode == 0 and not manifest.exists()
        assert (gemini / "AGENTS.md").read_text().startswith("LOCAL\n") and (gemini / "AGENTS.md").read_text().count("TEST-BLOCK") == 1
        prior = json.dumps({"entries": [{"path": str(sync_home / ".agents/skills"), "exclude": ["private"]}]})
        manifest.write_text(prior)
        assert antigravity(candidate_env).returncode == 0 and manifest.read_text() == prior
        for bad in ("broken", json.dumps({"entries": [{"path": 123}]})):
            manifest.write_text(bad)
            assert antigravity(candidate_env).returncode != 0 and manifest.read_text() == bad
        if os.name != "nt":
            moved = tmp / "elsewhere/deeper/config"
            moved.parent.mkdir(parents=True)
            manifest.parent.rename(moved)
            manifest.parent.symlink_to(moved, target_is_directory=True)
            filtered = json.dumps({"entries": [{"path": "../../.agents/skills", "exclude": ["private"]}]})
            manifest.write_text(filtered)
            assert antigravity(candidate_env).returncode != 0 and manifest.read_text() == filtered
            manifest.unlink()
            (moved / "skills/extra-installed").unlink()
            (moved / "skills/extra-installed").symlink_to("../../../.agents/skills/extra-installed")
            for _ in range(2):
                assert antigravity(candidate_env).returncode == 0
            assert (moved / "skills/demo").samefile(sync_home / ".agents/skills/demo")
            assert (moved / "skills/extra-installed").samefile(sync_home / ".agents/skills/extra-installed")
        # 单跑模式(COMMON=0、无 --antigravity)检测到已装 Antigravity 特征时，同样补齐其他组/外部 Skill 并清理旧 skills.json。
        solo_agy = tmp / "solo-agy-home"
        (solo_agy / ".gemini/antigravity").mkdir(parents=True)
        (solo_agy / ".agents/skills/extra-research").mkdir(parents=True)
        (solo_agy / ".agents/skills/extra-research/SKILL.md").write_text("research\n", encoding="utf-8")
        solo_manifest = solo_agy / ".gemini/config/skills.json"
        solo_manifest.parent.mkdir(parents=True)
        solo_manifest.write_text(json.dumps({"entries": [{"path": str(solo_agy / ".agents/skills")}]}))
        (repo / "skills-external.sh").write_text(
            '#!/usr/bin/env bash\n'
            'if [ -n "${EXT_VER:-}" ]; then\n'
            '  mkdir -p "$HOME/.agents/skills/ext-demo"\n'
            '  printf "%s\\n" "$EXT_VER" > "$HOME/.agents/skills/ext-demo/SKILL.md"\n'
            'fi\n'
            'printf "%s\\n" "$*" >> "${EXTERNAL_LOG:-/dev/null}"\nexit 0\n', encoding="utf-8", newline="\n")
        solo_proc = subprocess.run(
            ["bash", str(ROOT / "skills-sync.sh"), "base"], capture_output=True, text=True,
            env=dict(env, HOME=str(solo_agy), AGENT_SKILLS_SOURCE=str(repo), AGENTS_TAIL="0", EXT_VER="v1"),
            cwd=repo, stdin=subprocess.DEVNULL, timeout=60, check=False)
        assert solo_proc.returncode == 0, solo_proc.stdout + solo_proc.stderr
        assert (solo_agy / ".gemini/config/skills/extra-research/SKILL.md").read_text() == "research\n"
        assert (solo_agy / ".gemini/config/skills/ext-demo/SKILL.md").read_text() == "v1\n"
        assert not solo_manifest.exists(), "单跑模式未清理已装 Antigravity 的旧重复 skills.json"
        print("PASS Antigravity:发现目录链接共享与已装 Skill，清理旧重复清单并保留自定义过滤与规则正文")

        # 6b) 统一入口公共模式:没有装/选 Claude、Antigravity 也提供轻量发现，不动其他宿主配置。
        common_home = tmp / "common-home"
        foreign = common_home / ".claude/skills/demo"          # 用户自己的真实目录
        foreign.mkdir(parents=True)
        (foreign / "SKILL.md").write_text("mine\n", encoding="utf-8")
        agy_foreign = common_home / ".gemini/config/skills/demo"
        agy_foreign.mkdir(parents=True)
        (agy_foreign / "SKILL.md").write_text("agy-mine\n", encoding="utf-8")
        outside = tmp / "user-own-skill"                      # 用户手工链接
        outside.mkdir()
        (outside / "SKILL.md").write_text("manual link\n", encoding="utf-8")
        posix_links = os.name != 'nt' and not sys.platform.startswith(('msys', 'cygwin'))
        if posix_links:
            (common_home / ".claude/skills/verification").symlink_to(outside, target_is_directory=True)
            (common_home / ".gemini/config/skills/verification").symlink_to(outside, target_is_directory=True)
        common_env = dict(env, HOME=str(common_home), AGENT_SKILLS_SOURCE=str(repo),
                          AGENT_SKILLS_COMMON="1", AGENTS_TAIL="0")
        common_env.pop("CLAUDE_CONFIG_DIR", None)

        def common(extra=None):
            return subprocess.run(["bash", str(ROOT / "skills-sync.sh"), "base"], capture_output=True,
                                  text=True, env=dict(common_env, **(extra or {})), stdin=subprocess.DEVNULL,
                                  timeout=120, check=False)
        proc = common()
        assert proc.returncode == 0, proc.stdout + proc.stderr
        assert (foreign / "SKILL.md").read_text() == "mine\n", "覆盖了用户真实目录"
        assert (agy_foreign / "SKILL.md").read_text() == "agy-mine\n", "覆盖了 Antigravity 用户真实目录"
        if posix_links:
            assert (common_home / ".claude/skills/verification").samefile(outside), "覆盖了用户手工链接"
            assert (common_home / ".gemini/config/skills/verification").samefile(outside), "覆盖了 Antigravity 手工链接"
        link = common_home / ".claude/skills/consolidator"
        agy_link = common_home / ".gemini/config/skills/consolidator"
        assert link.is_symlink() == posix_links and (link / "SKILL.md").read_text() == "consolidator\n"
        assert agy_link.is_symlink() == posix_links and (agy_link / "SKILL.md").read_text() == "consolidator\n"
        assert not list(common_home.glob(".claude/agents")), "未选 Claude 也装了审查代理"
        touched = [p for p in (".pi", ".codex", ".config/opencode", ".dsh") if (common_home / p).exists()]
        assert not touched and not (common_home / ".local/share/agent-skills/dsh/home").exists(), touched
        assert not (common_home / ".gemini/config/skills.json").exists()
        assert (common_home / ".gemini/config/skills/plan-execute/SKILL.md").is_file()
        assert (common_home / ".gemini/config/skills/plan-execute/references/orca.md").is_file()
        assert (common_home / ".gemini/config/skills/plan-execute/references/native-subagent.md").is_file()
        assert (common_home / ".gemini/config/skills/plan-execute/references/t3.md").is_file()
        assert (common_home / ".gemini/config/skills/verification-setup/SKILL.md").is_file()
        assert (common_home / ".gemini/config/skills/goal-run/SKILL.md").is_file()
        assert (common_home / ".gemini/config/skills/goal-explore/SKILL.md").is_file()
        first = agy_link.lstat().st_mtime_ns, link.lstat().st_mtime_ns
        proc = common()
        assert proc.returncode == 0 and "linked:" not in proc.stdout, proc.stdout
        assert (agy_link.lstat().st_mtime_ns, link.lstat().st_mtime_ns) == first, "公共模式重跑不幂等"

        # 改跑单一 Pi 入口不能把预置的两个发现目录当成选择 Claude/Antigravity。
        proc = common({"AGENT_SKILLS_COMMON": "0", "AGENTS_TAIL_HOST": "pi", "AGENTS_TAIL": "1"})
        assert proc.returncode == 0 and (common_home / '.pi/agent/AGENTS.md').exists()
        assert not any((common_home / rel).exists() for rel in ('.claude/agents', '.claude/CLAUDE.md', '.gemini/AGENTS.md'))

        proc = common({"AGENT_SKILLS_CLAUDE_ROLES": "1"})
        assert proc.returncode == 0 and (common_home / ".claude/agents/verification-reviewer.md").is_file()
        assert (common_home / ".claude/agents/consolidation-reviewer.md").is_file()
        assert (common_home / ".claude/agents/unslop-reviewer.md").is_file()
        print("PASS 公共模式:轻量发现、不覆盖他源同名 Skill、未选不装代理、前后幂等")

        # 复制回退(Windows Git Bash):上轮拷进 Claude / Antigravity 目录的受管副本随仓库升级，独立内容保留。
        copy_home = tmp / "copy-home"
        fake_bin = tmp / "fake-win-bin"
        fake_bin.mkdir()
        (fake_bin / "uname").write_text("#!/usr/bin/env bash\nprintf 'MINGW64_NT-10.0\\n'\n", encoding="utf-8", newline="\n")
        (fake_bin / "uname").chmod(0o755)
        (copy_home / ".claude/skills/verification").mkdir(parents=True)
        (copy_home / ".claude/skills/verification/SKILL.md").write_text("mine\n", encoding="utf-8")
        (copy_home / ".gemini/config/skills/verification").mkdir(parents=True)
        (copy_home / ".gemini/config/skills/verification/SKILL.md").write_text("agy-mine\n", encoding="utf-8")
        copy_env = with_win_env({"HOME": str(copy_home), "PATH": f"{fake_bin}{os.pathsep}{os.environ['PATH']}", "EXT_VER": "v1"})
        proc = common(copy_env)
        assert proc.returncode == 0 and "copied:" in proc.stdout, proc.stdout + proc.stderr
        mirrored = copy_home / ".claude/skills/consolidator"
        agy_mirrored = copy_home / ".gemini/config/skills/consolidator"
        assert mirrored.is_dir() and not mirrored.is_symlink()
        assert agy_mirrored.is_dir() and not agy_mirrored.is_symlink()
        assert (copy_home / ".gemini/config/skills/ext-demo/SKILL.md").read_text() == "v1\n"
        commit(repo, "skills/base/consolidator/SKILL.md", "consolidator v2\n")
        proc = common({**copy_env, "EXT_VER": "v2"})
        assert proc.returncode == 0, proc.stdout + proc.stderr
        assert (mirrored / "SKILL.md").read_text() == "consolidator v2\n", "受管副本没有随仓库升级"
        assert (agy_mirrored / "SKILL.md").read_text() == "consolidator v2\n", "Antigravity 受管副本没有随仓库升级"
        assert (copy_home / ".claude/skills/ext-demo/SKILL.md").read_text() == "v2\n", "Claude 外部受管副本未随更新升级"
        assert (copy_home / ".gemini/config/skills/ext-demo/SKILL.md").read_text() == "v2\n", "Antigravity 外部受管副本未随更新升级"
        assert (copy_home / ".claude/skills/verification/SKILL.md").read_text() == "mine\n"
        assert (copy_home / ".gemini/config/skills/verification/SKILL.md").read_text() == "agy-mine\n"
        assert "kept:" in proc.stderr and "verification" in proc.stderr, proc.stderr
        commit(repo, "skills/base/consolidator/SKILL.md", "consolidator\n")
        print("PASS 复制回退:受管副本随仓库升级，独立真实目录保留并说明")

        if posix_links:
            moved = tmp / "moved"; real_claude = moved / ".claude"
            (real_claude / 'skills').mkdir(parents=True)
            link_home = tmp / "link-home"; link_home.mkdir()
            (link_home / ".claude").symlink_to(real_claude, target_is_directory=True)
            for name in ('demo', 'verification'):
                (real_claude / 'skills' / name).symlink_to('../../.agents/skills/' + name)
            other = moved / '.agents/skills/verification'; other.mkdir(parents=True)
            proc = common({"HOME": str(link_home)})
            assert proc.returncode == 0, proc.stdout + proc.stderr
            assert (real_claude / 'skills/demo').samefile(link_home / '.agents/skills/demo')
            assert (real_claude / 'skills/verification').samefile(other), '有效的同拼写相对链接不得替换'

        # 只选 base 也让原有其他组在自定义的 Claude 配置目录可见。
        cold_home = tmp / "cold-home"
        (cold_home / ".agents/skills/light-chart").mkdir(parents=True)
        (cold_home / ".agents/skills/light-chart/SKILL.md").write_text("chart\n", encoding="utf-8")
        proc = common({"HOME": str(cold_home), "CLAUDE_CONFIG_DIR": str(cold_home / "cfg dir")})
        assert proc.returncode == 0, proc.stdout + proc.stderr
        assert (cold_home / "cfg dir/skills/light-chart/SKILL.md").read_text() == "chart\n"
        assert not (cold_home / ".claude").exists()
        print("PASS 公共模式:自定义 Claude 目录可发现原来已装的其他组 Skill")

        # 6c) --sync-host:只同步一个宿主的公共块，目录不存在也创建；原 --sync-global 不变。
        tail_home = tmp / "host-home"
        tail_home.mkdir()
        tail_env = {k: v for k, v in os.environ.items() if not k.startswith(("PI_", "CLAUDE_", "CODEX_", "DSH_", "OPENCODE_", "XDG_", "AGENTS_"))}
        tail_env.update(HOME=str(tail_home), USERPROFILE=str(tmp / 'isolated-windows-profile'), XDG_DATA_HOME=str(tail_home / ".local/share"))
        tail = str(repo / "scripts/migrate-agents-tail.py")

        def sync(*args, **env_extra):
            return subprocess.run([sys.executable, tail, *args], capture_output=True, text=True,
                                  env=dict(tail_env, **env_extra), stdin=subprocess.DEVNULL,
                                  timeout=60, check=False)
        assert sync("--sync-host", "codex").returncode == 0
        assert (tail_home / ".codex/AGENTS.md").read_text().count("TEST-BLOCK") == 1
        (tail_home / ".codex/AGENTS.md").unlink()
        (tail_home / ".codex/AGENTS.override.md").write_text("KEEP\n", encoding="utf-8")
        assert sync("--sync-host", "codex").returncode != 0
        assert not (tail_home / ".codex/AGENTS.md").exists(), "Codex 非空 override 被绕过"
        assert (tail_home / ".codex/AGENTS.override.md").read_text() == "KEEP\n"
        (tail_home / ".codex/AGENTS.override.md").unlink()
        proc = sync("--sync-host", "pi")
        assert proc.returncode == 0, proc.stdout + proc.stderr
        pi_rules = tail_home / ".pi/agent/AGENTS.md"
        assert pi_rules.read_text().count("TEST-BLOCK") == 1
        assert not (tail_home / ".claude").exists() and not (tail_home / ".codex/AGENTS.md").exists()
        before = pi_rules.read_bytes()
        assert sync("--sync-host", "pi").returncode == 0 and pi_rules.read_bytes() == before
        assert sync("--sync-host", "antigravity").returncode == 0
        assert (tail_home / ".gemini/AGENTS.md").read_text().count("TEST-BLOCK") == 1
        assert sync("--sync-global").returncode == 0
        assert (tail_home / ".pi/agent/AGENTS.md").read_bytes() == before, "--sync-global 改动了已同步文件"
        assert not (tail_home / ".dsh").exists(), "--sync-global 不该创建未配置宿主"
        assert sync("--sync-host", "pi", "--apply").returncode != 0
        # 自定义 Claude 目录、已有软链都保留，不写穿
        claude_root = tail_home / "cfg dir"
        assert sync('--sync-host', 'claude', CLAUDE_CONFIG_DIR='~/cfg dir').returncode == 0
        assert (claude_root / 'CLAUDE.md').is_file()
        if posix_links:
            (claude_root / 'CLAUDE.md').unlink()
            (claude_root / "CLAUDE.md").symlink_to(tail_home / "real-claude.md")
            assert sync("--sync-host", "claude", CLAUDE_CONFIG_DIR=str(claude_root)).returncode != 0
            assert (claude_root / "CLAUDE.md").is_symlink() and not (tail_home / "real-claude.md").exists()
        assert sync("--sync-host", "dsh").returncode == 0
        # 无受管 DSH home 时落到 ~/.dsh，不凭空创建受管目录
        assert (tail_home / ".dsh/AGENTS.md").read_text().count("TEST-BLOCK") == 1
        assert not (tail_home / ".local/share/agent-skills/dsh").exists()
        print("PASS --sync-host:单宿主写入、缺目录也创建、幂等；--sync-global 保持原探测语义")

        # 6d) --antigravity-mcp:复用本机 web/codegraph/claude-mem，保留自定义项并桥接 T3 隔离目录。
        mcp_home = tmp / "agy-mcp-home"
        mcp_bin = tmp / "agy-mcp-empty-bin"
        mcp_home.mkdir()
        mcp_bin.mkdir()
        mcp_cfg = mcp_home / ".gemini/config/mcp_config.json"
        assert sync("--antigravity-mcp", HOME=str(mcp_home), PATH=str(mcp_bin), MCPHUB_HOST="").returncode == 0
        assert not mcp_cfg.exists(), "无可用基础 MCP 时不应生成空 mcp_config.json"
        mcp_cfg.parent.mkdir(parents=True)
        mcp_cfg.write_bytes(b"")  # T3 常见初始 0 字节文件
        (mcp_home / ".pi/agent").mkdir(parents=True)
        (mcp_home / ".pi/agent/mcp.json").write_text(json.dumps({
            "mcpServers": {
                "web": {
                    "url": "https://mcp.example.test/mcp/web",
                    "headers": {"X-Suite": "ok", "X-Skip": "<YOUR_TOKEN>"},
                }
            }
        }), encoding="utf-8")
        ext = ".exe" if os.name == "nt" else ""
        cg_bin = mcp_home / f".local/bin/codegraph{ext}"
        cg_bin.parent.mkdir(parents=True)
        cg_bin.write_text("#!/bin/sh\nexit 0\n", encoding="utf-8")
        cg_bin.chmod(0o755)
        node_bin = mcp_home / f".local/share/pi-node/current/bin/node{ext}"
        node_bin.parent.mkdir(parents=True)
        node_bin.write_text("#!/bin/sh\nexit 0\n", encoding="utf-8")
        node_bin.chmod(0o755)
        fake_bun = mcp_bin / f"bun{ext}"
        fake_bun.write_text("#!/bin/sh\nexit 0\n", encoding="utf-8")
        fake_bun.chmod(0o755)
        (mcp_home / ".config/opencode").mkdir(parents=True)
        (mcp_home / ".config/opencode/opencode.json").write_text(json.dumps({
            "mcp": {"servers": {"claude-mem": {"command": [str(fake_bun), "legacy.js"]}}}
        }), encoding="utf-8")
        mem_script = mcp_home / ".claude/plugins/marketplaces/thedotmack/plugin/scripts/mcp-server.cjs"
        mem_script.parent.mkdir(parents=True)
        mem_script.write_text("// stub\n", encoding="utf-8")
        t3_clean = mcp_home / ".t3/userdata/providers/antigravity/prof-clean/config/mcp_config.json"
        t3_clean.parent.mkdir(parents=True)
        t3_clean.write_bytes(b"")
        t3_custom = mcp_home / ".t3/userdata/providers/antigravity/prof-custom/config/mcp_config.json"
        t3_custom.parent.mkdir(parents=True)
        custom_t3_raw = json.dumps({"mcpServers": {"t3-only": {"command": "echo"}}})
        t3_custom.write_text(custom_t3_raw, encoding="utf-8")
        proc = sync("--antigravity-mcp", HOME=str(mcp_home), PATH=str(mcp_bin), MCPHUB_HOST="")
        assert proc.returncode == 0, proc.stdout + proc.stderr
        parsed_mcp = json.loads(mcp_cfg.read_text(encoding="utf-8"))
        assert set(parsed_mcp["mcpServers"]) == {"web", "codegraph", "claude-mem"}, parsed_mcp
        assert parsed_mcp["mcpServers"]["web"] == {
            "url": "https://mcp.example.test/mcp/web",
            "headers": {"X-Suite": "ok"},
        }
        assert parsed_mcp["mcpServers"]["codegraph"] == {"command": str(cg_bin), "args": ["serve", "--mcp"]}
        assert parsed_mcp["mcpServers"]["claude-mem"] == {"command": str(node_bin), "args": [str(mem_script)]}
        if os.name != "nt":
            assert (mcp_cfg.stat().st_mode & 0o777) == 0o600
        if posix_links:
            assert t3_clean.is_symlink() and t3_clean.samefile(mcp_cfg)
        else:
            assert t3_clean.read_bytes() == mcp_cfg.read_bytes()
        assert t3_custom.read_text(encoding="utf-8") == custom_t3_raw and "保留 T3 独立 MCP 配置" in proc.stderr
        # 已启用官方 claude-mem 原生插件时，移除全局受管重复项并避免双份加载；插件显式禁用则回退全局项。
        plugin_dir = mcp_home / ".gemini/config/plugins/claude-mem"
        plugin_dir.mkdir(parents=True)
        (plugin_dir / "plugin.json").write_text('{"name":"claude-mem"}\n', encoding="utf-8")
        (plugin_dir / "mcp_config.json").write_text(
            json.dumps({"mcpServers": {"claude-mem": {"command": str(node_bin), "args": [str(mem_script)]}}}),
            encoding="utf-8",
        )
        assert sync("--antigravity-mcp", HOME=str(mcp_home), PATH=str(mcp_bin), MCPHUB_HOST="").returncode == 0
        assert "claude-mem" not in json.loads(mcp_cfg.read_text(encoding="utf-8"))["mcpServers"], "插件已启用仍保留重复全局 claude-mem"
        # 仅含受管 claude-mem 一项时也能正常清空写回，不因 servers 为空提前跳过。
        solo_plugin_home = tmp / "agy-solo-plugin-home"
        solo_plugin_home.mkdir()
        solo_mcp = solo_plugin_home / ".gemini/config/mcp_config.json"
        solo_mcp.parent.mkdir(parents=True)
        solo_mcp.write_text(json.dumps({"mcpServers": {"claude-mem": {"command": str(node_bin), "args": [str(mem_script)]}}}), encoding="utf-8")
        solo_plug = solo_plugin_home / ".gemini/config/plugins/claude-mem"
        solo_plug.mkdir(parents=True)
        (solo_plug / "plugin.json").write_text('{"name":"claude-mem"}\n', encoding="utf-8")
        (solo_plug / "mcp_config.json").write_text(json.dumps({"mcpServers": {"claude-mem": {"command": str(node_bin), "args": [str(mem_script)]}}}), encoding="utf-8")
        assert sync("--antigravity-mcp", HOME=str(solo_plugin_home), PATH=str(mcp_bin), MCPHUB_HOST="").returncode == 0
        assert json.loads(solo_mcp.read_text(encoding="utf-8"))["mcpServers"] == {}, "单项受管重复 claude-mem 未清掉"
        # 损坏的 plugin.json 或空插件 mcp_config.json 不得误判为已启用插件。
        (plugin_dir / "plugin.json").write_text("{broken", encoding="utf-8")
        assert sync("--antigravity-mcp", HOME=str(mcp_home), PATH=str(mcp_bin), MCPHUB_HOST="").returncode == 0
        assert "claude-mem" in json.loads(mcp_cfg.read_text(encoding="utf-8"))["mcpServers"], "损坏 plugin.json 时未回退全局 claude-mem"
        (plugin_dir / "plugin.json").write_text('{"name":"claude-mem"}\n', encoding="utf-8")
        (plugin_dir / "mcp_config.json").write_text('{"mcpServers":{}}\n', encoding="utf-8")
        assert sync("--antigravity-mcp", HOME=str(mcp_home), PATH=str(mcp_bin), MCPHUB_HOST="").returncode == 0
        assert "claude-mem" in json.loads(mcp_cfg.read_text(encoding="utf-8"))["mcpServers"], "空插件 mcp_config.json 时未回退全局 claude-mem"
        (plugin_dir / "mcp_config.json").write_text(
            json.dumps({"mcpServers": {"claude-mem": {"command": str(node_bin), "args": [str(mem_script)]}}}),
            encoding="utf-8",
        )
        # 预规范化：旧全局受管条目含符号链接 Node 路径时更新为 process.execPath，避免官方安装器升级死锁；自定义条目保持不动。
        mcp_cfg.write_text(json.dumps({
            "mcpServers": {
                "claude-mem": {"command": "/legacy/symlink/node", "args": [str(mem_script)]},
            }
        }), encoding="utf-8")
        assert sync("--antigravity-claude-mem-prep", str(node_bin), HOME=str(mcp_home), PATH=str(mcp_bin)).returncode == 0
        assert json.loads(mcp_cfg.read_text(encoding="utf-8"))["mcpServers"]["claude-mem"]["command"] == str(node_bin)
        mcp_cfg.write_text(json.dumps({
            "mcpServers": {
                "claude-mem": {"command": "/legacy/custom/node", "args": [str(mem_script)], "env": {"X": "1"}},
            }
        }), encoding="utf-8")
        assert sync("--antigravity-claude-mem-prep", str(node_bin), HOME=str(mcp_home), PATH=str(mcp_bin)).returncode == 0
        assert json.loads(mcp_cfg.read_text(encoding="utf-8"))["mcpServers"]["claude-mem"]["command"] == "/legacy/custom/node"
        mcp_cfg.write_text(json.dumps({"mcpServers": {"web": {"url": "https://mcp.example.test/mcp/web"}}}), encoding="utf-8")
        agy_cfg = mcp_home / ".gemini/config/config.json"
        agy_cfg.write_text('{"plugins":{"claude-mem":{"enabled":false}}}\n', encoding="utf-8")
        assert sync("--antigravity-mcp", HOME=str(mcp_home), PATH=str(mcp_bin), MCPHUB_HOST="").returncode == 0
        assert json.loads(mcp_cfg.read_text(encoding="utf-8"))["mcpServers"]["claude-mem"] == {
            "command": str(node_bin), "args": [str(mem_script)],
        }, "插件禁用时未回退全局 claude-mem"
        agy_cfg.write_text('{"plugins":{"claude-mem":{"enabled":true}}}\n', encoding="utf-8")
        # 自定义 MCP（含全局与 T3 同名独立 MCP、stdio web 桥、自定义 claude-mem）与 npm .cmd shim 解析。
        cg_bin.unlink()
        cg_cmd = mcp_bin / "codegraph.cmd"
        cg_cmd.write_text("@echo off\n", encoding="utf-8")
        cg_cmd.chmod(0o755)
        cg_shim = mcp_bin / "node_modules/@colbymchenry/codegraph/npm-shim.js"
        cg_shim.parent.mkdir(parents=True)
        cg_shim.write_text("// shim\n", encoding="utf-8")
        t3_same_custom = mcp_home / ".t3/userdata/providers/antigravity/prof-same/config/mcp_config.json"
        t3_same_custom.parent.mkdir(parents=True)
        same_custom_raw = json.dumps({"mcpServers": {"custom-local": {"command": "t3-isolated-db"}}})
        t3_same_custom.write_text(same_custom_raw, encoding="utf-8")
        custom_cfg = {
            "mcpServers": {
                "custom-local": {"command": "global-db"},
                "web": {"command": "npx", "args": ["-y", "mcp-remote", "https://bridge.example.test"]},
                "claude-mem": {"command": "custom-mem", "args": ["--custom"]},
            }
        }
        mcp_cfg.write_text(json.dumps(custom_cfg), encoding="utf-8")
        proc2 = sync("--antigravity-mcp", HOME=str(mcp_home), PATH=str(mcp_bin), MCPHUB_HOST="override.example.test")
        assert proc2.returncode == 0, proc2.stdout + proc2.stderr
        parsed_mcp2 = json.loads(mcp_cfg.read_text(encoding="utf-8"))
        assert parsed_mcp2["mcpServers"]["web"] == custom_cfg["mcpServers"]["web"], "stdio web 桥被注入冲突 url"
        assert parsed_mcp2["mcpServers"]["claude-mem"] == custom_cfg["mcpServers"]["claude-mem"], "自定义 claude-mem 被覆盖"
        assert parsed_mcp2["mcpServers"]["codegraph"] == {"command": str(node_bin), "args": [str(cg_shim), "serve", "--mcp"]}
        assert t3_same_custom.read_text(encoding="utf-8") == same_custom_raw and not t3_same_custom.is_symlink()
        assert "prof-same" in proc2.stderr
        saved_mcp_bytes = mcp_cfg.read_bytes()
        proc3 = sync("--antigravity-mcp", HOME=str(mcp_home), PATH=str(mcp_bin), MCPHUB_HOST="override.example.test")
        assert proc3.returncode == 0 and mcp_cfg.read_bytes() == saved_mcp_bytes
        runtime_env = {"HOME": str(mcp_home), "PATH": str(mcp_bin), "AGENT_RUNTIME_NODE": str(node_bin),
                       "AGENT_RUNTIME_STDIO": str(ROOT / "agent-runtime/stdio.mjs")}
        assert sync("--antigravity-mcp", **runtime_env).returncode == 0
        registered = json.loads(mcp_cfg.read_text(encoding="utf-8"))["mcpServers"]
        entry = registered.pop("agent_runtime")
        assert registered == parsed_mcp2["mcpServers"]
        assert entry["args"] == [runtime_env["AGENT_RUNTIME_STDIO"], "antigravity"]
        assert entry["tools"]["runtime_wait"] == {"background": "always", "eager": True}
        saved = mcp_cfg.read_bytes()
        runtime_env["AGENT_RUNTIME_STDIO"] = str(mem_script)
        assert sync("--antigravity-mcp", **runtime_env).returncode != 0 and mcp_cfg.read_bytes() == saved
        mcp_cfg.write_text("{broken", encoding="utf-8")
        assert sync("--antigravity-mcp", HOME=str(mcp_home), PATH=str(mcp_bin)).returncode != 0
        assert mcp_cfg.read_text(encoding="utf-8") == "{broken"
        if posix_links:
            fnm_home = tmp / "fnm-home"
            real_fnm_node = fnm_home / ".local/share/fnm/node-versions/v24.21.0/installation/bin/node"
            real_fnm_node.parent.mkdir(parents=True)
            real_fnm_node.write_text("#!/usr/bin/env bash\nexit 0\n", encoding="utf-8")
            real_fnm_node.chmod(0o755)
            multi_bin = fnm_home / ".local/state/fnm_multishells/999_0/bin"
            multi_bin.mkdir(parents=True)
            (multi_bin / "node").symlink_to(real_fnm_node)
            fnm_cg = fnm_home / "cg-bin"
            fnm_cg.mkdir()
            (fnm_cg / "node_modules/@colbymchenry/codegraph").mkdir(parents=True)
            (fnm_cg / "node_modules/@colbymchenry/codegraph/npm-shim.js").write_text("// shim\n", encoding="utf-8")
            (fnm_cg / "codegraph").symlink_to(fnm_cg / "node_modules/@colbymchenry/codegraph/npm-shim.js")
            fnm_mem = fnm_home / ".claude/plugins/marketplaces/thedotmack/plugin/scripts/mcp-server.cjs"
            fnm_mem.parent.mkdir(parents=True)
            fnm_mem.write_text("// stub\n", encoding="utf-8")
            proc_fnm = sync("--antigravity-mcp", HOME=str(fnm_home), PATH=f"{multi_bin}:{fnm_cg}", MCPHUB_HOST="")
            assert proc_fnm.returncode == 0, proc_fnm.stdout + proc_fnm.stderr
            parsed_fnm = json.loads((fnm_home / ".gemini/config/mcp_config.json").read_text(encoding="utf-8"))
            mem_cmd = parsed_fnm["mcpServers"]["claude-mem"]["command"]
            assert "fnm_multishells" not in mem_cmd and mem_cmd == str(real_fnm_node.resolve()), parsed_fnm
        print("PASS --antigravity-mcp:合并基础 MCP、保留自定义配置、0600 权限并安全桥接 T3")

        py_shim = (
            'if ! python3 -c pass >/dev/null 2>&1; then\n'
            f'  python3() {{ "$(cygpath -u {shlex.quote(sys.executable)} 2>/dev/null || printf %s {shlex.quote(sys.executable)})" "$@"; }}\n'
            'fi\n'
        )
        # 7) Pi 本地路径包：真实 Pi 会把绝对安装路径写成相对 agent dir 的 source。
        agent = tmp / "relative-agent"
        source = tmp / "relative-src"
        agent.mkdir()
        source.mkdir()
        (agent / "settings.json").write_text('{"packages": ["../relative-src"]}\n', encoding="utf-8")
        probe = tmp / "pkg-installed.sh"
        probe.write_text(
            "set -euo pipefail\n" + py_shim + "IS_WIN=0\nnpath() { printf '%s' \"$1\"; }\n"
            f"AGENT_DIR={shlex.quote(str(agent))}\nSETTINGS={shlex.quote(str(agent / 'settings.json'))}\n"
            + function(ROOT / "pi-setup.sh", "pkg_installed")
            + "\npkg_installed \"$1\"\n",
            encoding="utf-8", newline="\n")
        found = subprocess.run(["bash", str(probe), str(source)], capture_output=True, text=True, check=False)
        assert found.returncode == 0, found.stdout + found.stderr
        missing = subprocess.run(["bash", str(probe), str(tmp / "other")], capture_output=True, text=True, check=False)
        assert missing.returncode == 1, missing.stdout + missing.stderr
        relative_probe = tmp / "pkg-installed-relative-agent.sh"
        relative_probe.write_text(probe.read_text(encoding="utf-8").replace(
            f"AGENT_DIR={shlex.quote(str(agent))}", "AGENT_DIR=relative-agent"), encoding="utf-8", newline="\n")
        found = subprocess.run(["bash", str(relative_probe), str(source)], capture_output=True,
                               text=True, cwd=tmp, check=False)
        assert found.returncode == 0, found.stdout + found.stderr
        pi_text = (ROOT / "pi-setup.sh").read_text(encoding="utf-8")
        assert 'pi_install "$REPO_PI_SPEC"' in pi_text
        assert 'old_spec="git:github.com/brilliantrough/agent-skills"' in pi_text
        assert 'remove "$old_spec"' in pi_text
        print("PASS Pi 本地路径包:相对 source 可识别，旧 git 登记有退役入口")
        if os.name != "nt":
            runtime_home = tmp / "runtime-home"
            current_bin = runtime_home / ".local/share/pi-node/current/bin"
            current_bin.mkdir(parents=True)
            for name in ("pi", "node"):
                (current_bin / name).write_text("#!/usr/bin/env bash\nexit 0\n", encoding="utf-8", newline="\n")
                (current_bin / name).chmod(0o755)
            prefix_probe = tmp / "pi-prefix.sh"
            prefix_probe.write_text(pi_text.split("ask() {", 1)[0]
                                    + "\nprintf 'AGENT=%s\\nPI=%s\\nNODE=%s\\n' \"$AGENT_DIR\" \"$(command -v pi)\" \"$(command -v node)\"\n",
                                    encoding="utf-8", newline="\n")
            prefix_env = dict(os.environ, HOME=str(runtime_home), PI_CODING_AGENT_DIR="agent")
            prefixed = subprocess.run(["bash", str(prefix_probe)], capture_output=True, text=True,
                                      env=prefix_env, cwd=tmp, check=False)
            assert prefixed.returncode == 0, prefixed.stdout + prefixed.stderr
            assert f"AGENT={tmp / 'agent'}" in prefixed.stdout
            assert f"PI={current_bin / 'pi'}" in prefixed.stdout and f"NODE={current_bin / 'node'}" in prefixed.stdout
            print("PASS Pi 前置环境:current Node 与相对 agent dir 在计划前归一化")

        # 8) staged Pi 包：从本地树复制运行资产，npm 只在首次/lock 变化时运行，候选树零依赖写入。
        for name in ("pi", "context-rewrite", "image-gen", "gpu-watch"):
            (repo / name).mkdir()
        (repo / "agent-runtime").mkdir()
        for name in ("client", "control", "security", "paths"):
            shutil.copy2(ROOT / f"agent-runtime/{name}.mjs", repo / "agent-runtime")
        (repo / "pi/extensions/ui").mkdir(parents=True)
        (repo / "pi/extensions/ui/index.ts").write_text("export {};\n", encoding="utf-8")
        link_probe = tmp / "link-dev-types.sh"
        link_probe.write_text(
            "set -euo pipefail\nIS_WIN=0\n"
            + f'SOURCE_ROOT="$(cd {shlex.quote(str(repo))} && pwd -P)"\n'
            + function(ROOT / "pi-setup.sh", "link_dev_types") + "\nlink_dev_types\n",
            encoding="utf-8", newline="\n")
        linked = subprocess.run(["bash", str(link_probe)], capture_output=True, text=True, cwd=repo, check=False)
        assert linked.returncode == 0 and "候选源码树只读" in linked.stdout, linked.stdout + linked.stderr
        assert not (repo / "node_modules").exists()
        if posix_links:
            managed_agent = tmp / "managed-agent"
            managed_rel = managed_agent / "install/releases/0.68.0/node_modules"
            (managed_rel / "@earendil-works/pi-coding-agent").mkdir(parents=True)
            (managed_rel / "@earendil-works/pi-tui").mkdir(parents=True)
            (managed_rel / "@types/node").mkdir(parents=True)
            (managed_agent / "install/current-version").write_text("0.68.0\n", encoding="utf-8")
            (managed_agent / "bin").mkdir(parents=True)
            (managed_agent / "bin/pi").write_text("#!/usr/bin/env sh\nexit 0\n", encoding="utf-8", newline="\n")
            (managed_agent / "bin/pi").chmod(0o755)
            dev_work = tmp / "dev-work"
            (dev_work / "pi/extensions/ui").mkdir(parents=True)
            (dev_work / "pi/extensions/ui/index.ts").write_text("export {};\n", encoding="utf-8")
            managed_probe = tmp / "link-managed.sh"
            managed_probe.write_text(
                f"set -euo pipefail\nIS_WIN=0\nHOME={shlex.quote(str(tmp / 'empty-home'))}\n"
                f"SOURCE_ROOT={shlex.quote(str(repo))}\nAGENT_DIR={shlex.quote(str(managed_agent))}\n"
                f"PI_BIN={shlex.quote(str(managed_agent / 'bin/pi'))}\n"
                + function(ROOT / "pi-setup.sh", "link_dev_types") + "\nlink_dev_types\n",
                encoding="utf-8", newline="\n")
            m_linked = subprocess.run(["bash", str(managed_probe)], capture_output=True, text=True, cwd=dev_work, check=False)
            assert m_linked.returncode == 0, m_linked.stdout + m_linked.stderr
            assert (dev_work / "node_modules/@earendil-works/pi-coding-agent").resolve() == (managed_rel / "@earendil-works/pi-coding-agent").resolve()
            assert (dev_work / "node_modules/@earendil-works/pi-tui").resolve() == (managed_rel / "@earendil-works/pi-tui").resolve()
            assert (dev_work / "node_modules/@types/node").resolve() == (managed_rel / "@types/node").resolve()
        (repo / "package.json").write_text('{"name":"agent-skills","dependencies":{"acp-kernel":"0.0.101"}}\n', encoding="utf-8")
        (repo / "package-lock.json").write_text('{"lockfileVersion":3}\n', encoding="utf-8")
        npm_log = tmp / "npm.log"
        fake_bin = tmp / "fake-bin"
        fake_bin.mkdir()
        (fake_bin / "npm").write_text(
            '#!/usr/bin/env bash\nmkdir -p node_modules/acp-kernel\nprintf "%s\\n" "$*" >> "$NPM_LOG"\n',
            encoding="utf-8", newline="\n")
        (fake_bin / "npm").chmod(0o755)
        vendor = tmp / "pi-agent/vendor/agent-skills"
        prepare = tmp / "prepare-pi.sh"
        prepare.write_text(
            "set -euo pipefail\n" + py_shim + "IS_WIN=0\nnpath() { printf '%s' \"$1\"; }\n"
            f"AGENT_DIR={shlex.quote(str(tmp / 'pi-agent'))}\nSOURCE_ROOT={shlex.quote(str(repo))}\n"
            "REPO_PI_SPEC=\"$AGENT_DIR/vendor/agent-skills\"\n"
            "REPO_PI_PKG=\"$REPO_PI_SPEC\"\nPLAN_PI_PKGS=1\nPLAN_PI_UPDATE=0\nPLAN_WRITE_CFG=1\n"
            + function(ROOT / "pi-setup.sh", "prepare_repo_pi_pkg")
            + "\nprepare_repo_pi_pkg\nprepare_repo_pi_pkg\n",
            encoding="utf-8", newline="\n")
        env = dict(os.environ, PATH=f"{fake_bin}{os.pathsep}{os.environ['PATH']}", NPM_LOG=str(npm_log))
        staged = subprocess.run(["bash", str(prepare)], capture_output=True, text=True, env=env, check=False)
        assert staged.returncode == 0, staged.stdout + staged.stderr
        assert (vendor / "node_modules/acp-kernel").is_dir()
        assert (vendor / "agent-runtime/client.mjs").is_file()
        assert not (repo / "node_modules").exists(), "候选工作树被写入依赖"
        assert len(npm_log.read_text(encoding="utf-8").splitlines()) == 1, "lock 未变时不应重复 npm ci"
        assert not list((tmp / "pi-agent/vendor").glob("agent-skills.bak-*")), "同内容重跑不应制造备份"
        # lock 变化必须重新安装；紧随的第二次相同运行仍保持幂等。
        (repo / "package-lock.json").write_text('{"lockfileVersion":3,"changed":true}\n', encoding="utf-8")
        staged = subprocess.run(["bash", str(prepare)], capture_output=True, text=True, env=env, check=False)
        assert staged.returncode == 0, staged.stdout + staged.stderr
        assert len(npm_log.read_text(encoding="utf-8").splitlines()) == 2, "lock 变化未触发 npm ci"
        assert len(list((tmp / "pi-agent/vendor").glob("agent-skills.bak-*"))) == 1
        # 已删除的 output-store 随受管目录刷新退役；历史快照不动，第二次运行保持 unchanged。
        legacy = vendor / "context-rewrite/output-store.mjs"
        legacy.write_text("legacy\n", encoding="utf-8")
        snapshots = tmp / "context-output"
        snapshots.mkdir()
        (snapshots / "keep.txt").write_text("keep\n", encoding="utf-8")
        staged = subprocess.run(["bash", str(prepare)], capture_output=True, text=True, env=env, check=False)
        assert staged.returncode == 0 and not legacy.exists(), staged.stdout + staged.stderr
        assert (snapshots / "keep.txt").read_text(encoding="utf-8") == "keep\n"
        assert "unchanged: 本仓库 Pi 本地包" in staged.stdout
        assert len(list((tmp / "pi-agent/vendor").glob("agent-skills.bak-*"))) == 2
        # 缺件或源码目录软链都必须失败并保留旧副本，不能删除候选依赖。
        before = (vendor / "package-lock.json").read_bytes()
        (repo / "pi").rename(repo / "pi-real")
        failed = subprocess.run(["bash", str(prepare)], capture_output=True, text=True, env=env, check=False)
        assert failed.returncode != 0 and (vendor / "package-lock.json").read_bytes() == before
        (repo / "pi-real/node_modules").mkdir()
        (repo / "pi-real/node_modules/keep").write_text("keep", encoding="utf-8")
        try:
            (repo / "pi").symlink_to(repo / "pi-real", target_is_directory=True)
        except OSError as e:
            (repo / "pi-real/node_modules/keep").unlink()
            (repo / "pi-real/node_modules").rmdir()
            (repo / "pi-real").rename(repo / "pi")
            print(f"SKIP Pi 软链防护回归（无 symlink 权限: {e.__class__.__name__}）")
        else:
            failed = subprocess.run(["bash", str(prepare)], capture_output=True, text=True, env=env, check=False)
            assert failed.returncode != 0 and (repo / "pi-real/node_modules/keep").is_file()
            (repo / "pi").unlink()
            (repo / "pi-real").rename(repo / "pi")
            # vendor 父链接指回候选时，拒绝在任何依赖写入前停止。
            linked_agent = tmp / "linked-agent"
            linked_agent.mkdir()
            (linked_agent / "vendor").symlink_to(repo, target_is_directory=True)
            linked_prepare = tmp / "prepare-pi-linked.sh"
            linked_prepare.write_text(prepare.read_text(encoding="utf-8").replace(
                f"AGENT_DIR={shlex.quote(str(tmp / 'pi-agent'))}", f"AGENT_DIR={shlex.quote(str(linked_agent))}"), encoding="utf-8", newline="\n")
            failed = subprocess.run(["bash", str(linked_prepare)], capture_output=True, text=True, env=env, check=False)
            assert failed.returncode != 0 and not (repo / "node_modules").exists()
            # 已装副本继承的清单软链必须先解除，复制新清单不得写穿候选文件。
            for name in ("package.json", "package-lock.json"):
                candidate_file = repo / f"candidate-{name}"
                candidate_file.write_text('{"untouched":true}\n', encoding="utf-8")
                (vendor / name).unlink()
                (vendor / name).symlink_to(candidate_file)
            staged = subprocess.run(["bash", str(prepare)], capture_output=True, text=True, env=env, check=False)
            assert staged.returncode == 0, staged.stdout + staged.stderr
            for name in ("package.json", "package-lock.json"):
                assert (repo / f"candidate-{name}").read_text(encoding="utf-8") == '{"untouched":true}\n'
                assert not (vendor / name).is_symlink()
            # 即使链接目标内容完全相同，也必须替换旧链接，不能被 diff 误判为 unchanged。
            for name in ("package.json", "package-lock.json"):
                same_file = repo / f"same-{name}"
                same_file.write_bytes((repo / name).read_bytes())
                (vendor / name).unlink()
                (vendor / name).symlink_to(same_file)
            staged = subprocess.run(["bash", str(prepare)], capture_output=True, text=True, env=env, check=False)
            assert staged.returncode == 0, staged.stdout + staged.stderr
            for name in ("package.json", "package-lock.json"):
                assert not (vendor / name).is_symlink(), f"同内容重跑遗留 {name} 软链"
                assert (repo / f"same-{name}").read_bytes() == (repo / name).read_bytes()
            # 源清单自身也不允许是链接，避免 staged 副本继续依赖外部路径。
            (repo / "package.json").rename(repo / "package-real.json")
            (repo / "package.json").symlink_to(repo / "package-real.json")
            failed = subprocess.run(["bash", str(prepare)], capture_output=True, text=True, env=env, check=False)
            assert failed.returncode != 0 and (repo / "package-real.json").is_file()
            (repo / "package.json").unlink()
            (repo / "package-real.json").rename(repo / "package.json")

        # 解耦 PI_UPDATE=0 与本仓包刷新：已登记副本在 PLAN_WRITE_CFG=1 下照常从本地树更新并移除已退役目录；
        # PLAN_WRITE_CFG=0 时不得写入，report_repo_pi_pkg 也不得虚报 ← SOURCE_ROOT。
        (vendor / "pi/extensions/pretty-tui").mkdir(parents=True, exist_ok=True)
        (vendor / "pi/extensions/pretty-tui/index.ts").write_text("legacy\n", encoding="utf-8")
        (repo / "pi/extensions/ui").mkdir(parents=True, exist_ok=True)
        (repo / "pi/extensions/ui/index.ts").write_text("// updated\n", encoding="utf-8")
        sync_probe = tmp / "sync-probe.sh"
        sync_body = (
            "set -euo pipefail\n" + py_shim + "IS_WIN=0\nnpath() { printf '%s' \"$1\"; }\n"
            f"AGENT_DIR={shlex.quote(str(tmp / 'pi-agent'))}\nSOURCE_ROOT={shlex.quote(str(repo))}\n"
            'REPO_PI_SPEC="$AGENT_DIR/vendor/agent-skills"\nREPO_PI_PKG="$REPO_PI_SPEC"\n'
            + function(ROOT / "pi-setup.sh", "prepare_repo_pi_pkg")
            + "\n"
            + function(ROOT / "pi-setup.sh", "report_repo_pi_pkg")
            + '\nprepare_repo_pi_pkg "${1:-}"\nreport_repo_pi_pkg\n'
        )
        sync_probe.write_text(sync_body, encoding="utf-8", newline="\n")
        bak_before = len(list((tmp / "pi-agent/vendor").glob("agent-skills.bak-*")))
        synced = subprocess.run(
            ["bash", str(sync_probe)],
            capture_output=True, text=True,
            env=dict(env, PLAN_PI_PKGS="0", PLAN_PI_UPDATE="0", PLAN_WRITE_CFG="1"),
            check=False,
        )
        assert synced.returncode == 0, synced.stdout + synced.stderr
        assert not (vendor / "pi/extensions/pretty-tui/index.ts").exists(), "旧版 pretty-tui 未随本仓刷新清理"
        assert (vendor / "pi/extensions/ui/index.ts").read_text(encoding="utf-8") == "// updated\n"
        assert "updated: 本仓库 Pi 本地包" in synced.stdout and "← " in synced.stdout
        assert len(list((tmp / "pi-agent/vendor").glob("agent-skills.bak-*"))) == bak_before + 1
        rerun = subprocess.run(
            ["bash", str(sync_probe)],
            capture_output=True, text=True,
            env=dict(env, PLAN_PI_PKGS="0", PLAN_PI_UPDATE="0", PLAN_WRITE_CFG="1"),
            check=False,
        )
        assert rerun.returncode == 0 and "unchanged: 本仓库 Pi 本地包" in rerun.stdout and "← " in rerun.stdout
        assert len(list((tmp / "pi-agent/vendor").glob("agent-skills.bak-*"))) == bak_before + 1

        (repo / "pi/extensions/ui/index.ts").write_text("// should-not-sync\n", encoding="utf-8")
        ro = subprocess.run(
            ["bash", str(sync_probe)],
            capture_output=True, text=True,
            env=dict(env, PLAN_PI_PKGS="1", PLAN_PI_UPDATE="1", PLAN_WRITE_CFG="0"),
            check=False,
        )
        assert ro.returncode == 0, ro.stdout + ro.stderr
        assert (vendor / "pi/extensions/ui/index.ts").read_text(encoding="utf-8") == "// updated\n"
        assert "未在本轮刷新，保留旧副本" in ro.stdout and "← " not in ro.stdout

        # npm ci 失败时必须把前置 REPO_PI_SYNCED=1 复位为 0 并保留旧副本。
        fail_npm_bin = tmp / "fail-npm-bin"
        fail_npm_bin.mkdir()
        (fail_npm_bin / "npm").write_text("#!/usr/bin/env bash\nexit 1\n", encoding="utf-8", newline="\n")
        (fail_npm_bin / "npm").chmod(0o755)
        (repo / "package-lock.json").write_text('{"lockfileVersion":3,"fail":true}\n', encoding="utf-8")
        fail_sync = tmp / "fail-sync.sh"
        fail_sync.write_text(
            "set -euo pipefail\n" + py_shim + "IS_WIN=0\nnpath() { printf '%s' \"$1\"; }\n"
            f"AGENT_DIR={shlex.quote(str(tmp / 'pi-agent'))}\nSOURCE_ROOT={shlex.quote(str(repo))}\n"
            'REPO_PI_SPEC="$AGENT_DIR/vendor/agent-skills"\nREPO_PI_PKG="$REPO_PI_SPEC"\n'
            + function(ROOT / "pi-setup.sh", "prepare_repo_pi_pkg")
            + "\n"
            + function(ROOT / "pi-setup.sh", "report_repo_pi_pkg")
            + '\nREPO_PI_SYNCED=1\nrc=0\nprepare_repo_pi_pkg || rc=$?\nreport_repo_pi_pkg\nexit "$rc"\n',
            encoding="utf-8",
            newline="\n",
        )
        fail_res = subprocess.run(
            ["bash", str(fail_sync)],
            capture_output=True, text=True,
            env=dict(os.environ, PATH=f"{fail_npm_bin}{os.pathsep}{os.environ['PATH']}", PLAN_PI_PKGS="0", PLAN_PI_UPDATE="0", PLAN_WRITE_CFG="1"),
            check=False,
        )
        assert fail_res.returncode != 0 and "未在本轮刷新，保留旧副本" in fail_res.stdout and "← " not in fail_res.stdout
        assert (vendor / "pi/extensions/ui/index.ts").read_text(encoding="utf-8") == "// updated\n"
        (repo / "package-lock.json").write_text('{"lockfileVersion":3,"changed":true}\n', encoding="utf-8")
        (repo / "pi/extensions/ui/index.ts").write_text("// updated\n", encoding="utf-8")

        # 真实 install_repo_pi_pkg + 冷机 PLAN_PI_UPDATE=1 且 PLAN_PI_PKGS=0 不得落盘未登记副本。
        cold_vendor = tmp / "cold-agent/vendor/agent-skills"
        cold_probe = tmp / "cold-probe.sh"
        cold_probe.write_text(
            sync_body.replace(shlex.quote(str(tmp / "pi-agent")), shlex.quote(str(tmp / "cold-agent"))),
            encoding="utf-8",
            newline="\n",
        )
        cold_fail = subprocess.run(
            ["bash", str(cold_probe)],
            capture_output=True, text=True,
            env=dict(env, PLAN_PI_PKGS="0", PLAN_PI_UPDATE="1", PLAN_WRITE_CFG="1"),
            check=False,
        )
        assert cold_fail.returncode != 0 and not cold_vendor.exists()

        inst_dir = tmp / "inst-agent"
        inst_dir.mkdir(parents=True)
        inst_settings = inst_dir / "settings.json"
        inst_settings.write_text('{"packages":["git:github.com/brilliantrough/agent-skills"]}\n', encoding="utf-8")
        (fake_bin / "pi-stub.py").write_text(
            "import json, os, sys\n"
            "cfg = os.environ['SETTINGS']\n"
            "d = json.load(open(cfg, encoding='utf-8'))\n"
            "pkgs = d.setdefault('packages', [])\n"
            "cmd, spec = sys.argv[1], sys.argv[2]\n"
            "if cmd == 'remove':\n"
            "    d['packages'] = [p for p in pkgs if p != spec]\n"
            "elif cmd == 'install' and spec not in pkgs:\n"
            "    pkgs.append(spec)\n"
            "json.dump(d, open(cfg, 'w', encoding='utf-8'))\n",
            encoding="utf-8",
            newline="\n",
        )
        (fake_bin / "pi").write_text(
            "#!/usr/bin/env bash\n"
            f"real_py=\"$(cygpath -u {shlex.quote(sys.executable)} 2>/dev/null || printf '%s' {shlex.quote(sys.executable)})\"\n"
            f"impl=\"$(cygpath -m {shlex.quote(str(fake_bin / 'pi-stub.py'))} 2>/dev/null || printf '%s' {shlex.quote(str(fake_bin / 'pi-stub.py'))})\"\n"
            "exec \"$real_py\" \"$impl\" \"$@\"\n",
            encoding="utf-8",
            newline="\n",
        )
        (fake_bin / "pi").chmod(0o755)
        inst_probe = tmp / "inst-probe.sh"
        inst_probe.write_text(
            "set -euo pipefail\n" + py_shim + "IS_WIN=0\nnpath() { printf '%s' \"$1\"; }\n"
            f"AGENT_DIR={shlex.quote(str(inst_dir))}\nSETTINGS={shlex.quote(str(inst_settings))}\n"
            f"SOURCE_ROOT={shlex.quote(str(repo))}\nPI_BIN={shlex.quote(str(fake_bin / 'pi'))}\n"
            'REPO_PI_SPEC="$AGENT_DIR/vendor/agent-skills"\nREPO_PI_PKG="$REPO_PI_SPEC"\n'
            + function(ROOT / "pi-setup.sh", "_pkg_registered") + "\n"
            + function(ROOT / "pi-setup.sh", "pkg_installed") + "\n"
            + function(ROOT / "pi-setup.sh", "prepare_repo_pi_pkg") + "\n"
            + function(ROOT / "pi-setup.sh", "install_repo_pi_pkg") + "\n"
            + function(ROOT / "pi-setup.sh", "report_repo_pi_pkg") + "\n"
            + "pi_install() { :; }\ninstall_repo_pi_pkg\nreport_repo_pi_pkg\n",
            encoding="utf-8",
            newline="\n",
        )
        inst_res = subprocess.run(
            ["bash", str(inst_probe)],
            capture_output=True, text=True,
            env=dict(env, SETTINGS=str(inst_settings), PLAN_PI_PKGS="0", PLAN_PI_UPDATE="0", PLAN_WRITE_CFG="1"),
            check=False,
        )
        assert inst_res.returncode == 0, inst_res.stdout + inst_res.stderr
        assert (inst_dir / "vendor/agent-skills/pi/extensions/ui/index.ts").is_file()
        inst_pkgs = json.loads(inst_settings.read_text(encoding="utf-8"))["packages"]
        assert len(inst_pkgs) == 1 and same_fs_path(inst_pkgs[0], inst_dir / "vendor/agent-skills"), inst_pkgs
        assert "← " in inst_res.stdout
        print("PASS Pi staged 包:本地树装配、依赖复用、候选树零写入")

        # 9) Pi 旧 UI 迁移与孤儿配置退役：升级时摘除旧包、无重复误判 extensionChangelogVersions、仅移非软链孤儿至 backups/。
        leg_dir = tmp / "legacy-agent"
        leg_vendor = leg_dir / "vendor/agent-skills"
        (leg_vendor / "pi/extensions/ui").mkdir(parents=True)
        (leg_vendor / "pi/extensions/ui/index.ts").write_text("export {};\n", encoding="utf-8")
        (leg_dir / "extensions/pi-pretty-tui").mkdir(parents=True)
        (leg_dir / "extensions/pi-pretty-tui/index.ts").write_text("legacy\n", encoding="utf-8")
        for cfg in ("pretty-tui.json", "pi-atelier.json", "zentui.json"):
            (leg_dir / cfg).write_text(f'{{"from":"{cfg}"}}\n', encoding="utf-8")
        leg_settings = leg_dir / "settings.json"
        orig_changelog = {
            '{"source":"npm:pi-pretty-tui"}': "0.3.7",
            '{"source":"npm:pi-atelier"}': "0.10.1",
        }
        leg_settings.write_text(
            json.dumps({
                "packages": ["vendor/agent-skills", "npm:pi-pretty-tui", {"source": "npm:pi-atelier"}],
                "extensionChangelogVersions": orig_changelog,
            }),
            encoding="utf-8",
        )
        pi_setup_text = (ROOT / "pi-setup.sh").read_text(encoding="utf-8")
        sec6_match = re.search(
            r'cleanup_legacy_pi_files\(\)[^\n]*\n.*?\n\}\n(if \[ "\$PI_OK" -eq 1 \]; then\n.*?\n  # ---- 6\.)',
            pi_setup_text,
            re.S,
        )
        assert sec6_match is not None, "pi-setup.sh 缺少第 6 节旧 UI 清理入口"
        sec6_head = sec6_match.group(1) + "\n  :\nfi"
        leg_probe = tmp / "legacy-probe.sh"
        leg_probe.write_text(
            "set -euo pipefail\n" + py_shim + "IS_WIN=0\nPI_OK=1\nnpath() { printf '%s' \"$1\"; }\n"
            f"AGENT_DIR={shlex.quote(str(leg_dir))}\nSETTINGS={shlex.quote(str(leg_settings))}\n"
            'REPO_PI_SPEC="$AGENT_DIR/vendor/agent-skills"\nREPO_PI_PKG="$REPO_PI_SPEC"\n'
            + function(ROOT / "pi-setup.sh", "pkg_installed") + "\n"
            + function(ROOT / "pi-setup.sh", "_pkg_list_has") + "\n"
            + function(ROOT / "pi-setup.sh", "has_legacy_pi_files") + "\n"
            + function(ROOT / "pi-setup.sh", "prune_legacy_ui_packages") + "\n"
            + function(ROOT / "pi-setup.sh", "cleanup_legacy_pi_files") + "\n"
            + 'case "${1:-}" in\n'
            + '  has) has_legacy_pi_files ;;\n'
            + f'  upgrade)\n{sec6_head}\n  ;;\n'
            + '  clean) cleanup_legacy_pi_files ;;\n'
            + 'esac\n',
            encoding="utf-8",
            newline="\n",
        )
        assert subprocess.run(["bash", str(leg_probe), "has"], env=dict(env, PLAN_WRITE_CFG="1"), check=False).returncode == 0
        up_res = subprocess.run(
            ["bash", str(leg_probe), "upgrade"],
            capture_output=True, text=True,
            env=dict(env, PLAN_WRITE_CFG="1", PLAN_LEGACY_CLEAN="1"),
            check=False,
        )
        assert up_res.returncode == 0, up_res.stdout + up_res.stderr
        parsed_leg = json.loads(leg_settings.read_text(encoding="utf-8"))
        assert parsed_leg["packages"] == ["vendor/agent-skills"], parsed_leg
        assert parsed_leg["extensionChangelogVersions"] == orig_changelog, parsed_leg
        assert not (leg_dir / "extensions/pi-pretty-tui").exists()
        assert len(list((leg_dir / "backups").glob("pi-pretty-tui-*/index.ts"))) == 1
        ui_baks = list((leg_dir / "backups").glob("legacy-ui-*"))
        assert len(ui_baks) == 1
        for cfg in ("pretty-tui.json", "pi-atelier.json", "zentui.json"):
            assert not (leg_dir / cfg).exists()
            assert (ui_baks[0] / cfg).is_file()
        assert subprocess.run(["bash", str(leg_probe), "has"], env=dict(env, PLAN_WRITE_CFG="1"), check=False).returncode == 1
        rerun_res = subprocess.run(
            ["bash", str(leg_probe), "clean"],
            capture_output=True, text=True,
            env=dict(env, PLAN_WRITE_CFG="1", PLAN_LEGACY_CLEAN="1"),
            check=False,
        )
        assert rerun_res.returncode == 0
        assert len(list((leg_dir / "backups").glob("legacy-ui-*"))) == 1

        # 边界：软链跳过、PLAN_LEGACY_CLEAN=0 不动、PLAN_WRITE_CFG=0 不动退役配置、缺 ui/index.ts 不动、仍登记旧包时不移对应配置。
        sym_target = tmp / "outside-pretty.json"
        sym_target.write_text('{"keep":true}\n', encoding="utf-8")
        if posix_links:
            (leg_dir / "pretty-tui.json").symlink_to(sym_target)
            assert subprocess.run(["bash", str(leg_probe), "has"], env=dict(env, PLAN_WRITE_CFG="1"), check=False).returncode == 1
            assert subprocess.run(["bash", str(leg_probe), "clean"], env=dict(env, PLAN_WRITE_CFG="1", PLAN_LEGACY_CLEAN="1"), check=False).returncode == 0
            assert (leg_dir / "pretty-tui.json").is_symlink() and sym_target.is_file()
            (leg_dir / "pretty-tui.json").unlink()

        (leg_dir / "pretty-tui.json").write_text("{}\n", encoding="utf-8")
        (leg_dir / "zentui.json").write_text("{}\n", encoding="utf-8")
        assert subprocess.run(["bash", str(leg_probe), "clean"], env=dict(env, PLAN_WRITE_CFG="1", PLAN_LEGACY_CLEAN="0"), check=False).returncode == 0
        assert (leg_dir / "pretty-tui.json").is_file() and (leg_dir / "zentui.json").is_file()
        assert subprocess.run(["bash", str(leg_probe), "has"], env=dict(env, PLAN_WRITE_CFG="0"), check=False).returncode == 1
        assert subprocess.run(["bash", str(leg_probe), "clean"], env=dict(env, PLAN_WRITE_CFG="0", PLAN_LEGACY_CLEAN="1"), check=False).returncode == 0
        assert (leg_dir / "pretty-tui.json").is_file() and (leg_dir / "zentui.json").is_file()

        (leg_dir / "extensions/pi-pretty-tui").mkdir(parents=True)
        (leg_dir / "extensions/pi-pretty-tui/index.ts").write_text("legacy\n", encoding="utf-8")
        (leg_vendor / "pi/extensions/ui/index.ts").unlink()
        assert subprocess.run(["bash", str(leg_probe), "clean"], env=dict(env, PLAN_WRITE_CFG="1", PLAN_LEGACY_CLEAN="1"), check=False).returncode == 0
        assert (leg_dir / "extensions/pi-pretty-tui/index.ts").is_file()
        assert (leg_dir / "pretty-tui.json").is_file() and (leg_dir / "zentui.json").is_file()
        (leg_vendor / "pi/extensions/ui/index.ts").write_text("export {};\n", encoding="utf-8")

        (leg_dir / "pi-atelier.json").write_text('{"active":true}\n', encoding="utf-8")
        leg_settings.write_text(json.dumps({"packages": ["vendor/agent-skills", "npm:pi-atelier"]}), encoding="utf-8")
        keep_res = subprocess.run(
            ["bash", str(leg_probe), "clean"],
            capture_output=True, text=True,
            env=dict(env, PLAN_WRITE_CFG="1", PLAN_LEGACY_CLEAN="1"),
            check=False,
        )
        assert keep_res.returncode == 0, keep_res.stdout + keep_res.stderr
        assert (leg_dir / "pi-atelier.json").is_file()
        assert not (leg_dir / "pretty-tui.json").exists()
        assert not (leg_dir / "zentui.json").exists()
        assert not (leg_dir / "extensions/pi-pretty-tui").exists()
        print("PASS Pi 旧 UI 迁移:摘除旧包、忽略历史 changelog 键并安全备份孤儿配置")


if __name__ == "__main__":
    if sys.argv[1:] == ["--static-contract"]:
        static_contract()
    elif sys.argv[1:] == ["--context-output-static"]:
        context_output_retirement()
    elif sys.argv[1:] == ["--pi-ui-static"]:
        pi_ui_static_contract()
    else:
        main()
