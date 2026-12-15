#!/usr/bin/env python3
"""Isolated installer branch checks against a local git source tree; no real HOME or downloads."""

import json
import os
from pathlib import Path
import re
import shutil
import subprocess
import tempfile

ROOT = Path(__file__).resolve().parents[1]
BASH = os.environ.get("BASH") or shutil.which("bash")
assert BASH, "需要 Bash；Windows请指定Git Bash而不是WSL"


def run(args, env=None):
    kw = {"start_new_session": True} if os.name != "nt" else {}
    return subprocess.run(args, env=env, stdin=subprocess.DEVNULL, capture_output=True,
                          encoding="utf-8", errors="replace", timeout=90, **kw)


def posix(path):
    if os.name == "nt":
        p = run([BASH, "--noprofile", "--norc", "-c", 'cygpath -u "$1"', "--", str(path)])
        assert p.returncode == 0, p.stderr
        return p.stdout.strip()
    return str(path)


def write(path, text):
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(text, encoding="utf-8", newline="\n")
    path.chmod(0o755)


def commit(repo):
    """把 fixture 工作树提交到 main(首次同时初始化并建验收分支)。"""
    env = dict(os.environ, GIT_AUTHOR_NAME="t", GIT_AUTHOR_EMAIL="t@example.invalid",
               GIT_COMMITTER_NAME="t", GIT_COMMITTER_EMAIL="t@example.invalid")
    cmds = [] if (repo / ".git").exists() else [["init", "-q", "-b", "main"]]
    cmds += [["add", "-A"], ["commit", "-qm", "fixture"]]
    for cmd in cmds:
        assert subprocess.run(["git", "-C", str(repo), *cmd], env=env, check=False).returncode == 0, cmd


def external_checks(tmp, env):
    home = tmp / "external HOME"
    shared = home / ".agents/skills"
    sources = {
        "ui-ux-pro-max": "nextlevelbuilder/ui-ux-pro-max-skill",
        "huashu-design": "alchaincyf/huashu-design",
        "design-taste-frontend": "Leonxlnx/taste-skill",
        "redesign-existing-projects": "Leonxlnx/taste-skill",
        "nju-ppt": "old/local-lock-entry",
    }
    for name in sources:
        write(shared / name / "SKILL.md", "fixture\n")
    lock = home / ".agents/.skill-lock.json"
    lock.write_text(json.dumps({"skills": {n: {"source": s} for n, s in sources.items()}}))
    calls = tmp / "npx.log"
    write(tmp / "bin/npx", '#!/usr/bin/env bash\nprintf "%s\\n" "$*" >> "$NPX_LOG"\n')
    e = dict(env, HOME=posix(home), USERPROFILE=str(home), NPX_LOG=posix(calls))

    def check(*args):
        p = run([
            BASH, "--noprofile", "--norc", "-c",
            'export PATH="$FIXTURE_BIN:$PATH"; '
            '[ "$(command -v npx)" = "$FIXTURE_BIN/npx" ] || exit 99; '
            'exec bash "$@"', "--", str(ROOT / "skills-external.sh"), *args,
        ], e)
        text = calls.read_text() if calls.exists() else ""
        return p, text

    p, text = check()
    assert p.returncode == 0 and "ppt-master" not in text and "dashi-ppt" not in text, (p.stdout, p.stderr, text)
    assert "add Dammyjay93/interface-design --skill interface-design" in text, text
    assert "add pbakaus/impeccable --skill impeccable" in text, text
    assert "nextlevelbuilder" not in text and "ui-ux-pro-max" not in text, text
    assert (shared / "ui-ux-pro-max/SKILL.md").read_text() == "fixture\n"
    assert (shared / "huashu-design/SKILL.md").read_text() == "fixture\n"
    assert "nju-ppt" not in text, "本仓ppt条目不得交给第三方更新"
    assert "redesign-existing-projects" not in text, "上游已移除的skill不再代装或代更新"
    assert not (shared / "redesign-existing-projects").exists(), "沿用上游迁移已登记旧副本"
    write(shared / "redesign-existing-projects/SKILL.md", "unregistered local copy\n")
    calls.unlink(missing_ok=True)
    p, text = check("--ppt")
    assert p.returncode == 0, p.stderr
    assert "add hugohe3/ppt-master --skill ppt-master -g -y --agent pi" in text, text
    assert "add https://github.com/chuspeeism/dashi-ppt-skill/tree/21dc7e5fc8c3a0d7f6a94948153dd1ee954f4e64 --skill dashi-ppt -g -y --agent pi" in text, text
    assert (shared / "redesign-existing-projects/SKILL.md").read_text() == "unregistered local copy\n"
    calls.unlink(missing_ok=True)
    e["SKILLS_EXTERNAL"] = "skip"
    p, text = check("--ppt")
    assert p.returncode == 0 and "add hugohe3/ppt-master --skill ppt-master" in text, (p.stderr, text)
    assert "add Dammyjay93" not in text and "add pbakaus" not in text and "add nextlevelbuilder" not in text and "add alchaincyf" not in text
    calls.unlink(missing_ok=True)
    e.pop("SKILLS_EXTERNAL")
    write(shared / "ppt-master/SKILL.md", "local custom engine\n")
    p, text = check("--ppt")
    assert p.returncode != 0 and "ppt-master" in p.stderr and "ppt-master" not in text
    assert (shared / "ppt-master/SKILL.md").read_text() == "local custom engine\n"
    write(shared / "dashi-ppt/SKILL.md", "local custom Dashi\n")
    calls.unlink(missing_ok=True)
    p, text = check("--ppt")
    assert p.returncode != 0 and "dashi-ppt" in p.stderr and "dashi-ppt" not in text
    assert (shared / "dashi-ppt/SKILL.md").read_text() == "local custom Dashi\n"
    data = json.loads(lock.read_text())
    data["skills"]["dashi-ppt"] = {"source": "chuspeeism/dashi-ppt-skill", "ref": "21dc7e5fc8c3a0d7f6a94948153dd1ee954f4e64"}
    state_lock = tmp / "state/skills/.skill-lock.json"
    write(state_lock, json.dumps(data))
    e["XDG_STATE_HOME"] = str(tmp / "state")
    calls.unlink(missing_ok=True)
    p, text = check("--ppt")
    assert "present: dashi-ppt" in p.stdout and "dashi-ppt" not in text, (p.stdout, text)
    data["skills"]["dashi-ppt"]["ref"] = "different-baseline"
    write(state_lock, json.dumps(data))
    calls.unlink(missing_ok=True)
    p, text = check("--ppt")
    assert p.returncode != 0 and "dashi-ppt" in p.stderr and "dashi-ppt" not in text
    assert (shared / "dashi-ppt/SKILL.md").read_text() == "local custom Dashi\n"
    print("PASS real external script: precise optional engine add, own-name exclusion, local-source conflict preserved")


def main():
    with tempfile.TemporaryDirectory(prefix="nju install 中文 ") as tmp:
        tmp = Path(tmp)
        source = tmp / "fixture"
        for entry in (ROOT / "skills").glob("*/*/SKILL.md"):
            dest = source / entry.relative_to(ROOT)
            dest.parent.mkdir(parents=True, exist_ok=True)
            shutil.copy2(entry, dest)
        shutil.copytree(
            ROOT / "skills/ppt/nju-ppt", source / "skills/ppt/nju-ppt",
            dirs_exist_ok=True, ignore=shutil.ignore_patterns("__pycache__"),
        )
        write(source / "skills-external.sh", '#!/usr/bin/env bash\nprintf "%s\\n" "$*" >> "$EXTERNAL_LOG"\n')
        # 真实本仓工作树同时有 templates/;acquire_source 用它判定"像不像本仓"
        write(source / "templates/pi/settings.json", "{}\n")
        commit(source)
        subprocess.run(["git", "-C", str(source), "branch", "feat/nju-ppt-optional"], check=True)
        bindir = tmp / "bin"
        bindir.mkdir()
        write(bindir / "fixture-python", '''#!/usr/bin/env bash
if [ "$1" = -c ]; then exit 0; fi
printf '%s\\n' "$*" >> "$PREPARE_LOG"
exit "${PREPARE_EXIT:-0}"
''')
        write(bindir / "node", '''#!/usr/bin/env bash
if [[ "${1:-}" = *prepare_html.mjs ]]; then
  printf '%s\\n' "$*" >> "$HTML_LOG"
  exit "${HTML_EXIT:-0}"
fi
exec "$REAL_NODE" "$@"
''')
        env = dict(os.environ)
        env.update({
            "AGENT_SKILLS_SOURCE": posix(source), "EXTERNAL_LOG": posix(tmp / "external.log"),
            "PREPARE_LOG": posix(tmp / "prepare.log"),
            "FIXTURE_BIN": posix(bindir),
            "NJU_PPT_PYTHON": posix(bindir / "fixture-python"),
            "HTML_LOG": posix(tmp / "html.log"), "REAL_NODE": posix(Path(shutil.which("node"))),
        })
        # 公共规则同步不属于本测试目标；显式关闭并清掉宿主目录变量，避免读到 live 路径。
        env.update({"AGENTS_TAIL": "0"})
        for name in ["BASH_ENV", "ENV", "XDG_STATE_HOME", "PI_CODING_AGENT_DIR", "OPENCODE_CONFIG_DIR",
                     "CLAUDE_CONFIG_DIR", "CODEX_HOME", "DSH_HOME", "DSH_AGENTS_HOME",
                     "XDG_CONFIG_HOME", "AGENTS_TAIL_HOST"]:
            env.pop(name, None)

        def install(home, *groups, success=True, extra=None):
            home.mkdir(exist_ok=True)
            e = dict(env, HOME=posix(home), USERPROFILE=str(home))
            e.update(extra or {})
            p = run([
                BASH, "--noprofile", "--norc", "-c",
                'export PATH="$FIXTURE_BIN:$PATH"; '
                'exec bash "$@"', "--", str(ROOT / "skills-sync.sh"), *groups,
            ], e)
            assert (p.returncode == 0) == success, (groups, p.returncode, p.stdout[-2500:], p.stderr)
            return p

        base = tmp / "base HOME"
        install(base, "base")
        assert (base / ".agents/skills/steady-do/SKILL.md").exists()
        assert not (base / ".agents/skills/nju-ppt").exists()
        assert not (tmp / "prepare.log").exists()
        assert not (tmp / "html.log").exists()
        print("PASS base: no PPT files or environment preparation")

        home = tmp / "PPT 独立 HOME"
        install(home, "ppt")
        skill = home / ".agents/skills/nju-ppt"
        assert len(list((skill / "assets/nju-academic-ginkgo/templates").glob("*.svg"))) == 11
        assert len(list((skill / "assets/nju-academic-blue/templates").glob("*.svg"))) == 11
        for image in ("header-brand.png", "cover-campus.png", "ending-top.png", "ending-campus.png"):
            assert (skill / "assets/nju-academic-blue/images" / image).is_file(), image
        blue_html = json.loads((skill / "assets/html/blue/templates.json").read_text(encoding="utf-8"))
        assert len(blue_html) == 11 and all(page["themeKey"] == "nju_blue" for page in blue_html)
        assert not (home / ".agents/skills/steady-do").exists()
        assert "--ppt" in (tmp / "external.log").read_text()
        assert "--home" in (tmp / "prepare.log").read_text()
        assert "--install" in (tmp / "html.log").read_text() and "--home" in (tmp / "html.log").read_text()
        assert (skill / "scripts/prepare_html.mjs").is_file()
        branch_home = tmp / "branch HOME"
        branch_result = install(branch_home, "ppt", extra={"AGENT_SKILLS_SOURCE": posix(source)})
        assert "只读" in branch_result.stdout
        assert (branch_home / ".agents/skills/nju-ppt/SKILL.md").is_file()
        install(home, "ppt")
        backups = home / ".local/share/agent-skills/.backups/ppt"
        assert not backups.exists()
        with (skill / "SKILL.md").open("a", encoding="utf-8") as f:
            f.write("\nlocal edit\n")
        install(home, "ppt")
        assert any("local edit" in p.read_text(encoding="utf-8") for p in backups.glob("*/SKILL.md"))
        assert "local edit" not in (skill / "SKILL.md").read_text(encoding="utf-8")
        print("PASS ppt: complete payload, explicit dependency flag, idempotence, drift backup")

        all_home = tmp / "all HOME"
        install(all_home, "all")
        assert (all_home / ".agents/skills/nju-ppt/SKILL.md").is_file()
        assert (all_home / ".agents/skills/steady-do/SKILL.md").is_file()
        install(home, "all", "ppt", success=False)
        install(tmp / "no python", "ppt", success=False, extra={"NJU_PPT_PYTHON": "/usr/bin/false"})
        install(tmp / "failed prepare", "ppt", success=False, extra={"PREPARE_EXIT": "1"})
        install(tmp / "failed html", "ppt", success=False, extra={"HTML_EXIT": "1"})
        (source / "skills/ppt/nju-ppt/scripts/prepare.py").unlink()
        commit(source)
        p = install(tmp / "old main", "ppt", success=False)
        assert "main" in p.stderr and "ppt" in p.stderr
        print("PASS all/invalid groups/missing Python/failed preparation/old main error propagation")

        ppt_plans = {
            "opencode-setup.sh": r"SKILL_GROUPS\+=\(ppt\)",
            "pi-setup.sh": r"PLAN_SKILL_PPT=1",
            "codex-setup.sh": r"PLAN_SKILL_PPT=1",
            "dsh-setup.sh": r'PLAN_SKILLS\+=" ppt"',
        }
        for name, plan in ppt_plans.items():
            text = (ROOT / name).read_text(encoding="utf-8")
            assert re.search(r'''ask ['"][^'"\n]*ppt 组[^'"\n]*['"] N (?:[A-Z][A-Z0-9_]* )?&& ''' + plan, text), name
            assert "Dashi" in next(line for line in text.splitlines() if "ask " in line and "ppt 组" in line), name
            assert ('PLAN_SKILLS=" base"' if name == "dsh-setup.sh" else "SKILL_GROUPS=(base)") in text
            assert '${AGENT_SKILLS_REF:-main}' in text, name
            assert '${AGENT_SKILLS_REPO:-brilliantrough/agent-skills}' in text, name
        print("PASS four setup entry points: PPT declares Dashi, defaults to N; base remains default")
        external_checks(tmp, env)
        print("NOTE: local git source tree, external stage and Python invocation were fixtures; not a real GitHub install")


if __name__ == "__main__":
    main()
