#!/usr/bin/env python3
"""安装流程回归：选择前置、已有占位符免询问、模块选择无副作用。"""
import json
import os
import pathlib
import re
import shlex
import shutil
import subprocess
import sys
import tarfile
import tempfile

BASH = shutil.which("bash") or "bash"
PY3 = shutil.which("python3") or "python3"

ROOT = pathlib.Path(__file__).resolve().parent.parent
SETUPS = ("pi-setup.sh", "opencode-setup.sh", "codex-setup.sh", "dsh-setup.sh")


def function(path, name):
    lines = path.read_text(encoding="utf-8").splitlines(keepends=True)
    start = next((i for i, line in enumerate(lines) if re.match(rf"^\s*{re.escape(name)}\(\)\s*\{{", line)), None)
    assert start is not None, f"{path.name}: 缺函数 {name}"
    indent = re.match(r"^(\s*)", lines[start]).group(1) if lines else ""  # type: ignore[union-attr]
    end = None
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
        if lines[i].rstrip("\n") == indent + "}":
            end = i
            break
    assert end is not None, f"{path.name}: 函数 {name} 未闭合"
    return "".join(lines[start:end + 1]), start, end


def check_no_late_questions():
    for name in SETUPS:
        path = ROOT / name
        text = path.read_text(encoding="utf-8")
        _, start, end = function(path, "collect_setup_plan")
        plan = "".join(text.splitlines(keepends=True)[start:end + 1])
        assert "collect_gateway_values" in plan or name == "dsh-setup.sh", f"{name}: 凭据未纳入前置计划"
        assert "--select" in plan, f"{name}: 模块未在前置阶段选择"
        suffix = text[sum(len(line) for line in text.splitlines(keepends=True)[:end + 1]):]
        call = re.search(r"(?m)^collect_setup_plan\s*$", suffix)
        assert call, f"{name}: 找不到前置计划调用"
        execution = suffix[call.end():]
        executable = "\n".join(line for line in execution.splitlines() if not line.lstrip().startswith("#"))
        late = re.findall(r"\b(?:ask|ask_value)\s+[\"']", executable)
        assert not late, f"{name}: 执行阶段仍有 {len(late)} 处人工提问"
        assert "--selected" in execution, f"{name}: 模块未使用预选名单执行"
    for name in SETUPS[:3]:
        body, _, _ = function(ROOT / name, "resolve_python3")
        assert not re.search(r"(?m)^\s*ask\s", body), f"{name}: Python 兜底仍会晚问"
        assert "PLAN_PYTHON_UV" in body, f"{name}: Python 兜底未消费前置选择"
    print("前置流程：四个入口执行段无人工提问，模块均先选后装")


def credential_script(name, tmp):
    path = ROOT / name
    parts = []
    for fn in ("config_probe", "has_provider_config", "has_embedding_config", "has_mem_config",
               "has_gateway_config", "has_mcp_config", "needs_gateway_fill", "needs_mcphub_fill", "collect_gateway_values"):
        try:
            body, _, _ = function(path, fn)
        except AssertionError:
            if name == "codex-setup.sh" and fn in ("config_probe", "has_provider_config", "has_embedding_config", "has_mem_config", "has_gateway_config", "has_mcp_config", "needs_mcphub_fill"):
                continue
            raise
        parts.append(body)
    parts.append(r'''
npath() { printf '%s' "$1"; }
ask_value() { printf '%s\n' "$2" >> "$LOG"; printf -v "$2" '%s' filled; }
: > "$LOG"
collect_gateway_values
''')
    script = tmp / f"{name}.sh"
    node_bin = shutil.which("node") or str(pathlib.Path.home() / ".local/share/pi-node/current/bin/node")
    probe_bin = tmp / ".local/share/pi-node/current/bin"
    probe_bin.mkdir(parents=True, exist_ok=True)
    if not (probe_bin / "node").exists():
        os.symlink(node_bin, probe_bin / "node")
    script.write_text("\n".join(parts), encoding="utf-8")
    env = os.environ.copy()
    env.update({
        "HOME": str(tmp), "LOG": str(tmp / "calls"), "CFG": str(tmp / "oc"),
        "MODELS": str(tmp / "models.json"), "SETTINGS": str(tmp / "settings.json"),
        "MC_SETTINGS": str(tmp / "mem.json"), "MCP_CONFIG": str(tmp / "mcp.json"),
        "AUTH": str(tmp / "auth.json"), "MC_CFG": str(tmp / "magic.jsonc"),
        "GW_BASE": "", "MCPHUB_HOST": "", "K_CLAUDE": "", "K_CODEX": "",
        "K_ANTHROPIC": "", "K_GEMINI": "", "K_EMBED": "", "K_MEM": "",
        "DEFAULT_GW": "https://api.pezayo.com/v1",
    })
    return script, env


def run_credentials(name, tmp):
    script, env = credential_script(name, tmp)
    proc = subprocess.run(["bash", str(script)], env=env, capture_output=True, text=True)
    assert proc.returncode == 0, f"{name}: 凭据函数失败：{proc.stderr}\n{proc.stdout}"
    calls = (tmp / "calls").read_text().splitlines()
    (tmp / "calls").write_text("")
    return calls


def check_existing_credentials():
    for name in SETUPS[:3]:
        with tempfile.TemporaryDirectory(prefix="setup-credentials-") as d:
            tmp = pathlib.Path(d)
            (tmp / "oc").mkdir()
            providers = ("claude-newapi", "codex-newapi", "anthropic-newapi", "gemini-newapi")
            (tmp / "models.json").write_text(json.dumps({"providers": {
                p: {"baseUrl": "https://<YOUR_GATEWAY_HOST>", "apiKey": "<YOUR_NEWAPI_API_KEY>"} for p in providers
            }}))
            (tmp / "settings.json").write_text(json.dumps({
                "CLAUDE_MEM_OPENROUTER_API_KEY": "<YOUR_API_KEY>",
                "CLAUDE_MEM_OPENROUTER_BASE_URL": "https://<YOUR_GATEWAY_HOST>/v1",
            }))
            (tmp / "mem.json").write_text(json.dumps({
                "CLAUDE_MEM_OPENROUTER_API_KEY": "<YOUR_API_KEY>",
                "CLAUDE_MEM_OPENROUTER_BASE_URL": "https://<YOUR_GATEWAY_HOST>/v1",
            }))
            (tmp / "auth.json").write_text('{"zai-coding-cn":{"type":"api_key","key":"<YOUR_ZAI_API_KEY>"}}')
            (tmp / "magic.jsonc").write_text('{"embedding":{"api_key":"<YOUR_API_KEY>","endpoint":"https://<YOUR_GATEWAY_HOST>/v1"}}')
            (tmp / "mcp.json").write_text('{"mcpServers":{"web":{"url":"<YOUR_MCPHUB_HOST>"}}}')
            (tmp / "oc/opencode.json").write_text(json.dumps({
                "providers": {p: {"settings": {"baseURL": "https://<YOUR_GATEWAY_HOST>/v1", "apiKey": "<YOUR_NEWAPI_API_KEY>"}} for p in providers},
                "mcp": {"servers": {"web": {"url": "<YOUR_MCPHUB_HOST>"}}},
            }))
            calls = run_credentials(name, tmp)
            assert calls == [], f"{name}: 已有占位符仍询问 {calls}"
            if name == "codex-setup.sh":
                continue
            config_path = tmp / ("models.json" if name == "pi-setup.sh" else "oc/opencode.json")
            config = json.loads(config_path.read_text())
            if name == "opencode-setup.sh":
                claude = config["providers"]["claude-newapi"]
                base = claude["settings"].pop("baseURL")
                claude["options"] = {"baseURL": base}
                config_path.write_text(json.dumps(config))
                assert run_credentials(name, tmp) == [], "旧 options.baseURL 未按有效网关识别"
                claude["settings"]["baseURL"] = claude.pop("options")["baseURL"]
            config["providers"]["claude-newapi"] = ({"baseUrl": "https://<YOUR_GATEWAY_HOST>", "models": [{"headers": {"Authorization": "model-only"}}]} if name == "pi-setup.sh"
                                                       else {"settings": {"baseURL": "https://<YOUR_GATEWAY_HOST>/v1"}, "models": [{"headers": {"Authorization": "model-only"}}]})
            config_path.write_text(json.dumps(config))
            calls = run_credentials(name, tmp)
            assert calls == ["K_CLAUDE"], f"{name}: 无 key 的 provider 被误判：{calls}"
            config["providers"]["claude-newapi"] = ({"baseUrl": "https://<YOUR_GATEWAY_HOST>", "apiKey": "<YOUR_NEWAPI_API_KEY>"}
                                                       if name == "pi-setup.sh" else
                                                       {"settings": {"baseURL": "https://<YOUR_GATEWAY_HOST>/v1", "apiKey": "<YOUR_NEWAPI_API_KEY>"}})
            if name == "pi-setup.sh":
                (tmp / "mcp.json").write_text('{"agents":{"web":{}}}')
            else:
                config["mcp"] = {"web": {"url": "<YOUR_MCPHUB_HOST>"}}
                config_path.write_text(json.dumps(config))
                assert run_credentials(name, tmp) == [], "旧 mcp.web 未按有效配置识别"
                config.pop("mcp", None)
                config["agents"] = {"web": {}}
            config_path.write_text(json.dumps(config))
            calls = run_credentials(name, tmp)
            assert calls == ["MCPHUB_HOST"], f"{name}: 同名 agent 被误判为 MCP：{calls}"
            if name == "pi-setup.sh":
                legacy = tmp / ".agents/mcp.json"
                legacy.parent.mkdir()
                legacy.write_text('{"mcpServers":{"web":{"url":"<YOUR_MCPHUB_HOST>"}}}')
                calls = run_credentials(name, tmp)
                assert calls == ["MCPHUB_HOST"], "旧共享 MCP 被误算为原生已配置"
                (tmp / "mcp.json").write_text('{"mcpServers":{"web":{"url":"<YOUR_MCPHUB_HOST>"}}}')
            else:
                config.pop("agents", None)
                config["mcp"] = {"servers": {"web": {"url": "<YOUR_MCPHUB_HOST>"}}}
                config_path.write_text(json.dumps(config))
                (tmp / "oc/opencode.jsonc").write_text('{"providers":{"claude-newapi":{"settings":{"apiKey":null}}}}')
                calls = run_credentials(name, tmp)
                assert calls == ["K_CLAUDE"], f"JSONC 空值未覆盖 JSON 凭据：{calls}"
                (tmp / "oc/opencode.jsonc").unlink()
                config_path.write_text("{}")
                (tmp / "oc/opencode.jsonc").write_text("// " + json.dumps(config).replace("\n", "\n// "))
                calls = run_credentials(name, tmp)
                assert "K_CLAUDE" in calls and "MCPHUB_HOST" in calls, "注释中的配置被误判为实配置"
                (tmp / "oc/opencode.jsonc").unlink()
                config_path.write_text(json.dumps(config))
            for file in ("models.json", "settings.json", "mem.json", "auth.json", "magic.jsonc", "oc/opencode.json"):
                (tmp / file).write_text("{}")
            if name == "opencode-setup.sh":
                (tmp / "oc/opencode.json").write_text('{"mcp":{"servers":{"web":{"url":"<YOUR_MCPHUB_HOST>"}}}}')
            calls = run_credentials(name, tmp)
            assert "K_CLAUDE" in calls and "MCPHUB_HOST" not in calls, f"{name}: 凭据／MCP 未分别判断：{calls}"
            script, env = credential_script(name, tmp)
            (tmp / ".local/share/pi-node/current/bin/node").unlink()
            env["PATH"] = str(tmp / "no-node")
            proc = subprocess.run([BASH, str(script)], env=env, capture_output=True, text=True)
            assert proc.returncode == 0, proc.stderr + proc.stdout
            assert not (tmp / "calls").read_text(), "无法读取配置时不应伪装成缺项并追问"
            assert "无法" in proc.stderr
    print("凭据检测：有效配置合并、真实槽位、JSONC 覆盖、无 Node 分支均通过")


def check_module_selection():
    with tempfile.TemporaryDirectory(prefix="setup-modules-") as d:
        tmp = pathlib.Path(d)
        modules = tmp / "modules"
        modules.mkdir()
        runner = modules / "run.sh"
        runner.write_text((ROOT / "modules/run.sh").read_text(encoding="utf-8"))
        log = tmp / "executed"
        for name in ("alpha", "beta"):
            directory = modules / name
            directory.mkdir()
            (directory / "setup.sh").write_text(
                f"#!/usr/bin/env bash\n# module: {name}\n# desc: test\n# default: Y\n# hosts: any\n"
                f"printf '%s\\n' {name} >> \"$SETUP_TEST_LOG\"\n")
        env = os.environ.copy() | {"SETUP_TEST_LOG": str(log)}
        selected = subprocess.run(["bash", str(runner), "--host", "pi", "--select", "--yes"],
                                  env=env, capture_output=True, text=True, check=True).stdout.splitlines()
        assert selected == ["alpha", "beta"], selected
        assert not log.exists(), "--select 产生了安装副作用"
        without_tty = subprocess.run(["bash", str(runner), "--host", "pi", "--select"],
                                     env=env, stdin=subprocess.DEVNULL, capture_output=True, text=True,
                                     start_new_session=True, check=True).stdout.splitlines()
        assert without_tty == selected, "无 tty 未采用模块默认值"
        assert not log.exists(), "无 tty 的选择阶段产生了安装副作用"
        subprocess.run(["bash", str(runner), "--host", "pi", "--selected", "\n".join(selected)],
                       env=env, capture_output=True, text=True, check=True)
        assert log.read_text().splitlines() == ["alpha", "beta"]
        (modules / 'alpha/setup.sh').write_text('# hosts: pi,opencode,dsh,codex\nexit 23\n')
        env.update(AGENT_SKILLS_HOST_ONLY='1', _AMOD=str(runner), MODULE_RUN=str(runner),
                   PLAN_MOD_PATH=str(runner), PLAN_WRITE_CFG='0', MODULE_SELECTION='alpha', PLAN_MODULES='alpha')
        for host, start in [('pi', 'if [ -n "${_AMOD:-}" ]; then'), ('opencode', 'if [ -n "$MODULE_RUN" ] &&'),
                            ('dsh', 'if [[ -f "$PLAN_MOD_PATH" ]]; then'), ('codex', 'if [ -f "$PLAN_MOD_PATH" ]; then')]:
            text = (ROOT / f'{host}-setup.sh').read_text()
            block = 'warn() { echo "$*" >&2; }\n' + text[text.rindex(start):].split('\nfi\n', 1)[0] + '\nfi\necho completed\n'
            p = subprocess.run(['bash', '-c', block], env=env, capture_output=True, text=True)
            assert p.returncode == 1 and 'completed' not in p.stdout and 'alpha' in p.stderr, (host, p.stderr)
    print("模块选择：--select 零安装，--selected 按名单顺序执行")


def check_dsh_existing_credentials():
    parts = [function(ROOT / "dsh-setup.sh", name)[0] for name in
             ("have_tty", "pi_value", "pi_auth_key", "config_value_usable", "validate_gateway_url", "validate_collected_gateway_urls", "dsh_saved_query", "collect_credentials")]
    with tempfile.TemporaryDirectory(prefix="setup-dsh-credentials-") as d:
        tmp = pathlib.Path(d)
        agent = tmp / ".pi/agent"
        agent.mkdir(parents=True)
        routes = ("claude-newapi", "codex-newapi", "anthropic-newapi", "gemini-newapi")
        (agent / "models.json").write_text(json.dumps({"providers": {
            route: {"baseUrl": "https://gateway.example/v1", "apiKey": f"test-{route}-key"} for route in routes
        }}))
        (agent / "auth.json").write_text(json.dumps({
            "zai-coding-cn": {"type": "api_key", "key": "test-zai-key"},
            "kimi-coding": {"type": "api_key", "key": "test-kimi-key"},
        }))
        runner = tmp / "run.sh"
        node_bin = shutil.which("node") or str(pathlib.Path.home() / ".local/share/pi-node/current/bin/node")
        assert pathlib.Path(node_bin).is_file(), "DSH 凭据测试需要可用 Node"
        runner.write_text(f'''
HOME={tmp}; ROOT={tmp}; DSH_HOME_DIR={tmp}/dsh; JSON_NODE={node_bin}; NODE=; YES=0; CALL_LOG={tmp}/calls
ask() {{ printf ask >> "$CALL_LOG"; return 1; }}
{chr(10).join(parts)}
collect_credentials
validate_collected_gateway_urls
printf '%s|%s|%s\n' "$CLAUDE_NEWAPI_BASE_URL" "$CLAUDE_NEWAPI_API_KEY" "$ZAI_CODING_CN_API_KEY"
''')
        env = os.environ.copy()
        for key in list(env):
            if key.startswith(("CLAUDE_NEWAPI_", "CODEX_NEWAPI_", "ANTHROPIC_NEWAPI_", "GEMINI_NEWAPI_", "ZAI_CODING_CN_", "KIMI_CODING_")):
                env.pop(key)
        proc = subprocess.run(["bash", str(runner)], env=env, stdin=subprocess.DEVNULL, capture_output=True,
                              text=True, start_new_session=True)
        assert proc.returncode == 0, proc.stderr + proc.stdout
        assert proc.stdout.strip().splitlines()[-1] == "https://gateway.example/v1|test-claude-newapi-key|test-zai-key", proc.stdout
        assert not (tmp / "calls").exists(), "已有真实配置仍触发 DSH 输入"
        providers = {route: {"baseUrl": "https://gateway.example/v1", "apiKey": f"test-{route}-key"} for route in routes}
        output = tmp / "output"
        env["HOME"] = str(tmp)
        env.pop("DSH_HOME", None)
        env["XDG_DATA_HOME"] = str(output)
        for field, placeholder in (("baseUrl", "https://<YOUR_GATEWAY_HOST>"), ("apiKey", "  <YOUR_NEWAPI_API_KEY>  ")):
            invalid = json.loads(json.dumps(providers))
            invalid["claude-newapi"][field] = placeholder
            (agent / "models.json").write_text(json.dumps({"providers": invalid}))
            rejected = subprocess.run(["bash", str(ROOT / "dsh-setup.sh"), "-y"], env=env, stdin=subprocess.DEVNULL,
                                      capture_output=True, text=True, start_new_session=True)
            assert rejected.returncode != 0
            assert "占位符" in rejected.stdout + rejected.stderr
            assert not output.exists(), "占位符在拒绝前已经写入 DSH 目录"
        invalid = json.loads(json.dumps(providers))
        env["PATH"] = str(pathlib.Path(node_bin).parent) + os.pathsep + env["PATH"]
        for bad_url in ("https://example.invalid:99999", "http://256.1.1.1", "http://0x100.1.1.1", "http://example.1", "https://exa%mple.invalid"):
            invalid["claude-newapi"]["baseUrl"] = bad_url
            (agent / "models.json").write_text(json.dumps({"providers": invalid}))
            rejected = subprocess.run(["bash", str(ROOT / "dsh-setup.sh"), "-y"], env=env, stdin=subprocess.DEVNULL,
                                      capture_output=True, text=True, start_new_session=True)
            assert rejected.returncode != 0 and "有效的 http(s)" in rejected.stdout + rejected.stderr, bad_url
            assert not output.exists(), f"非法 URL 在拒绝前已经写入 DSH 目录：{bad_url}"
        whitespace = json.loads(json.dumps(providers))
        whitespace["claude-newapi"]["apiKey"] = " \t "
        (agent / "models.json").write_text(json.dumps({"providers": whitespace}))
        rejected = subprocess.run(["bash", str(ROOT / "dsh-setup.sh"), "-y"], env=env, stdin=subprocess.DEVNULL,
                                  capture_output=True, text=True, start_new_session=True)
        error_output = rejected.stdout + rejected.stderr
        assert rejected.returncode != 0 and "claude-newapi" in error_output and "apiKeyEnv" in error_output, error_output
        assert not output.exists(), "空白 key 在拒绝前已经创建正式 ROOT"
        missing = json.loads(json.dumps(providers))
        missing["claude-newapi"] = {"baseUrl": "", "apiKey": ""}
        (agent / "models.json").write_text(json.dumps({"providers": missing}))
        rejected = subprocess.run(["bash", str(ROOT / "dsh-setup.sh"), "-y"], env=env, stdin=subprocess.DEVNULL,
                                  capture_output=True, text=True, start_new_session=True)
        assert rejected.returncode != 0 and "CLAUDE_NEWAPI_BASE_URL" in rejected.stdout + rejected.stderr, rejected.stdout + rejected.stderr
        assert "/dev/tty" not in rejected.stdout + rejected.stderr
        assert not output.exists()
        (agent / "models.json").write_text(json.dumps({"providers": providers}))
        dsh_home = tmp / "dsh"
        patch = dsh_home / "profiles/headless/cordis.patch.yml"
        patch.parent.mkdir(parents=True)
        (dsh_home / ".credentials.yaml").write_text("version: 1\n")
        def write_patch(claude_url, gemini_key="gemini-newapi"):
            patch.write_text("- id: llm-pi-ai\n  config:\n    providers:\n" + "".join(
                f"      {gemini_key if route == 'gemini-newapi' else route}:\n        \"baseURL\": \"{claude_url if route == 'claude-newapi' else 'https://gateway.example/v1'}\" # gateway\n"
                for route in routes))
        write_patch("https://gateway.example/v1", "google")
        proc = subprocess.run(["bash", str(runner)], env=env, stdin=subprocess.DEVNULL, capture_output=True,
                              text=True, start_new_session=True)
        assert proc.returncode == 0, proc.stderr + proc.stdout
        auth = {"zai-coding-cn": {"type": "api_key", "key": "test-zai-key"},
                "kimi-coding": {"type": "api_key", "key": "test-kimi-key"},
                "claude-newapi": {"type": "api_key", "key": "test-auth-claude"}}
        (agent / "auth.json").write_text(json.dumps(auth))
        placeholder_models = json.loads(json.dumps(providers))
        placeholder_models["claude-newapi"]["apiKey"] = ""
        (agent / "models.json").write_text(json.dumps({"providers": placeholder_models}))
        env["CLAUDE_NEWAPI_API_KEY"] = "<YOUR_CLAUDE_KEY>"
        proc = subprocess.run(["bash", str(runner)], env=env, stdin=subprocess.DEVNULL, capture_output=True,
                              text=True, start_new_session=True)
        assert proc.returncode == 0 and proc.stdout.strip().splitlines()[-1].split("|")[1] == "test-auth-claude", proc.stdout + proc.stderr
        env.pop("CLAUDE_NEWAPI_API_KEY")
        (agent / "models.json").write_text(json.dumps({"providers": providers}))
        (agent / "auth.json").write_text(json.dumps({key: value for key, value in auth.items() if key != "claude-newapi"}))
        valid_patch = patch.read_text()
        write_patch("https://example.invalid:99999", "google")
        patch.write_text(patch.read_text() + "\n" + valid_patch)
        proc = subprocess.run(["bash", str(runner)], env=env, stdin=subprocess.DEVNULL, capture_output=True,
                              text=True, start_new_session=True)
        assert proc.returncode == 0, "未按宿主使用最后一个 llm-pi-ai 条目：" + proc.stderr + proc.stdout
        expression_patch = "- id: llm-pi-ai\n  config:\n    providers:\n" + "".join(
            f"      {'google' if route == 'gemini-newapi' else route}:\n"
            f"        baseURL: !!js '\"https://gateway.example/v1\"'\n"
            f"        apiKeyEnv: !!js '\"{route.upper().replace('-', '_')}_API_KEY\"'\n"
            for route in routes)
        patch.write_text(expression_patch)
        proc = subprocess.run(["bash", str(runner)], env=env, stdin=subprocess.DEVNULL, capture_output=True,
                              text=True, start_new_session=True)
        assert proc.returncode == 0, "合法 !!js 槽位被前置误拒：" + proc.stderr + proc.stdout
        provider_object = {
            ("google" if route == "gemini-newapi" else route): {
                "baseURL": "https://gateway.example/v1",
                "apiKeyEnv": route.upper().replace("-", "_") + "_API_KEY",
            } for route in routes
        }
        for expression_path in ("config", "providers"):
            if expression_path == "config":
                body = f"- id: llm-pi-ai\n  config: !!js '{json.dumps({'providers': provider_object})}'\n"
            else:
                body = f"- id: llm-pi-ai\n  config:\n    providers: !!js '{json.dumps(provider_object)}'\n"
            patch.write_text(body)
            proc = subprocess.run(["bash", str(runner)], env=env, stdin=subprocess.DEVNULL, capture_output=True,
                                  text=True, start_new_session=True)
            assert proc.returncode == 0, f"合法 {expression_path} !!js 被前置误拒：" + proc.stderr + proc.stdout
        (dsh_home / "cordis.patch.yml").write_text(json.dumps([{"id": "llm-pi-ai", "config": {"providers": provider_object}}]), encoding="utf-8")
        write_patch("https://example.invalid:99999", "google")
        proc = subprocess.run(["bash", str(runner)], env=env, stdin=subprocess.DEVNULL, capture_output=True,
                              text=True, start_new_session=True)
        assert proc.returncode == 0, "home 已覆盖旧非法 URL，前置仍提前拒绝：" + proc.stderr + proc.stdout
        (dsh_home / "cordis.patch.yml").unlink()
        disabled_env = env.copy()
        for route in routes:
            prefix = route.upper().replace("-", "_")
            disabled_env.pop(prefix + "_BASE_URL", None)
            disabled_env.pop(prefix + "_API_KEY", None)
        (agent / "models.json").write_text(json.dumps({"providers": {}}))
        for disabled in ("true", "1", "!!js true"):
            patch.write_text(f"- id: llm-pi-ai\n  disabled: {disabled}\n  config:\n    providers: {{}}\n- id: llm-deepseek\n  disabled: {disabled}\n", encoding="utf-8")
            proc = subprocess.run(["bash", str(runner)], env=disabled_env, stdin=subprocess.DEVNULL, capture_output=True,
                                  text=True, start_new_session=True)
            assert proc.returncode == 0, f"禁用状态 {disabled} 仍强制要求凭据：" + proc.stderr + proc.stdout
        (agent / "models.json").write_text(json.dumps({"providers": providers}))
        patch.write_text(valid_patch)
        write_patch("http://192.0.2.1.", "google")
        proc = subprocess.run(["bash", str(runner)], env=env, stdin=subprocess.DEVNULL, capture_output=True,
                              text=True, start_new_session=True)
        assert proc.returncode == 0 and proc.stdout.strip().splitlines()[-1].startswith("http://192.0.2.1.|"), proc.stdout + proc.stderr
        write_patch("https://gateway.example/v1", "google")
        only_ref = patch.read_text().replace('        "baseURL": "https://gateway.example/v1" # gateway\n', '', 1)
        only_ref = only_ref.replace('      claude-newapi:\n', '      claude-newapi:\n        "apiKeyEnv": "LOCAL_CLAUDE"\n')
        patch.write_text(only_ref)
        env["CLAUDE_NEWAPI_BASE_URL"] = "https://env.example/v1"
        env["LOCAL_CLAUDE"] = "test-local-claude"
        proc = subprocess.run(["bash", str(runner)], env=env, stdin=subprocess.DEVNULL, capture_output=True,
                              text=True, start_new_session=True)
        assert proc.returncode == 0, proc.stderr + proc.stdout
        assert proc.stdout.strip().splitlines()[-1].startswith("https://env.example/v1|"), proc.stdout
        env.pop("CLAUDE_NEWAPI_BASE_URL"); env.pop("LOCAL_CLAUDE")
        write_patch("https://gateway.example/v1", "google")
        custom = json.loads(json.dumps(providers))
        custom["gemini-newapi"]["apiKey"] = ""
        (agent / "models.json").write_text(json.dumps({"providers": custom}))
        patch.write_text(patch.read_text().replace('      google:\n', '      google:\n        "apiKeyEnv": "CUSTOM_GEMINI_KEY"\n'))
        env["GEMINI_NEWAPI_API_KEY"] = "test-default-key"
        rejected = subprocess.run(["bash", str(runner)], env=env, stdin=subprocess.DEVNULL,
                                  capture_output=True, text=True, start_new_session=True)
        error_output = rejected.stdout + rejected.stderr
        assert rejected.returncode != 0 and ("google" in error_output or "gemini-newapi" in error_output) and "apiKeyEnv" in error_output and "CUSTOM_GEMINI_KEY" not in error_output, error_output
        env["CUSTOM_GEMINI_KEY"] = "test-custom-key"
        proc = subprocess.run(["bash", str(runner)], env=env, stdin=subprocess.DEVNULL, capture_output=True,
                              text=True, start_new_session=True)
        assert proc.returncode == 0, proc.stderr + proc.stdout
        env.pop("CUSTOM_GEMINI_KEY")
        (dsh_home / ".credentials.yaml").write_text("version: 1\nrefs: {CUSTOM_GEMINI_KEY: test-custom-key}\n")
        proc = subprocess.run(["bash", str(runner)], env=env, stdin=subprocess.DEVNULL, capture_output=True,
                              text=True, start_new_session=True)
        assert proc.returncode == 0, proc.stderr + proc.stdout
        for bad_value in ("<YOUR_API_KEY>", "null"):
            (dsh_home / ".credentials.yaml").write_text(f"version: 1\nrefs:\n  CUSTOM_GEMINI_KEY: {bad_value}\n")
            rejected = subprocess.run(["bash", str(runner)], env=env, stdin=subprocess.DEVNULL,
                                      capture_output=True, text=True, start_new_session=True)
            error_output = rejected.stdout + rejected.stderr
            assert rejected.returncode != 0 and ("google" in error_output or "gemini-newapi" in error_output) and "引用" in error_output and "CUSTOM_GEMINI_KEY" not in error_output, error_output
        (dsh_home / ".credentials.yaml").write_text("version: 1\n")
        (agent / "models.json").write_text(json.dumps({"providers": providers}))
        env.pop("GEMINI_NEWAPI_API_KEY")
        write_patch("https://<YOUR_GATEWAY_HOST>")
        rejected = subprocess.run(["bash", str(runner)], env=env, stdin=subprocess.DEVNULL,
                                  capture_output=True, text=True, start_new_session=True)
        assert rejected.returncode != 0 and "占位符" in rejected.stdout + rejected.stderr
        write_patch("https://example.invalid:99999")
        rejected = subprocess.run(["bash", str(runner)], env=env, stdin=subprocess.DEVNULL,
                                  capture_output=True, text=True, start_new_session=True)
        assert rejected.returncode != 0 and "有效的 http(s)" in rejected.stdout + rejected.stderr
    print("DSH 凭据：真实 YAML／末行／表达式通过；占位符、非法 URL、空白或缺值在写入前拒绝")


def check_dsh_cold_node_url():
    with tempfile.TemporaryDirectory(prefix="setup-dsh-cold-node-") as d:
        tmp = pathlib.Path(d)
        bindir = tmp / "bin"
        bindir.mkdir()
        for name in ("bash", "tar", "python3", "uname", "mkdir", "mv", "dirname", "cp", "rm", "date",
                     "tr", "cat", "chmod", "ln", "grep", "sort", "mktemp", "readlink", "sed", "awk", "basename", "head", "gzip", "cut", "xargs"):
            source = shutil.which(name)
            if source:
                os.symlink(source, bindir / name)
        node_bin = shutil.which("node") or str(pathlib.Path.home() / ".local/share/pi-node/current/bin/node")
        node_dist = tmp / "node-dist/bin"
        node_dist.mkdir(parents=True)
        wrapper = node_dist / "node"
        wrapper.write_text(f'#!/bin/sh\nexec "{node_bin}" "$@"\n')
        wrapper.chmod(0o755)
        archive = tmp / "node.tar.gz"
        with tarfile.open(archive, "w:gz") as tar:
            tar.add(node_dist.parent, arcname=".")
        curl = bindir / "curl"
        curl.write_text('''#!/bin/bash
case "$*" in
  *nodejs.org*)
    out=""
    while [ $# -gt 0 ]; do
      if [ "$1" = -o ]; then out="$2"; shift 2; else shift; fi
    done
    cp "$FAKE_NODE_TAR" "$out"
    ;;
  *) printf '%s\\n' "$*" >> "$UNEXPECTED_CURL"; exit 1 ;;
esac
''')
        curl.chmod(0o755)
        agent = tmp / ".pi/agent"
        agent.mkdir(parents=True)
        routes = ("claude-newapi", "codex-newapi", "anthropic-newapi", "gemini-newapi")
        (agent / "models.json").write_text(json.dumps({"providers": {
            route: {"baseUrl": "https://exa%mple.invalid", "apiKey": f"test-{route}"} for route in routes
        }}))
        (agent / "auth.json").write_text("{}")
        output = tmp / "output"
        env = {"HOME": str(tmp), "PATH": str(bindir), "XDG_DATA_HOME": str(output),
               "FAKE_NODE_TAR": str(archive), "UNEXPECTED_CURL": str(tmp / "unexpected-curl")}
        proc = subprocess.run([BASH, str(ROOT / "dsh-setup.sh"), "-y"], env=env,
                              stdin=subprocess.DEVNULL, capture_output=True, text=True, start_new_session=True)
        assert proc.returncode != 0 and "有效的 http(s)" in proc.stdout + proc.stderr, proc.stdout + proc.stderr
        assert not output.exists(), "冷机非法 URL 在 Node 校验前已创建正式 ROOT"
        assert not (tmp / "unexpected-curl").exists(), "非法 URL 后仍继续下载套件"
    print("DSH 冷机：无系统 Node 时仅用暂存 Node 校验，非法 URL 不创建 ROOT")


def check_dsh_python_versions():
    body = function(ROOT / "dsh-setup.sh", "resolve_python3")[0]
    with tempfile.TemporaryDirectory(prefix="setup-dsh-python-") as d:
        tmp = pathlib.Path(d)
        bindir = tmp / "bin"
        bindir.mkdir()
        stub = '''#!/bin/sh
case "$MODE:$2" in
  3.10:*) exit 0 ;;
  3.9:*"(3, 10)"*) exit 1 ;;
  3.9:*) exit 0 ;;
  *) exit 1 ;;
esac
'''
        for name in ("python3", "python"):
            candidate = bindir / name
            candidate.write_text(stub)
            candidate.chmod(0o755)
        runner = tmp / "run.sh"
        runner.write_text(body + '\nresolve_python3 "$1"\n')
        env = {"PATH": str(bindir), "HOME": str(tmp)}
        for mode, minimum, expected in (("2.7", "6", 1), ("3.9", "6", 0), ("3.9", "10", 1), ("3.10", "10", 0)):
            env["MODE"] = mode
            proc = subprocess.run([BASH, str(runner), minimum], env=env,
                                  capture_output=True, text=True)
            assert proc.returncode == expected, (mode, minimum, proc.stderr)
    print("DSH Python：拒绝 Python 2；AGENTS 可用 3.9，PPT 前置要求 3.10+")


def check_codex_disabled_with_python_fallback():
    parts = [function(ROOT / "codex-setup.sh", name)[0] for name in
             ("resolve_python3", "value", "pval", "mem_disabled")]
    with tempfile.TemporaryDirectory(prefix="setup-codex-disabled-") as d:
        tmp = pathlib.Path(d)
        bin_dir = tmp / "bin"
        bin_dir.mkdir()
        python = bin_dir / "python"
        python.write_text(f'#!/bin/bash\nexec "{sys.executable}" "$@"\n')
        python.chmod(0o755)
        config = tmp / "config.toml"
        config.write_text('[plugins."claude-mem@claude-mem-local"]\nenabled = false\n')
        runner = tmp / "run.sh"
        runner.write_text(f'''
HOME={tmp}; BIN_EXT=""; IS_WIN=0; CONFIG={config}; PLAN_PYTHON_UV=0
{chr(10).join(parts)}
resolve_python3 || exit 1
if mem_disabled; then printf 'MEM=0\n'; else printf 'MEM=1\n'; fi
''')
        proc = subprocess.run([BASH, str(runner)], env={"PATH": str(bin_dir), "HOME": str(tmp)},
                              capture_output=True, text=True)
        assert proc.returncode == 0 and proc.stdout.strip() == "MEM=0", proc.stderr + proc.stdout
        codex = (ROOT / "codex-setup.sh").read_text(encoding="utf-8")
        assert "elif mem_disabled" in codex
        assert "无可用 Python，无法核对 Codex TOML" in codex
        assert "elif ! { command -v python3 >/dev/null 2>&1 && python3 -c pass >/dev/null 2>&1; }; then" in codex
    print("Codex：仅有 python 也能识别显式禁用，执行前再次核对；无解释器保守跳过")


def check_python_fallback():
    body, _, _ = function(ROOT / "pi-setup.sh", "resolve_python3")
    with tempfile.TemporaryDirectory(prefix="setup-python-") as d:
        tmp = pathlib.Path(d)
        bin_dir = tmp / "bin"
        bin_dir.mkdir()
        os.symlink(BASH, bin_dir / "bash")
        uv = bin_dir / "uv"
        uv.write_text('#!/bin/bash\nif [ "$1 $2" = "python install" ]; then printf install >> "$UV_LOG"; exit 0; fi\nif [ "$1 $2" = "python find" ]; then printf "%s" "$FAKE_PY"; exit 0; fi\nexit 1\n')
        fake = bin_dir / "fake-python"
        fake.write_text("#!/bin/bash\nexit 0\n")
        uv.chmod(0o755)
        fake.chmod(0o755)
        runner = tmp / "run.sh"
        env = os.environ.copy() | {"PATH": str(bin_dir), "HOME": str(tmp), "UV_LOG": str(tmp / "uv.log"), "FAKE_PY": str(fake)}
        runner.write_text(f'BIN_EXT=""; IS_WIN=0; PLAN_PYTHON_UV=0\n{body}\nresolve_python3\n')
        refused = subprocess.run([str(bin_dir / "bash"), str(runner)], env=env, capture_output=True, text=True)
        assert refused.returncode != 0 and not (tmp / "uv.log").exists(), "拒绝后仍调用 uv"
        runner.write_text(f'BIN_EXT=""; IS_WIN=0; PLAN_PYTHON_UV=1\n{body}\nresolve_python3 && bash --noprofile --norc -c \'python3 -c pass\'\n')
        subprocess.run([str(bin_dir / "bash"), str(runner)], env=env, capture_output=True, text=True, check=True)
        assert (tmp / "uv.log").read_text() == "install"
    print("Python 兜底：拒绝零安装，允许后子 Bash 继承解释器")


def check_cold_windows_plan():
    body = "\n".join(function(ROOT / "pi-setup.sh", fn)[0]
                     for fn in ("node_ver_ge", "runtime_activate_fnm", "bun_probe_state", "collect_setup_plan"))
    with tempfile.TemporaryDirectory(prefix="setup-cold-win-") as d:
        tmp = pathlib.Path(d)
        bin_dir = tmp / "bin"
        bin_dir.mkdir()
        for name in ("bash", "grep", "sed", "head", "awk", "cut", "basename", "dirname", "mktemp", "rm", "cp", "mv", "mkdir", "uname", "date", "chmod", "tar", "tr"):
            source = shutil.which(name)
            if source:
                os.symlink(source, bin_dir / name)
        (tmp / "modules").mkdir()
        (tmp / "modules/run.sh").write_text((ROOT / "modules/run.sh").read_text(encoding="utf-8"))
        runner = tmp / "plan.sh"
        runner.write_text(f'''
IS_WIN=1; BIN_EXT=.exe; ASSUME_YES=1
HOME={tmp}; AGENT_DIR={tmp}/.pi/agent
SETTINGS={tmp}/settings.json; OC_MC_CACHE={tmp}/oc-cache; SELF_RAW=https://invalid.example
SKILLS_EXTERNAL=skip; AGENTS_TAIL=0
ask() {{ [ "${{2:-N}}" = Y ]; }}
net_ok() {{ return 0; }}
curl() {{ return 1; }}
_pkg_registered() {{ return 1; }}
acquire_source() {{ SOURCE_ROOT=/nonexistent; return 0; }}
collect_gateway_values() {{ return 0; }}
{body}
collect_setup_plan
printf '%s %s %s %s %s %s\n' "$PLAN_NODE" "$PLAN_BUN" "$PLAN_PI_INSTALL" "$PLAN_PI_PKGS" "$PLAN_MEM_RUNTIME" "$PLAN_SKILLS_EXTERNAL$PLAN_AGENTS_TAIL"
''')
        env = os.environ.copy() | {"PATH": str(bin_dir), "HOME": str(tmp)}
        proc = subprocess.run([str(bin_dir / "bash"), str(runner)], env=env, stdin=subprocess.DEVNULL,
                              capture_output=True, text=True, start_new_session=True)
        assert proc.returncode == 0, proc.stderr + proc.stdout
        assert proc.stdout.strip().splitlines()[-1] == "1 1 1 1 1 00", proc.stdout
    print("冷启动计划：无 Node/Python 仍选装 Pi 与配套包，环境预答不被覆盖")


def check_write_refusal():
    parts = []
    for name in ("prune_legacy_ui_packages", "ensure_image_gen", "ensure_mem_provider", "ensure_mem_worker_keys"):
        body, _, _ = function(ROOT / "pi-setup.sh", name)
        parts.append(body)
    script = "\n".join(parts) + '\nPLAN_WRITE_CFG=0\nprune_legacy_ui_packages\nensure_image_gen\nensure_mem_provider /nonexistent\nensure_mem_worker_keys /nonexistent\n'
    proc = subprocess.run(["bash", "-c", script], capture_output=True, text=True)
    assert proc.returncode == 0, proc.stderr
    assert "`pi install" not in (ROOT / "pi-setup.sh").read_text(encoding="utf-8")
    pi = (ROOT / "pi-setup.sh").read_text(encoding="utf-8")
    for needle in (
        'elif [ "${PLAN_PI_PKGS:-0}" = 1 ] && [ "${PLAN_WRITE_CFG:-1}" = 1 ]; then',
        '[ "$mcp_ready" = 1 ] && [ "$mcp_needed" = 1 ] && [ "${PLAN_WRITE_CFG:-1}" = 1 ]',
        'elif [ "${PLAN_MEM_RUNTIME:-0}" = 1 ] && [ "${PLAN_WRITE_CFG:-1}" = 1 ]; then',
        'if [ "${PLAN_WRITE_CFG:-1}" = 1 ]; then chmod 600 "$MODELS"',
        '[ "${PLAN_WRITE_CFG:-1}" != 1 ] || [ ! -f "$AUTH" ] || chmod 600 "$AUTH"',
    ):
        assert needle in pi, f"Pi 写入门缺失：{needle}"
    oc = (ROOT / "opencode-setup.sh").read_text(encoding="utf-8")
    assert 'if [ "$PLAN_WRITE_CFG" = 1 ]; then chmod 600 "$SETTINGS"' in oc
    assert 'if [ "$PLAN_WRITE_CFG" = 1 ]; then\n    echo "Ponytail 已登记' in oc
    codex = (ROOT / "codex-setup.sh").read_text(encoding="utf-8")
    assert 'if [ "$PLAN_MEM" = 1 ] && [ "$PLAN_WRITE_CFG" = 1 ]; then\n    collect_gateway_values' in codex
    print("拒绝配置写入：辅助修复、安装登记、MCP、官方安装器与权限修改均受同一门控")


def check_pi_magic_guard():
    pi_text = (ROOT / "pi-setup.sh").read_text(encoding="utf-8")
    plan = pi_text[pi_text.index("local oc_pinned_plan"):pi_text.index("if _pkg_registered npm:@cortexkit/pi-magic-context")]
    assert "npm view @cortexkit/pi-magic-context version 2>/dev/null || true" not in plan and 'if [ "$pi_plan_query_ok" != 1 ]' in plan
    assert "mc_cache_version" in plan, "计划阶段未用与执行共享的缓存版本探测"
    # 计划与执行共用同一探测:V2 的 npm/<代次>/ 布局必须被读到,否则会误判为"没有缓存"而放行
    helper = "\n".join(function(ROOT / "pi-setup.sh", name)[0] for name in ("mc_cache_state", "mc_cache_version"))
    guard = function(ROOT / "pi-setup.sh", "mc_guard")[0]
    with tempfile.TemporaryDirectory(prefix="setup-pi-mc-guard-") as d:
        tmp = pathlib.Path(d)
        cache = tmp / "cache"
        cache.mkdir()
        (cache / "package.json").write_text('{"dependencies":{"@cortexkit/opencode-magic-context":"1.0.0"}}')
        bindir = tmp / "bin"
        bindir.mkdir()
        os.symlink(PY3, bindir / "python3")
        os.symlink(BASH, bindir / "bash")
        npm = bindir / "npm"
        npm.write_text('#!/bin/sh\nprintf "%s\\n" "${NPM_VERSION:-}"\n[ "${NPM_FAIL:-0}" != 1 ] || exit 1\n')
        npm.chmod(0o755)
        def run_guard(oc_cache, npm_cache: str | pathlib.Path = "", **extra):
            env = dict(os.environ, **{"PATH": str(bindir), "NPM_FAIL": "0"})
            env.update({k: str(v) for k, v in extra.items()})
            script = (f'OC_MC_CACHE={oc_cache}; OC_NPM_CACHE={npm_cache}; PLAN_MC_BLOCKED=1; PLAN_OC_CACHE_CLEAN=0\n'
                      f'{helper}\n{guard}\nmc_guard >/dev/null 2>&1\nprintf "%s" "$mc_blocked"\n')
            return subprocess.run(["bash", "-c", script], env=env, capture_output=True, text=True, check=True)
        for version, fail, expected in (("", True, "1"), ("1.0.0", True, "1"), ("1.0.0", False, "0"), ("2.0.0", False, "1")):
            proc = run_guard(cache, NPM_VERSION=version, NPM_FAIL="1" if fail else "0")
            assert proc.stdout == expected, (version, fail, proc.stdout, proc.stderr)
        (cache / "package.json").write_text("{invalid")
        assert run_guard(cache).stdout == "1", "清单损坏时解除了已确认阻断"
        (cache / "package.json").unlink()
        assert run_guard(cache).stdout == "1", "清单缺失但缓存仍在时解除了已确认阻断"
        cache.rmdir()
        assert run_guard(cache).stdout == "0", "缓存确实移除后仍保持阻断"

        # 原样复现 opencode V2 布局:npm/<数字代次>/node_modules/…/package.json,没有 packages/ 清单。
        # 只按旧 packages/ 探测会把它当成"没有缓存"而放行;共享探测必须取最新代次的版本。
        v2 = tmp / "npm/@cortexkit/opencode-magic-context@latest"
        for gen, ver in (("1700000000000", "0.49.75"), ("1700000000001", "0.49.76")):
            pkg = v2 / gen / "node_modules/@cortexkit/opencode-magic-context"
            pkg.mkdir(parents=True)
            (pkg / "package.json").write_text(json.dumps({"name": "@cortexkit/opencode-magic-context", "version": ver}))
        (v2 / "1700000000000/package.json").write_text('{"dependencies":{"@cortexkit/opencode-magic-context":"0.49.75"}}')
        assert run_guard(tmp / "no-old-layout", v2, NPM_VERSION="0.49.76").stdout == "0", "V2 与 Pi 版本一致却仍阻断"
        assert run_guard(tmp / "no-old-layout", v2, NPM_VERSION="0.49.77").stdout == "1", "V2 版本不一致被当成没有缓存而放行"
        assert run_guard(tmp / "no-old-layout", v2, NPM_VERSION="").stdout == "1", "无法核实 Pi 版本时放行了 V2 缓存"
        assert run_guard(tmp / "no-old-layout", tmp / "empty-npm").stdout == "0", "两处都没有缓存时仍阻断（应沿用旧行为放行）"
        (v2 / "1700000000001/node_modules/@cortexkit/opencode-magic-context/package.json").write_text("{invalid")
        cache.mkdir(); (cache / 'package.json').write_text('{"dependencies":{"@cortexkit/opencode-magic-context":"0.49.75"}}')
        assert run_guard(cache, v2, NPM_VERSION='0.49.75').stdout == '1', '最新代次损坏不可回退到碰巧匹配的旧版本'
        assert run_guard(tmp / "no-old-layout", v2, NPM_VERSION="0.49.76").stdout == "1", "V2 最新代次清单损坏仍放行"
        if hasattr(os, "geteuid") and os.geteuid() != 0:
            locked = tmp / "locked"
            locked_cache = locked / "cache"
            locked_cache.mkdir(parents=True)
            (locked_cache / "package.json").write_text("{invalid")
            locked.chmod(0)
            try:
                assert run_guard(locked_cache).stdout == "1", "父目录不可遍历被当成缓存已移除"
            finally:
                locked.chmod(0o755)
        broken = tmp / "broken-cache"
        broken.symlink_to(tmp / "missing-target", target_is_directory=True)
        assert run_guard(broken).stdout == "1", "不可解析的缓存链接被当成已移除"
        broken_parent = tmp / "broken-parent"
        broken_parent.symlink_to(tmp / "missing-parent", target_is_directory=True)
        parent_cache = broken_parent / "cache"
        assert run_guard(parent_cache).stdout == "1", "父级链接断开被当成缓存不存在"
    print("Pi magic-context：复查失败保持阻断；仅版本一致或缓存移除才解除")


def check_context_mode_retirement():
    with tempfile.TemporaryDirectory(prefix="setup-cm-retire-") as d:
        tmp = pathlib.Path(d)
        agent = tmp / "pi agent"
        vendor = agent / "vendor/context-mode"
        vendor.mkdir(parents=True)
        settings = agent / "settings.json"
        keep = ["npm:context-mode", "vendor/context-mode-old", "npm:@cortexkit/pi-magic-context", {"source": "../other/vendor/context-mode"}]
        original = {"packages": ["vendor/context-mode", {"source": str(vendor)}, *keep], "custom": "keep"}
        settings.write_text(json.dumps(original))
        script = function(ROOT / "pi-setup.sh", "retire_context_mode")[0] + '\nnpath() { printf %s "$1"; }\nretire_context_mode\n'

        def retire(write="1"):
            return subprocess.run([BASH, "-ec", script], env=agents_env(tmp, AGENT_DIR=str(agent), PLAN_WRITE_CFG=write),
                                  capture_output=True, text=True, check=True)
        retire()  # 同路径无受管标记
        assert json.loads(settings.read_text()) == original and vendor.is_dir()
        (vendor / "VENDORED.json").write_text('{"upstream":{"name":"context-mode"}}')
        retire("0")
        assert json.loads(settings.read_text()) == original and vendor.is_dir()
        retire()
        assert not vendor.exists() and json.loads(settings.read_text()) == {**original, "packages": keep}
        retire()
        backup, = agent.glob("context-mode.bak-*")
        assert json.loads((backup / "settings.json").read_text()) == original and (backup / "package").is_dir()

        prune = function(ROOT / "pi-setup.sh", "prune_legacy_ui_packages")[0]
        settings.write_text('{"packages":["npm:pi-pretty-tui",{"source":"npm:pi-atelier"},{"source":"npm:pi-zentui"},{"source":"npm:other"}]}')
        subprocess.run(["bash", "-c", prune + '\nPLAN_WRITE_CFG=1\nprune_legacy_ui_packages\n'],
                       env=agents_env(tmp, SETTINGS=str(settings)), capture_output=True, text=True, check=True)
        assert json.loads(settings.read_text())["packages"] == [{"source": "npm:other"}]
    print("Pi 退役：保留自装包与未授权配置，备份移走受管包，重跑幂等")


def check_external_skip_filter():
    text = (ROOT / "skills-external.sh").read_text(encoding="utf-8")
    defs_match = re.search(r'^(CORE_DESIGN_SKILLS=.*?^ALL_DESIGN_SKILLS=.*?)$', text, re.S | re.M)
    assert defs_match is not None
    match = re.search(r"names=\(\)\nfor name in \$third; do\n.*?^done", text, re.S | re.M)
    assert match is not None
    for profile, expected_tail in (
        ("skip", ["other-third"]),
        ("core", ["interface-design", "impeccable", "frontend-design", "web-design-guidelines", "emil-design-eng", "animate", "other-third"]),
        ("full", ["interface-design", "impeccable", "frontend-design", "web-design-guidelines", "emil-design-eng", "animate", "huashu-design", "design-taste-frontend", "review-animations", "pick-ui-library", "other-third"]),
    ):
        script = f'''
{defs_match.group(1)}
third="$ALL_DESIGN_SKILLS other-third"
design_profile={profile}
claude_safe() {{ return 0; }}
{match.group(0)}
printf 'NAMES:%s\\n' "${{names[*]}}"
'''
        proc = subprocess.run(["bash", "-c", script], capture_output=True, text=True, check=True)
        last = proc.stdout.splitlines()[-1]
        assert last == "NAMES:" + " ".join(expected_tail), (profile, proc.stdout)
    assert "skills@latest update -g -y" in text, "通用 update 未启用跳过删除确认的非交互模式"
    print("外部依赖：skip/core/full 过滤正确；通用 update 非交互且不删除未选项")


def check_base_mcp_routes():
    with tempfile.TemporaryDirectory(prefix="setup-base-mcp-") as td:
        home = pathlib.Path(td)
        bindir = home / ".local/bin"
        bindir.mkdir(parents=True)
        codegraph = bindir / "codegraph"
        codegraph.write_text("#!/bin/sh\nexit 0\n", encoding="utf-8")
        codegraph.chmod(0o755)
        pi = home / ".pi/agent/mcp.json"
        pi.parent.mkdir(parents=True)
        pi.write_text(json.dumps({"mcpServers": {"web": {"url": "https://web.example/mcp", "headers": {"X-Suite": "preserve"}}}}))
        env = agents_env(home, PATH=f"{bindir}:{os.environ['PATH']}", MCPHUB_HOST="", AGENT_SKILLS_NO_CONFIG_WRITE="0")
        script = ROOT / "scripts/migrate-agents-tail.py"
        codex = home / ".codex/config.toml"
        codex.parent.mkdir(parents=True)
        codex.write_text('# preserve this comment\n[mcp_servers.custom]\ncommand = "kept"\n')

        def run(host, **extra):
            return subprocess.run([sys.executable, script, "--base-mcp", host], env=env | extra,
                                  stdin=subprocess.DEVNULL, capture_output=True, text=True, check=False)
        # A URL in the higher-priority OpenCode JSONC layer must not inherit headers from JSON.
        oc = home / ".config/opencode"
        oc.mkdir(parents=True)
        (oc / "opencode.json").write_text(json.dumps({"mcp": {"servers": {"web": {
            "url": "https://old.example/mcp/web", "headers": {"Authorization": "DUMMY_OLD"},
        }}}}))
        (oc / "opencode.jsonc").write_text('{"mcp":{"servers":{"web":{"url":"https://new.example/mcp/web"}}}}')
        result = run("dsh", OPENCODE_CONFIG_DIR=str(oc), PI_CODING_AGENT_DIR=str(home / ".pi/no-web"))
        assert result.returncode == 0, result.stdout + result.stderr
        web = json.loads(result.stdout)["web"]
        assert web == {"url": "https://new.example/mcp/web"}, web

        (oc / "opencode.jsonc").write_text('{"mcp":{"servers":{"web":{"serverUrl":"https://alias.example/mcp/web"}}}}')
        result = run("dsh", OPENCODE_CONFIG_DIR=str(oc), PI_CODING_AGENT_DIR=str(home / ".pi/no-web"))
        assert result.returncode == 0, result.stdout + result.stderr
        web = json.loads(result.stdout)["web"]
        assert web == {"url": "https://alias.example/mcp/web"}, web

        (oc / "opencode.jsonc").write_text(json.dumps({"mcp": {"servers": {"web": {
            "serverUrl": "https://new.example/mcp/web", "headers": {"Authorization": "DUMMY_NEW"},
        }}}}))
        result = run("dsh", OPENCODE_CONFIG_DIR=str(oc), PI_CODING_AGENT_DIR=str(home / ".pi/no-web"))
        assert result.returncode == 0, result.stdout + result.stderr
        web = json.loads(result.stdout)["web"]
        assert web == {"url": "https://new.example/mcp/web", "headers": {"Authorization": "DUMMY_NEW"}}, web

        (oc / "opencode.jsonc").write_text('{"mcp":{"servers":{"web":{"serverUrl":"https://old.example/mcp/web"}}}}')
        result = run("dsh", OPENCODE_CONFIG_DIR=str(oc), PI_CODING_AGENT_DIR=str(home / ".pi/no-web"))
        assert result.returncode == 0, result.stdout + result.stderr
        web = json.loads(result.stdout)["web"]
        assert web == {"url": "https://old.example/mcp/web", "headers": {"Authorization": "DUMMY_OLD"}}, web

        (oc / "opencode.jsonc").write_text(json.dumps({"mcp": {"servers": {"web": {
            "serverUrl": "https://old.example/mcp/web", "headers": {"X-High": "DUMMY_HIGH"},
        }}}}))
        result = run("dsh", OPENCODE_CONFIG_DIR=str(oc), PI_CODING_AGENT_DIR=str(home / ".pi/no-web"))
        assert result.returncode == 0, result.stdout + result.stderr
        web = json.loads(result.stdout)["web"]
        assert web == {"url": "https://old.example/mcp/web", "headers": {"X-High": "DUMMY_HIGH"}}, web

        first = run("codex", MCPHUB_HOST="https://web.example/mcp")
        assert first.returncode == 0, first.stdout + first.stderr
        toml = codex.read_text()
        import tomllib
        assert "# preserve this comment" in toml
        assert tomllib.loads(toml)["mcp_servers"]["web"]["http_headers"] == {"X-Suite": "preserve"}
        assert "mcp_servers.custom" in toml and 'command = "kept"' in toml
        assert run("codex", CODEX_HOME=str(codex.parent)).returncode == 0 and codex.read_text() == toml

        claude = home / ".claude.json"
        claude.write_text(json.dumps({"mcpServers": {"web": {}}}))
        result = run("claude")
        assert result.returncode == 0, result.stdout + result.stderr
        web = json.loads(claude.read_text())["mcpServers"]["web"]
        assert web == {"type": "http", "url": "https://web.example/mcp", "headers": {"X-Suite": "preserve"}}, web

        claude.write_text(json.dumps({"mcpServers": {"web": {
            "url": "", "headers": {"Authorization": "DUMMY_OLD"},
        }}}))
        result = run("claude", MCPHUB_HOST="https://new.example/mcp")
        assert result.returncode == 0, result.stdout + result.stderr
        web = json.loads(claude.read_text())["mcpServers"]["web"]
        assert web == {"type": "http", "url": "https://new.example/mcp"}, web

        claude.write_text(json.dumps({"mcpServers": {"web": {
            "url": "", "headers": {"Authorization": "DUMMY_OLD"},
        }}}))
        result = run("claude", MCPHUB_HOST="https://web.example/mcp")
        assert result.returncode == 0, result.stdout + result.stderr
        web = json.loads(claude.read_text())["mcpServers"]["web"]
        assert web == {"type": "http", "url": "https://web.example/mcp",
                       "headers": {"X-Suite": "preserve"}}, web

        claude.write_text(json.dumps({"mcpServers": {"mcphub-web": {"type": "http", "url": "https://web.example/mcp", "headers": {"X-Suite": "preserve"}}, "custom": {"command": "kept"}}}))
        result = run("claude")
        assert result.returncode == 0, result.stdout + result.stderr
        servers = json.loads(claude.read_text())["mcpServers"]
        assert "web" not in servers and servers["mcphub-web"]["headers"] == {"X-Suite": "preserve"}
        assert servers["custom"]["command"] == "kept" and servers["codegraph"]["command"] == str(codegraph)

        agy = home / ".gemini/config/mcp_config.json"
        agy.parent.mkdir(parents=True)
        agy.write_text(json.dumps({"mcpServers": {"custom": {"command": "kept"}, "codegraph": {"url": "https://remote.example/mcp"}}}))
        result = run("antigravity")
        assert result.returncode == 0, result.stdout + result.stderr
        servers = json.loads(agy.read_text())["mcpServers"]
        assert servers["custom"]["command"] == "kept" and servers["codegraph"]["url"] == "https://remote.example/mcp"
        assert servers["web"]["url"] == "https://web.example/mcp" and (agy.stat().st_mode & 0o777) == 0o600

        assert json.loads(run("dsh", MCPHUB_HOST="other.example").stdout)["web"] == {"url": "https://other.example/mcp/web"}
        result = run("dsh")
        assert result.returncode == 0, result.stdout + result.stderr
        assert json.loads(result.stdout)["web"]["headers"] == {"X-Suite": "preserve"}
        assert json.loads(run("dsh", AGENT_SKILLS_SKIP_CODEGRAPH="1").stdout) == {"web": json.loads(result.stdout)["web"]}
        print("OpenCode JSON/JSONC 地址变更丢弃旧请求头；Claude 空 Web 槽位补 HTTP 类型；其余宿主路由与重跑保留自定义项")


def check_retired_mcp():
    import tomllib
    with tempfile.TemporaryDirectory(prefix="retired-mcp-") as td:
        home = pathlib.Path(td)
        codex, claude, agy = home / ".codex/config.toml", home / ".claude.json", home / ".gemini/config/mcp_config.json"
        t3 = home / ".t3/userdata/providers/antigravity/one/config/mcp_config.json"
        for path in (codex, agy, t3):
            path.parent.mkdir(parents=True)
        toml = '# preserve this comment\n[mcp_servers.custom]\ncommand = "kept"\n'

        codex_step = next(block for block in (ROOT / "codex-setup.sh").read_text().split("\n\n")
                          if "PLAN_WRITE_CFG" in block and "--retire-context-mode codex" in block)

        def run(host, **extra):
            cmd = [sys.executable, ROOT / "scripts/migrate-agents-tail.py", "--retire-context-mode", host]
            if host == "codex":
                cmd = [BASH, "-euc", codex_step]
                extra.setdefault("PLAN_WRITE_CFG", "1")
            return subprocess.run(cmd, env=agents_env(home, SOURCE_ROOT=str(ROOT), **extra), capture_output=True, check=True)

        vendor = home / ".local/share/agent-skills/context-mode"
        vendor.mkdir(parents=True)
        (vendor / "VENDORED.json").write_text('{"upstream":{"name":"context-mode"}}')
        server = str(vendor / "server.mjs")
        table = '[mcp_servers.context_mode]\ncommand = "node"\nargs = ' + json.dumps([server, "--agent", "codex"]) + '\n'
        codex.write_text(table)
        run("codex", PLAN_WRITE_CFG="0")
        assert codex.read_text() == table and vendor.exists(), "拒绝配置写入时仍移除了 Codex MCP 或共享副本"
        codex.write_text(toml + '\n' + table + '[other]\nkeep = true\n')
        for path, agent in [(claude, "claude-code"), (agy, "gemini"), (t3, "gemini")]:
            path.write_text(json.dumps({"mcpServers": {
                "custom": {"command": "kept"}, "context_mode": {"command": "node", "args": [server, "--agent", agent]},
            }}))
        assert run("codex", AGENT_SKILLS_NO_CONFIG_WRITE="1").returncode == 0 and server in codex.read_text()
        for host, path in [("codex", codex), ("claude", claude), ("antigravity", agy)]:
            assert vendor.is_dir(), "未选宿主仍在使用共享服务"
            assert run(host).returncode == 0
            raw = path.read_bytes()
            assert b"context_mode" not in raw and b"custom" in raw
            assert run(host).returncode == 0 and path.read_bytes() == raw
        assert b"context_mode" not in t3.read_bytes() and b"custom" in t3.read_bytes()
        assert not vendor.exists() and tomllib.loads(codex.read_text())["other"]["keep"]
        assert "# preserve this comment" in codex.read_text()
        codex.write_text(table)
        assert run("codex").returncode == 0 and not tomllib.loads(codex.read_text())
        claude.write_text('{"mcpServers":{"context_mode":{"command":"custom"}}}')
        assert run("claude").returncode == 0 and json.loads(claude.read_text())["mcpServers"]["context_mode"] == {"command": "custom"}
        print("Codex、Claude、agy 退役：未选宿主、自装服务与 T3 独立配置保留，重跑幂等")


def path_without(*cmds):
    return os.pathsep.join(
        p for p in os.environ["PATH"].split(os.pathsep)
        if not any((pathlib.Path(p) / c).is_file() for c in cmds)
    )


def check_ponytail_hosts_install():
    module = ROOT / "modules/ponytail-hosts/setup.sh"
    source = module.read_text(encoding="utf-8")
    assert "# default: N" in source and "# hosts: any" in source
    with tempfile.TemporaryDirectory(prefix="setup-ponytail-hosts-") as td:
        home = pathlib.Path(td)
        bindir = home / "bin"
        state = home / "state"
        bindir.mkdir()
        state.mkdir()
        log = home / "calls.log"
        claude = bindir / "claude"
        claude.write_text('''#!/usr/bin/env bash
set -euo pipefail
printf 'claude %s\\n' "$*" >> "$PLUGIN_LOG"
case "$*" in
  "plugin list --json") if [ -f "$PLUGIN_STATE_DIR/claude.json" ]; then cat "$PLUGIN_STATE_DIR/claude.json"; else printf '[]\\n'; fi ;;
  "plugin marketplace list --json") if [ -f "$PLUGIN_STATE_DIR/marketplaces.json" ]; then cat "$PLUGIN_STATE_DIR/marketplaces.json"; else printf '[]\\n'; fi ;;
  "plugin marketplace add DietrichGebert/ponytail --scope user") printf '[{"name":"ponytail"}]\\n' > "$PLUGIN_STATE_DIR/marketplaces.json" ;;
  "plugin install ponytail@ponytail --scope user -y") printf '[{"id":"ponytail@ponytail"}]\\n' > "$PLUGIN_STATE_DIR/claude.json" ;;
  *) exit 2 ;;
esac
''', encoding="utf-8")
        agy = bindir / "agy"
        agy.write_text('''#!/usr/bin/env bash
set -euo pipefail
printf 'agy %s\\n' "$*" >> "$PLUGIN_LOG"
case "$*" in
  "plugin list --json") if [ -f "$PLUGIN_STATE_DIR/agy.json" ]; then cat "$PLUGIN_STATE_DIR/agy.json"; else printf '[]\\n'; fi ;;
  "plugin install https://github.com/DietrichGebert/ponytail") printf '[{"name":"ponytail"}]\\n' > "$PLUGIN_STATE_DIR/agy.json" ;;
  *) exit 2 ;;
esac
''', encoding="utf-8")
        claude.chmod(0o755)
        agy.chmod(0o755)
        env = os.environ | {"HOME": str(home), "PATH": f"{bindir}:{os.environ['PATH']}",
                            "PLUGIN_LOG": str(log), "PLUGIN_STATE_DIR": str(state)}

        def run(selected):
            result = subprocess.run(["bash", str(module)], env=env | {"AGENT_SKILLS_SELECTED_HOSTS": selected},
                                    capture_output=True, text=True, check=False)
            assert result.returncode == 0, result.stdout + result.stderr
            return result

        run("claude,antigravity")
        assert log.read_text().splitlines() == [
            "claude plugin list --json", "claude plugin marketplace list --json",
            "claude plugin marketplace add DietrichGebert/ponytail --scope user",
            "claude plugin install ponytail@ponytail --scope user -y",
            "agy plugin list --json", "agy plugin install https://github.com/DietrichGebert/ponytail",
        ]
        log.unlink()
        second = run("claude,antigravity")
        assert log.read_text().splitlines() == ["claude plugin list --json", "agy plugin list --json"]
        assert "unchanged: Claude Code Ponytail" in second.stdout and "unchanged: agy Ponytail" in second.stdout

        log.unlink()
        (state / "claude.json").unlink()
        run("claude")
        assert log.read_text().splitlines() == [
            "claude plugin list --json", "claude plugin marketplace list --json",
            "claude plugin install ponytail@ponytail --scope user -y",
        ]
        log.unlink()
        run("pi,opencode,codex,dsh")
        assert not log.exists(), "未选中宿主时不得触碰 Claude Code 或 agy"
        (state / "agy.json").write_text("{bad-json")
        bad = subprocess.run(["bash", module], env=env | {"AGENT_SKILLS_SELECTED_HOSTS": "antigravity"},
                             capture_output=True, text=True, check=False)
        assert bad.returncode != 0 and log.read_text().splitlines() == ["agy plugin list --json"]
        # 缺失某个 CLI 时优雅 SKIP 而不阻断其余宿主；某个已装 CLI 报真实错误时隔离并继续其余宿主。
        (state / "agy.json").unlink()
        (state / "claude.json").write_text("{bad-json")
        log.unlink()
        isolated = subprocess.run(["bash", module], env=env | {"AGENT_SKILLS_SELECTED_HOSTS": "claude,antigravity"},
                                  capture_output=True, text=True, check=False)
        assert isolated.returncode != 0, "已装 CLI 损坏时不得报成功"
        assert "agy plugin install https://github.com/DietrichGebert/ponytail" in log.read_text().splitlines()

        no_claude_bin = home / "bin-no-claude"
        no_claude_bin.mkdir()
        shutil.copy2(agy, no_claude_bin / "agy")
        (state / "agy.json").unlink()
        log.unlink()
        # 隔离 PATH：确保不命中系统里的 claude，仅保留基础系统工具与 agy
        safe_path = path_without("claude")
        skip_claude = subprocess.run(
            ["bash", module],
            env=env | {"PATH": f"{no_claude_bin}:{safe_path}", "AGENT_SKILLS_SELECTED_HOSTS": "claude,antigravity"},
            capture_output=True, text=True, check=False,
        )
        assert skip_claude.returncode == 0, skip_claude.stdout + skip_claude.stderr
        assert "SKIP: Claude Code Ponytail" in skip_claude.stdout
        assert "agy plugin install https://github.com/DietrichGebert/ponytail" in log.read_text().splitlines()

        safe_both = path_without("claude", "agy")
        skip_both = subprocess.run(
            ["bash", module],
            env=env | {"PATH": safe_both, "AGENT_SKILLS_SELECTED_HOSTS": "claude,antigravity"},
            capture_output=True, text=True, check=False,
        )
        assert skip_both.returncode == 0, skip_both.stdout + skip_both.stderr
        assert "SKIP: Claude Code Ponytail" in skip_both.stdout and "SKIP: agy Ponytail" in skip_both.stdout
    print("Ponytail 宿主模块：Claude/agy 安装、缺 CLI 跳过、单宿主故障隔离与重复运行均通过")


def check_codex_codegraph_exact_name():
    import tomllib
    with tempfile.TemporaryDirectory(prefix="setup-codex-codegraph-") as d:
        tmp = pathlib.Path(d)
        home = tmp / "home"
        bindir = tmp / "bin"
        home.mkdir(); bindir.mkdir()
        cg = bindir / "codegraph"
        cg.write_text("#!/bin/sh\nexit 0\n", encoding="utf-8")
        cg.chmod(0o755)
        cfg = home / ".codex/config.toml"
        cfg.parent.mkdir(parents=True)
        cfg.write_text('# keep comment\n[mcp_servers.codegraph-extra]\ncommand = "other"\n', encoding="utf-8")
        safe_path = path_without("codex")
        env = agents_env(home, PATH=f"{bindir}:{safe_path}", MCPHUB_HOST="", AGENT_SKILLS_NO_CONFIG_WRITE="0")
        first = subprocess.run(
            ["bash", str(ROOT / "modules/codegraph/setup.sh"), "--host", "codex"],
            env=env, capture_output=True, text=True, check=False,
        )
        assert first.returncode == 0, first.stdout + first.stderr
        parsed = tomllib.loads(cfg.read_text(encoding="utf-8"))
        assert "codegraph-extra" in parsed["mcp_servers"] and parsed["mcp_servers"]["codegraph"]["args"] == ["serve", "--mcp"]
        assert "# keep comment" in cfg.read_text(encoding="utf-8")
        # 已有完整 codegraph 条目时原样保留、不重复写入
        cfg.write_text('[mcp_servers.codegraph]\ncommand = "custom-cg"\n', encoding="utf-8")
        before = cfg.read_bytes()
        second = subprocess.run(
            ["bash", str(ROOT / "modules/codegraph/setup.sh"), "--host", "codex"],
            env=env, capture_output=True, text=True, check=False,
        )
        assert second.returncode == 0 and cfg.read_bytes() == before
        # 系统 Python 缺 tomllib 时：有 uv 3.11+ 自动回退；否则报清晰 Python 3.11+ 错误
        py310_bin = tmp / "py310-bin"
        py310_bin.mkdir()
        (py310_bin / "python3").write_text(
            "#!/bin/sh\n"
            "if [ \"${1:-}\" = -c ] && printf '%s' \"${2:-}\" | grep -q 'import tomllib'; then exit 1; fi\n"
            f"exec {shlex.quote(sys.executable)} \"$@\"\n",
            encoding="utf-8",
        )
        (py310_bin / "python3").chmod(0o755)
        uv_bin = tmp / "uv-bin"
        uv_bin.mkdir()
        (uv_bin / "uv").write_text(
            "#!/bin/sh\n"
            f"if [ \"$1 $2\" = 'python find' ]; then printf '%s\\n' {shlex.quote(sys.executable)}; exit 0; fi\n"
            "exit 1\n",
            encoding="utf-8",
        )
        (uv_bin / "uv").chmod(0o755)
        cfg.unlink()
        uv_ok = subprocess.run(
            ["bash", str(ROOT / "modules/codegraph/setup.sh"), "--host", "codex"],
            env=agents_env(home, PATH=f"{bindir}:{py310_bin}:{uv_bin}:{safe_path}", MCPHUB_HOST="", AGENT_SKILLS_NO_CONFIG_WRITE="0"),
            capture_output=True, text=True, check=False,
        )
        assert uv_ok.returncode == 0 and "codegraph" in tomllib.loads(cfg.read_text())["mcp_servers"], uv_ok.stdout + uv_ok.stderr
        cfg.unlink()
        no_toml = subprocess.run(
            ["bash", str(ROOT / "modules/codegraph/setup.sh"), "--host", "codex"],
            env=agents_env(home, PATH=f"{bindir}:{py310_bin}:{path_without('codex', 'uv')}", MCPHUB_HOST="", AGENT_SKILLS_NO_CONFIG_WRITE="0"),
            capture_output=True, text=True, check=False,
        )
        assert no_toml.returncode != 0 and "Python 3.11+" in no_toml.stderr, no_toml.stdout + no_toml.stderr
    print("Codex CodeGraph：无 codex CLI 直接写 TOML，仅完整名称视为已登记，相似名称不误判")


def check_runtime_mcp_and_cli_skip():
    import tomllib
    script = ROOT / "scripts/migrate-agents-tail.py"
    with tempfile.TemporaryDirectory(prefix="setup-runtime-mcp-") as d:
        tmp = pathlib.Path(d)
        home = tmp / "home"
        home.mkdir()
        fake_node = tmp / "node"
        fake_node.write_text("#!/bin/sh\nexit 0\n", encoding="utf-8")
        fake_node.chmod(0o755)
        fake_stdio = tmp / "stdio.mjs"
        fake_stdio.write_text("// stub\n", encoding="utf-8")
        other_stdio = tmp / "other-stdio.mjs"
        other_stdio.write_text("// conflict\n", encoding="utf-8")
        env = agents_env(home, AGENT_RUNTIME_NODE=str(fake_node), AGENT_RUNTIME_STDIO=str(fake_stdio),
                         AGENT_SKILLS_NO_CONFIG_WRITE="0")

        def reg(host, **extra):
            return subprocess.run([sys.executable, str(script), "--runtime-mcp", host],
                                  env=env | extra, capture_output=True, text=True, check=False)

        for host in ("codex", "claude", "antigravity"):
            r = reg(host)
            assert r.returncode == 0, f"{host}: {r.stdout}{r.stderr}"
        assert tomllib.loads((home / ".codex/config.toml").read_text())["mcp_servers"]["agent_runtime"] == {
            "command": str(fake_node), "args": [str(fake_stdio), "codex"],
        }
        assert json.loads((home / ".claude.json").read_text())["mcpServers"]["agent_runtime"] == {
            "type": "stdio", "command": str(fake_node), "args": [str(fake_stdio), "claude"],
        }
        agy_entry = json.loads((home / ".gemini/config/mcp_config.json").read_text())["mcpServers"]["agent_runtime"]
        assert agy_entry["args"] == [str(fake_stdio), "antigravity"]
        assert agy_entry["tools"]["runtime_wait"] == {"background": "always", "eager": True}
        # 兼容旧 claude mcp add 留下的空 env:{}，视作 unchanged 而非冲突
        (home / ".claude.json").write_text(json.dumps({"mcpServers": {"agent_runtime": {
            "type": "stdio", "command": str(fake_node), "args": [str(fake_stdio), "claude"], "env": {},
        }}}))
        legacy_ok = reg("claude")
        assert legacy_ok.returncode == 0 and "unchanged: claude agent_runtime" in legacy_ok.stdout
        # args[0] 经符号链接指向同一 stdio.mjs 时视作 unchanged 而非冲突
        link_stdio = tmp / "stdio-link.mjs"
        try:
            link_stdio.symlink_to(fake_stdio)
            same_link = reg("claude", AGENT_RUNTIME_STDIO=str(link_stdio))
            assert same_link.returncode == 0 and "unchanged: claude agent_runtime" in same_link.stdout, same_link.stdout + same_link.stderr
        except OSError:
            pass
        # T3 非链接拷贝路径（Windows 等）：已有 agent_runtime 时二次同步基础 MCP 不得误判为独立配置
        t3_copy = home / ".t3/userdata/providers/antigravity/prof-copy/config/mcp_config.json"
        t3_copy.parent.mkdir(parents=True)
        t3_copy.write_text(json.dumps({"mcpServers": {
            "web": {"url": "https://old.example.test/mcp/web"},
            "agent_runtime": agy_entry,
        }}), encoding="utf-8")
        agy_file = home / ".gemini/config/mcp_config.json"
        agy_data = json.loads(agy_file.read_text(encoding="utf-8"))
        agy_data["mcpServers"]["web"] = {"url": "https://new.example.test/mcp/web"}
        agy_file.write_text(json.dumps(agy_data, indent=2) + "\n", encoding="utf-8")
        resync_t3 = reg("antigravity")
        assert resync_t3.returncode == 0 and "保留 T3 独立 MCP 配置" not in resync_t3.stderr, resync_t3.stdout + resync_t3.stderr
        assert json.loads(t3_copy.read_text(encoding="utf-8"))["mcpServers"]["web"]["url"] == "https://new.example.test/mcp/web"
        # 同名异源冲突必须拒写且保留原配置
        saved_claude = (home / ".claude.json").read_bytes()
        conflict = reg("claude", AGENT_RUNTIME_STDIO=str(other_stdio))
        assert conflict.returncode != 0 and (home / ".claude.json").read_bytes() == saved_claude

        # 端到端隔离：agent-runtime/setup.sh 在无 codex/claude/agy 的环境下完成三端配置写入；
        # claude 冲突时不阻断 codex 与 antigravity。
        safe_path = path_without("codex", "claude", "agy", "opencode")
        py310_bin = tmp / "py310-bin"
        py310_bin.mkdir()
        py310_stub = py310_bin / "python3"
        py310_stub.write_text(
            "#!/bin/sh\n"
            "if [ \"${1:-}\" = -c ] && printf '%s' \"${2:-}\" | grep -q 'import tomllib'; then exit 1; fi\n"
            f"exec {shlex.quote(sys.executable)} \"$@\"\n",
            encoding="utf-8",
        )
        py310_stub.chmod(0o755)
        rt_node = shutil.which("node")
        rt_deps = ROOT / "agent-runtime/node_modules"
        if rt_node and rt_deps.is_dir():
            rt_home = tmp / "rt-home"
            rt_data = rt_home / ".local/share"
            rt_dest = rt_data / "agent-skills/agent-runtime"
            (rt_dest / "lib").mkdir(parents=True)
            (rt_dest / "gpu-watch").mkdir()
            (rt_dest / "image-gen").mkdir()
            for f in (ROOT / "agent-runtime").glob("*.mjs"):
                shutil.copy2(f, rt_dest / "lib" / f.name)
            for f in ("package.json", "package-lock.json"):
                shutil.copy2(ROOT / "agent-runtime" / f, rt_dest / "lib" / f)
            shutil.copy2(ROOT / "gpu-watch/core.mjs", rt_dest / "gpu-watch/core.mjs")
            shutil.copy2(ROOT / "image-gen/core.mjs", rt_dest / "image-gen/core.mjs")
            (rt_dest / "lib/node_modules").symlink_to(rt_deps)
            rt_bin = tmp / "rt-bin"
            rt_bin.mkdir()
            (rt_bin / "node").symlink_to(rt_node)
            rt_env = agents_env(
                rt_home, PATH=f"{rt_bin}:{safe_path}", XDG_DATA_HOME=str(rt_data),
                AGENT_SKILLS_SELECTED_HOSTS="codex,claude,antigravity",
                AGENT_SKILLS_NO_CONFIG_WRITE="0",
            )
            e2e = subprocess.run(
                ["bash", str(ROOT / "modules/agent-runtime/setup.sh"), "--host", "common"],
                env=rt_env, stdin=subprocess.DEVNULL, capture_output=True, text=True, check=False,
            )
            assert e2e.returncode == 0, e2e.stdout + e2e.stderr
            assert "agent_runtime" in tomllib.loads((rt_home / ".codex/config.toml").read_text())["mcp_servers"]
            assert "agent_runtime" in json.loads((rt_home / ".claude.json").read_text())["mcpServers"]
            assert "agent_runtime" in json.loads((rt_home / ".gemini/config/mcp_config.json").read_text())["mcpServers"]
            # claude 存在同名异源冲突时：保留 claude 原配置并报错，但 codex 与 antigravity 照常完成写入
            (rt_home / ".codex/config.toml").unlink()
            (rt_home / ".gemini/config/mcp_config.json").unlink()
            conflict_cfg = json.dumps({"mcpServers": {"agent_runtime": {"command": "/foreign/node", "args": ["other"]}}})
            (rt_home / ".claude.json").write_text(conflict_cfg, encoding="utf-8")
            e2e_iso = subprocess.run(
                ["bash", str(ROOT / "modules/agent-runtime/setup.sh"), "--host", "common"],
                env=rt_env, stdin=subprocess.DEVNULL, capture_output=True, text=True, check=False,
            )
            assert e2e_iso.returncode != 0, "claude 冲突时不得报成功"
            assert (rt_home / ".claude.json").read_text(encoding="utf-8") == conflict_cfg
            assert "agent_runtime" in tomllib.loads((rt_home / ".codex/config.toml").read_text())["mcp_servers"]
            assert "agent_runtime" in json.loads((rt_home / ".gemini/config/mcp_config.json").read_text())["mcpServers"]
            # 仅选无需写 MCP 的宿主（如 opencode,pi）时，不依赖 Python 3 也能直接成功退出
            no_py_bin = tmp / "no-py-bin"
            no_py_bin.mkdir()
            for py_name in ("python3", "python", "py"):
                stub = no_py_bin / py_name
                stub.write_text("#!/bin/sh\nexit 127\n", encoding="utf-8")
                stub.chmod(0o755)
            e2e_no_mcp = subprocess.run(
                ["bash", str(ROOT / "modules/agent-runtime/setup.sh"), "--host", "common"],
                env=rt_env | {"PATH": f"{no_py_bin}:{rt_bin}:{safe_path}", "AGENT_SKILLS_SELECTED_HOSTS": "opencode,pi"},
                stdin=subprocess.DEVNULL, capture_output=True, text=True, check=False,
            )
            assert e2e_no_mcp.returncode == 0, e2e_no_mcp.stdout + e2e_no_mcp.stderr
            # 系统 Python 低于 3.11（缺 tomllib）时：agent-runtime 若有 uv 3.11+ 自动回退；否则仅 codex 报清晰错误且不阻断 claude/antigravity
            uv_bin = tmp / "uv-bin"
            uv_bin.mkdir()
            uv_stub = uv_bin / "uv"
            uv_stub.write_text(
                "#!/bin/sh\n"
                f"if [ \"$1 $2\" = 'python find' ]; then printf '%s\\n' {shlex.quote(sys.executable)}; exit 0; fi\n"
                "exit 1\n",
                encoding="utf-8",
            )
            uv_stub.chmod(0o755)
            (rt_home / ".codex/config.toml").unlink()
            (rt_home / ".claude.json").unlink()
            (rt_home / ".gemini/config/mcp_config.json").unlink()
            e2e_uv_fallback = subprocess.run(
                ["bash", str(ROOT / "modules/agent-runtime/setup.sh"), "--host", "common"],
                env=rt_env | {"PATH": f"{py310_bin}:{uv_bin}:{rt_bin}:{safe_path}"},
                stdin=subprocess.DEVNULL, capture_output=True, text=True, check=False,
            )
            assert e2e_uv_fallback.returncode == 0, e2e_uv_fallback.stdout + e2e_uv_fallback.stderr
            assert "agent_runtime" in tomllib.loads((rt_home / ".codex/config.toml").read_text())["mcp_servers"]
            (rt_home / ".codex/config.toml").unlink()
            (rt_home / ".claude.json").unlink()
            (rt_home / ".gemini/config/mcp_config.json").unlink()
            safe_no_uv = path_without("codex", "claude", "agy", "opencode", "uv")
            e2e_no_toml = subprocess.run(
                ["bash", str(ROOT / "modules/agent-runtime/setup.sh"), "--host", "common"],
                env=rt_env | {"PATH": f"{py310_bin}:{rt_bin}:{safe_no_uv}"},
                stdin=subprocess.DEVNULL, capture_output=True, text=True, check=False,
            )
            assert e2e_no_toml.returncode != 0 and "Python 3.11+" in e2e_no_toml.stderr, e2e_no_toml.stdout + e2e_no_toml.stderr
            assert "agent_runtime" in json.loads((rt_home / ".claude.json").read_text())["mcpServers"]
            assert "agent_runtime" in json.loads((rt_home / ".gemini/config/mcp_config.json").read_text())["mcpServers"]
        # host-only 模式下缺失 codex CLI：同步规则块、审查代理 TOML 与已装 codegraph MCP，重跑幂等并尊重本机偏好
        cg_bin = tmp / "cg-bin"
        cg_bin.mkdir()
        (cg_bin / "codegraph").write_text("#!/bin/sh\nexit 0\n", encoding="utf-8")
        (cg_bin / "codegraph").chmod(0o755)
        codex_home = tmp / "codex-home"
        codex_home.mkdir()
        codex_env = agents_env(codex_home, PATH=f"{cg_bin}:{safe_path}", SOURCE_ROOT=str(ROOT),
                               AGENT_SKILLS_HOST_ONLY="1", MCPHUB_HOST="")
        codex_skip = subprocess.run(
            ["bash", str(ROOT / "codex-setup.sh"), "-y"],
            env=codex_env, stdin=subprocess.DEVNULL, capture_output=True, text=True, check=False,
        )
        assert codex_skip.returncode == 0, codex_skip.stdout + codex_skip.stderr
        assert "SKIP: Codex" in codex_skip.stdout and (codex_home / ".codex/AGENTS.md").is_file()
        assert "codegraph" in tomllib.loads((codex_home / ".codex/config.toml").read_text())["mcp_servers"]
        for role in ("consolidation-reviewer", "verification-reviewer", "unslop-reviewer"):
            assert (codex_home / f".codex/agents/{role}.toml").is_file(), f"缺 {role}.toml"
        # 尊重本机偏好：CODEX_WRITE_CFG=0 时不得写入任何 Codex 配置；CODEX_AGENTS_TAIL=0 / CODEX_REVIEWER=0 精准跳过对应项
        pref_home = tmp / "codex-pref-home"
        pref_home.mkdir()
        pref_file = pref_home / "prefs.conf"
        pref_file.write_text("CODEX_WRITE_CFG=0\n", encoding="utf-8")
        codex_no_write = subprocess.run(
            ["bash", str(ROOT / "codex-setup.sh"), "-y"],
            env=agents_env(pref_home, PATH=f"{cg_bin}:{safe_path}", SOURCE_ROOT=str(ROOT),
                           AGENT_SKILLS_HOST_ONLY="1", AGENT_SKILLS_PREFERENCES=str(pref_file), MCPHUB_HOST=""),
            stdin=subprocess.DEVNULL, capture_output=True, text=True, check=False,
        )
        assert codex_no_write.returncode == 0 and not (pref_home / ".codex").exists(), codex_no_write.stdout + codex_no_write.stderr
        pref_file.write_text("CODEX_AGENTS_TAIL=0\nCODEX_REVIEWER=0\nCODEX_MODULES_KNOWN=codegraph\nCODEX_MODULES=\n", encoding="utf-8")
        codex_partial = subprocess.run(
            ["bash", str(ROOT / "codex-setup.sh"), "-y"],
            env=agents_env(pref_home, PATH=f"{cg_bin}:{safe_path}", SOURCE_ROOT=str(ROOT),
                           AGENT_SKILLS_HOST_ONLY="1", AGENT_SKILLS_PREFERENCES=str(pref_file), MCPHUB_HOST=""),
            stdin=subprocess.DEVNULL, capture_output=True, text=True, check=False,
        )
        assert codex_partial.returncode == 0, codex_partial.stdout + codex_partial.stderr
        assert not (pref_home / ".codex/AGENTS.md").exists() and not (pref_home / ".codex/agents").exists()
        assert not (pref_home / ".codex/config.toml").exists()
        # 缺 tomllib（Python < 3.11）且无 uv 时：降级仅同步 AGENTS.md，给出清晰提示且不虚报完成 TOML 同步
        no_toml_home = tmp / "codex-notoml-home"
        no_toml_home.mkdir()
        codex_notoml = subprocess.run(
            ["bash", str(ROOT / "codex-setup.sh"), "-y"],
            env=agents_env(no_toml_home, PATH=f"{py310_bin}:{path_without('codex', 'uv')}",
                           SOURCE_ROOT=str(ROOT), AGENT_SKILLS_HOST_ONLY="1", MCPHUB_HOST=""),
            stdin=subprocess.DEVNULL, capture_output=True, text=True, check=False,
        )
        assert codex_notoml.returncode == 0 and (no_toml_home / ".codex/AGENTS.md").is_file(), codex_notoml.stdout + codex_notoml.stderr
        assert "缺少 tomllib" in codex_notoml.stdout and not (no_toml_home / ".codex/agents").exists()
        # Windows Git Bash 缺 codex CLI 时，CODEX_HOME 与脚本路径必须经 npath 转为宿主路径再传给原生 Python
        win_bin = tmp / "win-bin"
        win_bin.mkdir()
        win_log = tmp / "win-py.log"
        (win_bin / "uname").write_text("#!/bin/sh\necho MINGW64_NT-10.0\n", encoding="utf-8")
        (win_bin / "cygpath").write_text(
            "#!/bin/sh\n"
            "if [ \"$1\" = -u ]; then printf '%s\\n' \"${2#C:}\"; else printf 'C:%s\\n' \"$2\"; fi\n",
            encoding="utf-8",
        )
        (win_bin / "python3").write_text(
            "#!/bin/sh\n"
            "if [ \"${1:-}\" = -c ]; then\n"
            "  case \"${2:-}\" in *resolve*) printf '%s\\n' \"$3\" ;; esac\n"
            "  exit 0\n"
            "fi\n"
            "printf '%s|%s\\n' \"$CODEX_HOME\" \"$1\" >> \"$WIN_PY_LOG\"\n",
            encoding="utf-8",
        )
        for item in win_bin.iterdir():
            item.chmod(0o755)
        win_skip = subprocess.run(
            ["bash", str(ROOT / "codex-setup.sh"), "-y"],
            env=agents_env(home, PATH=f"{win_bin}:{safe_path}", SOURCE_ROOT=str(ROOT),
                           AGENT_SKILLS_HOST_ONLY="1", WIN_PY_LOG=str(win_log)),
            stdin=subprocess.DEVNULL, capture_output=True, text=True, check=False,
        )
        assert win_skip.returncode == 0, win_skip.stdout + win_skip.stderr
        win_lines = win_log.read_text(encoding="utf-8").splitlines()
        assert len(win_lines) == 3 and all(line.startswith("C:") and "|C:" in line for line in win_lines), win_lines
        oc_skip = subprocess.run(
            ["bash", str(ROOT / "opencode-setup.sh"), "-y"],
            env=agents_env(home, PATH=safe_path, SOURCE_ROOT=str(ROOT), AGENT_SKILLS_HOST_ONLY="1"),
            stdin=subprocess.DEVNULL, capture_output=True, text=True, check=False,
        )
        assert oc_skip.returncode == 0 and "SKIP: OpenCode" in oc_skip.stdout, oc_skip.stdout + oc_skip.stderr
        oc_solo = subprocess.run(
            ["bash", str(ROOT / "opencode-setup.sh"), "-y"],
            env=agents_env(home, PATH=safe_path, SOURCE_ROOT=str(ROOT)),
            stdin=subprocess.DEVNULL, capture_output=True, text=True, check=False,
        )
        assert oc_solo.returncode != 0
    print("共享调度 MCP 与缺 CLI 跳过：三端直写配置、旧 Claude env 兼容、冲突保护及 host-only 跳过均通过")


def check_opencode_compaction_plan():
    text = (ROOT / "opencode-setup.sh").read_text(encoding="utf-8")
    merge = re.search(r'oc_out=.*?<<\'PYEOF\'\n(.*?)\nPYEOF', text, re.S)
    assert merge is not None, "找不到 OpenCode 实际配置合并"
    with tempfile.TemporaryDirectory(prefix="setup-oc-compaction-") as d:
        tmp = pathlib.Path(d)
        target, jsonc, tpl, cand = (tmp / name for name in ("opencode.json", "opencode.jsonc", "template.json", "candidate.json"))
        cases = [
            ({}, False, "0", None),
            ({}, False, "1", {"auto": False}),
            ({"compaction": {"prune": False}}, False, "1", {"prune": False}),
            ({"compaction": {"auto": True}}, False, "1", {"auto": True}),
            ({"compaction": {"prune": False}}, True, "1", {"prune": False}),
        ]
        for existing, use_jsonc, plan, expected in cases:
            target.write_text("{}" if use_jsonc else json.dumps(existing), encoding="utf-8")
            if use_jsonc: jsonc.write_text(json.dumps(existing), encoding="utf-8")
            elif jsonc.exists(): jsonc.unlink()
            tpl.write_text('{"compaction":{"auto":false},"other":1}', encoding="utf-8")
            cand.unlink(missing_ok=True)
            subprocess.run([sys.executable, "-c", merge.group(1), str(target), str(jsonc), str(tpl), str(cand), "2", "0", plan],
                           capture_output=True, text=True, check=True)
            data = json.loads(cand.read_text())
            assert data["other"] == 1
            if expected is None: assert "compaction" not in data, data
            else: assert data["compaction"] == expected, data
        fallback = re.search(r'# ---- 5\.1 compaction.*?<<\'PYEOF\'\n(.*?)\nPYEOF', text, re.S)
        assert fallback is not None and 'grep -qs' not in fallback.group(0)
        cfg = pathlib.Path(d) / "opencode.json"
        jsonc.unlink(missing_ok=True)
        cfg.write_text('{"nested":{"compaction":{"auto":true}}}', encoding="utf-8")
        subprocess.run([sys.executable, "-c", fallback.group(1), str(cfg), str(jsonc)], check=True)
        data = json.loads(cfg.read_text())
        assert data["compaction"] == {"auto": False} and data["nested"]["compaction"]["auto"] is True
        data["compaction"] = {"auto": True}
        cfg.write_text(json.dumps(data), encoding="utf-8")
        subprocess.run([sys.executable, "-c", fallback.group(1), str(cfg), str(jsonc)], check=True)
        assert json.loads(cfg.read_text())["compaction"] == {"auto": True}
        cfg.unlink()
        jsonc.write_text('{"text":"sentinel,]suffix", // comment\n "compaction":{"prune":false},}', encoding="utf-8")
        subprocess.run([sys.executable, "-c", fallback.group(1), str(cfg), str(jsonc)], check=True)
        assert not cfg.exists(), "JSONC 已有 compaction，兜底仍新建 auto:false"
    print("OpenCode compaction：计划变量一致；模板过滤与顶层／嵌套键判断通过")


def check_opencode_readonly_plans():
    pony = function(ROOT / "opencode-setup.sh", "plan_pony_default")[0]
    collect = function(ROOT / "opencode-setup.sh", "collect_setup_plan")[0]
    with tempfile.TemporaryDirectory(prefix="setup-oc-readonly-") as d:
        tmp = pathlib.Path(d)
        cfg = tmp / "oc"
        cfg.mkdir()
        config = cfg / "opencode.json"
        runner = tmp / "pony.sh"
        runner.write_text(f'''
{pony}
curl() {{ [ -n "$LATEST" ] || return 1; printf '{{"version":"%s"}}\n' "$LATEST"; }}
plan_pony_default
''')
        env = os.environ.copy() | {"CFG": str(cfg), "HOME": str(tmp), "XDG_CACHE_HOME": str(tmp / "cache"), "LATEST": "9.9.9"}
        config.write_text("{}")
        result = subprocess.run(["bash", str(runner)], env=env, capture_output=True, text=True, check=True)
        assert result.stdout.strip() == "N", "无缓存不应要求刷新"
        package = tmp / "cache/opencode/npm/@dietrichgebert/ponytail@latest/0/node_modules/@dietrichgebert/ponytail/package.json"
        package.parent.mkdir(parents=True)
        package.write_text('{"version":"1.0.0"}')
        legacy_package = tmp / "cache/opencode/packages/@dietrichgebert/ponytail@latest/0/node_modules/@dietrichgebert/ponytail/package.json"
        legacy_package.parent.mkdir(parents=True)
        legacy_package.write_text('{"version":"0.0.1"}')
        for entry in ('@dietrichgebert/ponytail@1.2.3', 'file:///tmp/ponytail-custom'):
            config.write_text(json.dumps({"plugins": [entry]}))
            result = subprocess.run(["bash", str(runner)], env=env, capture_output=True, text=True, check=True)
            assert result.stdout.strip() == "N", f"钉版／本地路径被误判：{entry}"
        config.write_text('{"plugins":["@dietrichgebert/ponytail@latest"]}')
        for local, latest, expected in (("1.2.3", "1.2.3", "N"), ("2.0.0", "1.2.3", "N"),
                                        ("1.0.0", "2.0.0", "Y"), ("1.0.0", "", "N")):
            package.write_text(json.dumps({"version": local}))
            env["LATEST"] = latest
            result = subprocess.run(["bash", str(runner)], env=env, capture_output=True, text=True, check=True)
            assert result.stdout.strip() == expected, (local, latest, result.stdout, result.stderr)

        check_runner = tmp / "check.sh"
        check_runner.write_text(f'''
CHECK_ONLY=1
ask() {{ exit 9; }}
net_ok() {{ exit 9; }}
plan_pony_default() {{ exit 9; }}
acquire_source() {{ SOURCE_ROOT={tmp}; return 0; }}
{collect}
collect_setup_plan
printf 'WRITE=%s|EXTERNAL=%s|PONY=%s\n' "$PLAN_WRITE_CFG" "$PLAN_SKILLS_EXTERNAL" "$PLAN_PONYTAIL"
''')
        result = subprocess.run(["bash", str(check_runner)], capture_output=True, text=True)
        assert result.returncode == 0 and result.stdout.strip() == "WRITE=0|EXTERNAL=skip|PONY=0", result.stderr + result.stdout
        dsh_plan = function(ROOT / "dsh-setup.sh", "collect_setup_plan")[0]
        assert "cordis.patch.yml" not in dsh_plan, "已有 DSH patch 仍包住安装选择"
    print("OpenCode 只读计划：Ponytail 各档位与 --check 零询问；DSH 重跑选择不被 patch 包裹")


def check_mem_search_setup():
    """Run each setup's actual discovery step without invoking a shared worker installer."""
    for host, choice in [('pi', 'PLAN_MEM_RUNTIME'), ('opencode', 'PLAN_CLAUDE_MEM')]:
        source = (ROOT / f'{host}-setup.sh').read_text()
        call = source.index('"$(npath "$SOURCE_ROOT/scripts/link-mem-search.mjs')
        begin = source.rindex('\nif ', 0, call)
        assert source.index(f'install --ide {host}') < begin < source.index('_ss="$SOURCE_ROOT/skills-sync.sh"')
        if host == 'opencode':
            assert call < source.index('if [ "$PLUGINS_ONLY" = 1 ]; then', call)
        body = 'set -eu\nnpath() { printf %s "$1"; }\n'
        if host == 'opencode':
            body += 'unset SOURCE_ROOT\nfile_url() { printf "file://%s" "$1"; }\n' + function(ROOT / 'opencode-setup.sh', 'acquire_source')[0] + '\n'
        body += source[begin:source.index('\nfi\n', call)+4]
        with tempfile.TemporaryDirectory() as tmp:
            home = pathlib.Path(tmp)
            skill = home / 'custom config/plugins/marketplaces/thedotmack/plugin/skills/mem-search'
            dest = home / '.agents/skills/mem-search'
            plugin = home / ('pi/extensions/claude-mem/index.js' if host == 'pi' else 'plugins/claude-mem.js')
            env = dict(os.environ, HOME=tmp, SOURCE_ROOT=str(ROOT), AGENT_SKILLS_SOURCE=str(ROOT), CLAUDE_CONFIG_DIR=str(home/'custom config'),
                       AGENT_DIR=str(home/'pi'), CLAUDE_PLUGIN=str(plugin), PLAN_WRITE_CFG='1')
            def run(selected='0', write='1'):
                return subprocess.run(['bash', '-c', body], env=dict(env, **{choice:selected, 'PLAN_WRITE_CFG':write}), capture_output=True)
            assert run().returncode == 0 and not dest.exists()
            assert run('1').returncode != 0 and not dest.exists()
            plugin.parent.mkdir(parents=True); plugin.touch()
            assert run('1').returncode != 0 and not dest.exists()
            skill.mkdir(parents=True); (skill/'SKILL.md').write_text('official')
            assert run('1','0').returncode == 0 and not dest.exists()
            assert run('1').returncode == 0 and (dest/'SKILL.md').samefile(skill/'SKILL.md')
            assert b'unchanged:' in run().stdout
            (skill/'SKILL.md').write_text('updated'); assert (dest/'SKILL.md').read_text() == 'updated'
            if os.name == 'nt': dest.rmdir()  # junction, not its target
            else: dest.unlink()
            dest.mkdir(); (dest/'SKILL.md').write_text('mine')
            assert run().returncode != 0 and (dest/'SKILL.md').read_text() == 'mine'
    print('mem-search：Pi/OpenCode setup 正式接线、冷机、重跑、冲突与只读模式通过')


# 公共块写入宿主用户级文件:被测函数按 HOME 和宿主目录变量定位目标,
# 回归必须把这些全部收进临时目录,否则会改写本机 live 指令文件。
AGENT_ENV_KEYS = ("PI_CODING_AGENT_DIR", "OPENCODE_CONFIG_DIR", "CLAUDE_CONFIG_DIR", "CODEX_HOME",
                  "DSH_HOME", "DSH_AGENTS_HOME", "XDG_CONFIG_HOME", "XDG_DATA_HOME",
                  "AGENTS_TAIL", "AGENTS_TAIL_HOST")


def agents_env(home, **extra):
    env = os.environ.copy()
    for key in AGENT_ENV_KEYS:
        env.pop(key, None)
    env.update({"HOME": str(home), "XDG_DATA_HOME": str(home / ".local/share")})
    env.update(extra)
    return env


def agents_runner(tmp, project):
    body, _, _ = function(ROOT / "skills-sync.sh", "inject_agents_md")
    runner = tmp / "run.sh"
    runner.write_text(f"set -eu\nsource_root={ROOT}\nAGENTS_TAIL=${{AGENTS_TAIL:-1}}\n{body}\ninject_agents_md\n")
    return lambda env: subprocess.run(["bash", str(runner)], env=env, cwd=project,
                                      capture_output=True, text=True, stdin=subprocess.DEVNULL)


def check_agents_tail():
    with tempfile.TemporaryDirectory(prefix="setup-agents-") as d:
        tmp = pathlib.Path(d)
        home = tmp / "home"
        hosts = {"pi": home / ".pi/agent", "opencode": home / ".config/opencode",
                 "codex": home / ".codex", "claude": home / ".claude",
                 "dsh": home / ".local/share/agent-skills/dsh/home"}
        for root in hosts.values():
            root.mkdir(parents=True)
        project = tmp / "project"
        project.mkdir()
        (project / "AGENTS.md").write_text("PROJECT-OWN-TEXT\n")
        run = agents_runner(tmp, project)
        files = {host: root / ("CLAUDE.md" if host == "claude" else "AGENTS.md")
                 for host, root in hosts.items()}

        assert run(agents_env(home)).returncode == 0
        first = {host: path.read_bytes() for host, path in files.items()}
        for host, data in first.items():
            assert data.count(b"<!-- memory-system:start -->") == 1, host
        assert run(agents_env(home)).returncode == 0
        assert {host: path.read_bytes() for host, path in files.items()} == first, "重跑改动了用户级文件"
        assert (project / "AGENTS.md").read_text() == "PROJECT-OWN-TEXT\n", "项目 AGENTS.md 被改动"

        # AGENTS_TAIL=0 不写任何用户级文件
        off = agents_env(tmp / "off", AGENTS_TAIL="0")
        assert run(off).returncode == 0
        assert not any((tmp / "off").rglob("AGENTS.md")) and not (tmp / "off/.claude/CLAUDE.md").exists()

        # 显式宿主:目录不存在也按安装目标创建,其他宿主不碰
        explicit = agents_env(tmp / "explicit", AGENTS_TAIL_HOST="pi")
        assert run(explicit).returncode == 0
        assert (tmp / "explicit/.pi/agent/AGENTS.md").is_file()
        assert not (tmp / "explicit/.codex").exists()

        # Codex 非空 override 优先:告警失败,改写与新建都不得发生
        override_home = tmp / "override"
        (override_home / ".codex").mkdir(parents=True)
        (override_home / ".codex/AGENTS.override.md").write_text("KEEP-OVERRIDE\n")
        override = agents_env(override_home)
        assert run(override).returncode != 0
        assert (override_home / ".codex/AGENTS.override.md").read_text() == "KEEP-OVERRIDE\n"
        assert not (override_home / ".codex/AGENTS.md").exists()

        # Pi 已有全局规则文件时复用它,不另建 AGENTS.md
        pi_home = tmp / "pi-override"
        (pi_home / ".pi/agent").mkdir(parents=True)
        (pi_home / ".pi/agent/AGENTS.override.md").write_text("PI-KEEP\n")
        assert run(agents_env(pi_home)).returncode == 0
        assert "PI-KEEP" in (pi_home / ".pi/agent/AGENTS.override.md").read_text()
        assert not (pi_home / ".pi/agent/AGENTS.md").exists()

        # 残缺标记:原样保留并失败
        broken_home = tmp / "broken"
        broken = broken_home / ".pi/agent/AGENTS.md"
        broken.parent.mkdir(parents=True)
        malformed = "before\n<!-- memory-system:start -->\nPROJECT-MUST-SURVIVE\n"
        broken.write_text(malformed)
        assert run(agents_env(broken_home, AGENTS_TAIL_HOST="pi")).returncode != 0
        assert broken.read_text() == malformed
    print("AGENTS.tail：写入已安装宿主用户级文件并幂等，项目与覆盖文件不被改写")


def check_autonomous_workflow_contracts():
    """自治执行路径要保持禁令停机与预定验收阈值。"""
    goal_run = (ROOT / "skills/base/goal-run/SKILL.md").read_text(encoding="utf-8")
    stage = goal_run.partition("## 阶段 3：全速无人值守执行与收口门禁")[2]
    run_policy = next(line for line in stage.splitlines() if "已授权且就绪的工作禁止中途停下请示" in line)
    assert all(term in run_policy for term in ("局部方法失败就换获准的方法", "禁止的动作立即停", "不换入口绕行"))
    goal_explore = (ROOT / "skills/base/goal-explore/SKILL.md").read_text(encoding="utf-8")
    loop = goal_explore.partition("### 核心迭代环")[2].partition("### 四类收口出口与交付标准")[0]
    keep_policy = next(line for line in loop.splitlines() if "标记 **Keep**" in line)
    assert all(term in keep_policy for term in ("正确性全过", "达到蓝图的保留条件", "净改善超过误差带或达到 MDE"))


def check_multi_agent_auto_trigger():
    """用户未点名时也有主动发现入口，但无合格分支或缺 skill 时不委派。"""
    def managed_block(text):
        start = text.index("<!-- memory-system:start -->")
        end = text.index("<!-- memory-system:end -->", start) + len("<!-- memory-system:end -->")
        return text[start:end]

    tail = managed_block((ROOT / "AGENTS.tail.md").read_text(encoding="utf-8"))
    assert all(term in tail for term in (
        "Keep Magic Context on Pi/OpenCode",
        "existing DSH adapter",
        "Billion Context is an optional session-compression/search tool",
        "other supported agents",
        "host-specific launcher/plugin path",
        "one session compressor per host/session",
    ))
    steady = (ROOT / "skills/base/steady-do/SKILL.md").read_text(encoding="utf-8")
    skill = (ROOT / "skills/base/multi-agent/SKILL.md").read_text(encoding="utf-8")
    frontmatter = skill.split("---", 2)[1]
    description = next(line for line in frontmatter.splitlines() if line.startswith("description:"))
    trigger = ("When substantial lines of inquiry can start independently, draw on distinct evidence, "
               "and each inform a decision, load `multi-agent` before dispatching and follow its guide")
    assert trigger in tail
    assert "if it is unavailable, keep implementation single-agent" in tail
    assert ("3-5 read-only branches for divergent exploration" in tail
            and "at most two writable branches" in tail and "goal-run" in tail)
    assert "`goal-explore` adds methodology-driven decision trees" in tail
    assert "For two or more substantial independent branches or an explicit multi-agent request, use [multi-agent](../multi-agent/SKILL.md)" in steady
    assert "../goal-run/SKILL.md" in steady and "../goal-explore/SKILL.md" in steady
    assert "or when branches each change the deliverable" in description and "team mode" in description
    # 互赖判定与小队模式：写集可分的互惠耦合主动配 2 人直连小队、例外上报
    assert "actively pair 2 background peers in team mode" in skill and "(references/team-brief.md)" in skill
    brief = (ROOT / "skills/base/multi-agent/references/team-brief.md").read_text(encoding="utf-8")
    for bus_name in ("agent_list", "agent_send", "agent_wait", "reply_to", "Message-Id"):
        assert bus_name not in brief, f"Host-specific {bus_name} belongs in the host mapping, not the portable brief"
    assert "Two substantial independent branches are a reason to use this skill" in skill
    assert "Default to one Agent when no branch qualifies" in skill
    assert "fast-path edits keep implementation in one session" in skill
    assert "`steady-do` fast-path) keep implementation in one session" in tail
    assert not (ROOT / "skills/base/quick-do").exists() and not (ROOT / "skills/base/deepseek-efficiency").exists()
    assert not (ROOT / "skills/base/orca-plan-execute").exists() and not (ROOT / "skills/base/t3-plan-execute").exists()
    assert "standard-quality `verification-reviewer` is independent review" in skill
    assert "Read the complete [task decomposition and optional worktree guide](references/guide.md) before launching workers" in skill
    assert "Development changes default to standard quality" in tail
    assert "load `unslop-changes`" in tail and "load the `verification` skill" in tail
    assert "session-persistent read-only `unslop-reviewer`" in tail and "run a separate diff cleanup pass" in tail
    assert "native `verification-reviewer`" in tail
    assert "Tests run before Unslop do not replace the post-Unslop real behavior check" in tail
    assert "Users may explicitly select light quality for a low-risk task" in tail
    assert "Light is not a risk waiver" in tail and "symlink-escape fix is a security boundary" in tail
    assert "Never modify files the user explicitly excluded" in tail
    # 换实现与绕过禁令必须同时有明确指引；部署到两端的完整正文在下方核对。
    assert "try a permitted alternative" in tail and "never retry it through another route" in tail
    assert "In the final answer, disclose" in tail and "even if reported earlier" in tail
    assert "New features in either tier need a minimal executable regression" in steady and "Fast-Path (bounded single-session change)" in steady

    # 用户在原会话点名执行时，从可发现的 skill 进入执行段，而不是被送去新会话。
    plan = (ROOT / "skills/base/plan-brief/SKILL.md").read_text(encoding="utf-8")
    assert "按计划执行" in plan.split("---", 2)[1] and "Swarm" in description
    assert ("../goal-run/SKILL.md" in plan and "../goal-explore/SKILL.md" in plan
            and "Preserve the goal, metric, acceptance criteria, contract and authorization. If implementation requires changing any of them, pause affected work and return the decision to the user" in plan)
    goal_run = (ROOT / "skills/base/goal-run/SKILL.md").read_text(encoding="utf-8")
    check_autonomous_workflow_contracts()
    assert "../goal-explore/SKILL.md" in goal_run
    for retired_exp in ("exp-discuss", "exp-probe", "exp-batch", "exp-campaign"):
        assert not (ROOT / f"skills/research/{retired_exp}").exists(), retired_exp
    for research_skill in ("exp-workflow", "pytorch-perf-tuning"):
        text = (ROOT / f"skills/research/{research_skill}/SKILL.md").read_text(encoding="utf-8")
        assert "`goal-explore`" in text, research_skill
    assert "delete-by-default" in tail and "diagnostic guards" in tail
    assert "GradScaler" in tail and "guard-change & risk list" in tail
    goal_first = (ROOT / "skills/base/goal-first/SKILL.md").read_text(encoding="utf-8")
    assert "守卫锚定" in goal_first
    recipes = (ROOT / "skills/base/trust-pyramid/references/quality-recipes.md").read_text(encoding="utf-8")
    assert "## 1. 注释与临时补丁" in recipes and "### 毒害性诊断守卫" in recipes and "（A 类）" not in recipes
    consolidator = (ROOT / "skills/base/consolidator/SKILL.md").read_text(encoding="utf-8")
    consolidator_rev = (ROOT / "skills/base/consolidator/references/reviewer.md").read_text(encoding="utf-8")
    assert "热路径非语义诊断守卫" in consolidator and "热路径非语义诊断守卫" in consolidator_rev
    unslop_skill = (ROOT / "skills/base/unslop-changes/SKILL.md").read_text(encoding="utf-8")
    unslop_rev = (ROOT / "skills/base/unslop-changes/references/reviewer.md").read_text(encoding="utf-8")
    for text in (consolidator, consolidator_rev, unslop_skill, unslop_rev):
        assert "trust-pyramid/references/quality-recipes.md#1-注释与临时补丁" in text
    perf_skill = (ROOT / "skills/research/pytorch-perf-tuning/SKILL.md").read_text(encoding="utf-8")
    perf_train = (ROOT / "skills/research/pytorch-perf-tuning/references/training.md").read_text(encoding="utf-8")
    perf_rev = (ROOT / "skills/research/pytorch-perf-tuning/references/perf-reviewer.md").read_text(encoding="utf-8")
    perf_cues = (ROOT / "skills/research/pytorch-perf-tuning/references/code-hotspot-cues.md").read_text(encoding="utf-8")
    perf_inf = (ROOT / "skills/research/pytorch-perf-tuning/references/inference.md").read_text(encoding="utf-8")
    assert "GradScaler" in perf_skill and "GradScaler" in perf_train
    assert all(k in perf_skill for k in ("L0", "L1", "L2", "不对称短窗", "假饱和", "perf-reviewer", "code-hotspot-cues.md"))
    assert all(k in perf_train for k in ("L0 复用直通", "四象限", "假饱和", r"\text{ROI}_{\text{card-h}}", "不对称短窗", "②c"))
    assert all(k in perf_rev for k in ("OPTIMIZE_FIRST", "PASS WITH NOTES", "BLOCKED", "范式指纹", "code-hotspot-cues.md"))
    assert all(k in perf_cues for k in ("enforce_eager=True", "graph-replay.md", "perf-reviewer.md"))
    assert "enforce_eager=True" in perf_inf and "KV Cache 静态显存占位错觉" in perf_inf
    # 基线与交付都指向同一份领域清单，避免只在收尾列出未执行的建议。
    perf_axes = "references/checklist.md#1-六维瓶颈诊断与准出证据"
    opening, closing = perf_skill.split("## Phase 5: 端到端验收与迭代重判", 1)
    entry = opening.partition("\n## Phase 1:")[0]
    assert perf_axes in entry and perf_axes in closing.partition("\n## ")[0]
    assert "`trust-pyramid`" in closing and "前向一致但反向梯度错误" in closing and "整步无净收益" in closing
    perf_checklist = (ROOT / "skills/research/pytorch-perf-tuning/references/checklist.md").read_text(encoding="utf-8")
    assert "## 1. 六维瓶颈诊断与准出证据" in perf_checklist and "triton.testing.do_bench" in perf_checklist
    exec_chain = (ROOT / "skills/research/pytorch-perf-tuning/references/execution-chain.md").read_text(encoding="utf-8")
    assert "保留消费前有限值／正确性守卫" not in exec_chain and "只抛异常不自愈的热路径" in exec_chain and "Perfetto Trace Processor" in exec_chain
    writing = (ROOT / "skills/base/writing-skill/SKILL.md").read_text(encoding="utf-8")
    assert "意图与发行措辞分离" in writing and "Semantic Anchors" in writing and "disable-model-invocation" in writing and "No-op" in writing and "../prior-art/SKILL.md" in writing
    codebase_taste = (ROOT / "skills/base/codebase-taste/SKILL.md").read_text(encoding="utf-8")
    trust_skill = (ROOT / "skills/base/trust-pyramid/SKILL.md").read_text(encoding="utf-8")
    prior_art = (ROOT / "skills/base/prior-art/SKILL.md").read_text(encoding="utf-8")
    for up in ("codebase-design", "pr", "prototype", "wizard"):
        assert (ROOT / f"skills/base/{up}/SKILL.md").is_file(), up
    for manual_rel in (
        "base/codebase-taste",
        "base/consolidator",
        "base/migrate-mem",
        "accel/accel-skill-template",
        "accel/platform-environment-skill-audit",
    ):
        m_text = (ROOT / f"skills/{manual_rel}/SKILL.md").read_text(encoding="utf-8")
        m_yaml = (ROOT / f"skills/{manual_rel}/agents/openai.yaml").read_text(encoding="utf-8")
        assert "disable-model-invocation: true" in m_text and "allow_implicit_invocation: false" in m_yaml, manual_rel
    assert all(k in prior_art for k in ("Adopt", "Wrap", "Build", "tavily_search"))
    assert all(k in tail for k in ("anti-hand-rolling", "Load `prior-art`", "Adopt / Wrap / Build", "Deep Modules", "Parse, Don't Validate", "Tidy First", "Professional register and canonical terminology"))
    readable = (ROOT / "skills/base/readable-docs/SKILL.md").read_text(encoding="utf-8")
    assert "Canonical Terminology & Professional Register" in readable and "苍白" in readable and "塑造下游项目 Agent 表现" in writing
    root_readme = (ROOT / "README.md").read_text(encoding="utf-8")
    assert len(root_readme.splitlines()) <= 200, len(root_readme.splitlines())
    assert all(
        k in root_readme
        for k in (
            "setup.sh",
            "goal-run",
            "goal-explore",
            "plan-execute",
            "skills/README.md",
            "guides/setup-and-hosts.md",
            "pi/README.md",
            "opencode/README.md",
        )
    )
    assert all(k in codebase_taste for k in ("Screaming Architecture", "Deletion Test", "Strangler Fig", "../codebase-design/SKILL.md", "../tdd/SKILL.md"))
    assert "Architectural Fitness Functions" in trust_skill and "上下文压力不对称" in trust_skill and "Parse, Don't Validate" in recipes and "Chesterton's Fence" in recipes
    assert "../prior-art/SKILL.md" in steady and "Tidy First" in steady
    assert "Chesterton's Fence" in consolidator and "Strangler Fig" in consolidator
    assert "Fog of War" in plan and "Plan, don't do" in plan and "../prior-art/SKILL.md" in plan
    full_tail = (ROOT / "AGENTS.tail.md").read_text(encoding="utf-8")
    assert "intent-and-calibration" not in full_tail
    assert all(
        "intent-and-calibration" not in p.read_text(encoding="utf-8")
        for p in (*(ROOT / "skills").rglob("*.md"), *(ROOT / "templates").rglob("*"))
        if p.is_file()
    )
    assert "连续 3 轮" in steady and "If new evidence invalidates the agreed approach" not in steady
    assert "vertical slice" in plan and "up to 3 distinct hypotheses" in plan
    ver_rev = (ROOT / "skills/base/verification/references/reviewer.md").read_text(encoding="utf-8")
    assert "必须独立实跑至少 1 条当前改动核心真实路径" in ver_rev
    assert "验收阈值是否被替换或放宽" in ver_rev and "未授权副作用" in ver_rev
    exp_wf = (ROOT / "skills/research/exp-workflow/SKILL.md").read_text(encoding="utf-8")
    assert "优化够用即停" not in exp_wf and "已确认的纯诊断同步阻塞" in exp_wf
    assert "自主补齐最小参数透传" in exp_wf and "紧邻下一阶段的启动边界" in exp_wf
    assert all(k in exp_wf for k in ("Hydra", "Optuna", "Sub-MDE Indifference Zone", "paper-exp-strategy", "perf-reviewer"))
    paper_strat = (ROOT / "skills/research/paper-exp-strategy/SKILL.md").read_text(encoding="utf-8")
    exp_rev = (ROOT / "skills/research/paper-exp-strategy/references/exp-reviewer.md").read_text(encoding="utf-8")
    assert all(k in paper_strat for k in ("EXPERIMENT_ROADMAP.md", "Tier 0", "Tier 2-S", "Tier 3A", "exp-reviewer", "../../base/goal-explore/SKILL.md"))
    assert all(k in exp_rev for k in ("APPROVE WITH NOTES", "REVISE", "REJECT", "../../../base/prior-art/SKILL.md"))
    ge_text = (ROOT / "skills/base/goal-explore/SKILL.md").read_text(encoding="utf-8")
    assert all(k in ge_text for k in ("paper-exp-strategy", "EXPERIMENT_ROADMAP.md", "exp-reviewer", "perf-reviewer", "Record"))
    exp_cal = (ROOT / "skills/research/exp-calibration/SKILL.md").read_text(encoding="utf-8")
    assert "定胜负级" in exp_cal and "淘汰级／筛选级出现了待定胜负的候选时" not in exp_cal
    assert "scipy.stats" in exp_cal and "TOST Equivalence" in exp_cal
    assert "等待够用就停" not in perf_train
    ver_skill = (ROOT / "skills/base/verification/SKILL.md").read_text(encoding="utf-8")
    assert "必须沉淀为既有入口内的可执行回归" in ver_skill
    assert (ROOT / "skills/kb/pi05-nero-state-rtc/SKILL.md").is_file()
    assert not (ROOT / "skills/research/pi05-nero-state-rtc").exists()
    execution = plan.partition("\n## Execute an agreed plan\n")[2].partition("\n## ")[0]
    assert "../steady-do/SKILL.md" in execution and "../multi-agent/SKILL.md" in execution

    # 两个主宿主必须部署同一份工作流规则。
    with tempfile.TemporaryDirectory(prefix="multi-agent-trigger-") as d:
        tmp = pathlib.Path(d)
        home = tmp / "home"
        (home / ".config/opencode").mkdir(parents=True)
        (home / ".pi/agent").mkdir(parents=True)
        project = tmp / "project"
        project.mkdir()
        run = agents_runner(tmp, project)
        result = run(agents_env(home))
        assert result.returncode == 0, result.stdout + result.stderr
        for rel in (".config/opencode/AGENTS.md", ".pi/agent/AGENTS.md"):
            assert managed_block((home / rel).read_text(encoding="utf-8")) == tail, rel
    print("Multi-agent：独立任务无需用户点名即可发现；无合格分支或缺 skill 时保持单会话")


def check_agents_tail_old_cache():
    """新 setup 遇到旧缓存 skills-sync.sh 时不得把 AGENTS_TAIL=1 传下去写回当前项目。

    四个 setup 的守卫是同构的；这里跑 pi 的真实代码块，其余三个由
    tests/source-bench.py 的静态契约核对。"""
    with tempfile.TemporaryDirectory(prefix="agents-old-sync-") as d:
        tmp = pathlib.Path(d)
        src = tmp / "source"
        src.mkdir()
        # 旧缓存版本:支持 AGENTS_TAIL,但仍把块写进 $PWD/AGENTS.md
        (src / "skills-sync.sh").write_text(
            "#!/usr/bin/env bash\n"
            'printf "%s\\n" "${AGENTS_TAIL:-unset}" >> "$SYNC_LOG"\n'
            '[ "${AGENTS_TAIL:-0}" = 1 ] && printf "OLD-WRITE\\n" >> "$PWD/AGENTS.md"\n'
            "exit 0\n", encoding="utf-8")
        text = (ROOT / "pi-setup.sh").read_text(encoding="utf-8")
        block = text.split('# ---- 7. skills 本体 ----', 1)[1].split('# ---- 可选模块:', 1)[0]
        project = tmp / "project"
        project.mkdir()
        log = tmp / "sync.log"
        runner = tmp / "run.sh"
        runner.write_text(
            f"set -o pipefail\nexport SYNC_LOG={log}\nSOURCE_ROOT={src}\nPLAN_AGENTS_TAIL=1\nSKILL_GROUPS=(base)\n"
            f"PLAN_SKILLS_EXTERNAL=0\nASSUME_YES=0\nAGENT_DIR={tmp}/pi-agent\n"
            f"{block}\n[ \"${{tail_sync_failed:-0}}\" = 0 ] || exit 1\n", encoding="utf-8")
        subprocess.run(["bash", "-n", str(runner)], check=True)
        proc = subprocess.run(["bash", str(runner)], cwd=project, capture_output=True, text=True,
                              env=agents_env(tmp / "home"), stdin=subprocess.DEVNULL)
        assert proc.returncode == 1, ("旧缓存 skills-sync 未被拒绝", proc.stdout, proc.stderr)
        assert not (project / "AGENTS.md").exists(), "旧缓存 skills-sync 仍被允许写回当前项目"
        assert log.read_text().strip() == "0", "AGENTS_TAIL 仍以 1 传给旧写回逻辑"
        assert "ERROR" in proc.stdout + proc.stderr, proc.stdout + proc.stderr
    print("AGENTS.tail：旧缓存源码树被拒绝，AGENTS_TAIL 不传给旧的项目写回逻辑")


def git_fixture(repo, env, *args):
    subprocess.run(["git", "-C", str(repo), *args], env=env, check=True,
                   stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)


def check_agents_tail_migration():
    with tempfile.TemporaryDirectory(prefix="agents-migrate-") as d:
        tmp = pathlib.Path(d)
        src = tmp / "repo"
        (src / "scripts").mkdir(parents=True)
        shutil.copy2(ROOT / "scripts/migrate-agents-tail.py", src / "scripts/migrate-agents-tail.py")
        git_env = agents_env(tmp / "git-home", GIT_AUTHOR_NAME="t", GIT_AUTHOR_EMAIL="t@example.invalid",
                             GIT_COMMITTER_NAME="t", GIT_COMMITTER_EMAIL="t@example.invalid")
        git_fixture(src, git_env, "init", "-q")
        old_block = "<!-- memory-system:start -->\nOLD-RELEASE\n<!-- memory-system:end -->"
        (src / "AGENTS.tail.md").write_text(old_block + "\n", encoding="utf-8")
        git_fixture(src, git_env, "add", "-A")
        git_fixture(src, git_env, "commit", "-qm", "old")
        (src / "AGENTS.tail.md").write_text((ROOT / "AGENTS.tail.md").read_text(encoding="utf-8"), encoding="utf-8")
        git_fixture(src, git_env, "add", "-A")
        git_fixture(src, git_env, "commit", "-qm", "current")

        own = tmp / "own"
        own.mkdir()
        (own / "AGENTS.md").write_text("PROJECT-RULES\n\n" + old_block + "\n", encoding="utf-8")
        shell = tmp / "only"
        shell.mkdir()
        (shell / "AGENTS.md").write_text(old_block + "\n", encoding="utf-8")
        custom = tmp / "custom"
        custom.mkdir()
        (custom / "AGENTS.md").write_text("MINE\n\n" + old_block.replace("OLD-RELEASE", "EDITED") + "\n",
                                          encoding="utf-8")
        before = {p: (p / "AGENTS.md").read_bytes() for p in (own, shell, custom)}

        def migrate(home, *args):
            return subprocess.run(["python3", str(src / "scripts/migrate-agents-tail.py"), *map(str, args)],
                                  env=agents_env(home), capture_output=True, text=True,
                                  stdin=subprocess.DEVNULL)

        # 默认只预览:文件不动、不产生备份
        result = migrate(tmp / "preview", own, shell)
        assert result.returncode == 0, result.stdout + result.stderr
        assert {p: (p / "AGENTS.md").read_bytes() for p in (own, shell)} == {p: before[p] for p in (own, shell)}
        assert not list(own.glob("*.bak-*")) and not list(shell.glob("*.bak-*"))

        # 没有已识别宿主时 --apply 不得先删项目块
        refused = migrate(tmp / "no-host", own, shell, "--apply")
        assert refused.returncode != 0 and "未检测到宿主配置目录" in refused.stdout
        assert {p: (p / "AGENTS.md").read_bytes() for p in (own, shell)} == {p: before[p] for p in (own, shell)}

        # 有宿主时先保障用户级规则存在,再清掉与发行历史完全匹配的块并留备份;
        # 用户级文件缺失时项目块必须原地保留。
        deploy_home = tmp / "deploy"
        (deploy_home / ".pi/agent").mkdir(parents=True)
        applied = migrate(deploy_home, own, shell, custom, "--apply")
        deployed = deploy_home / ".pi/agent/AGENTS.md"
        assert applied.returncode != 0, "定制块应失败而不是静默跳过"
        assert not deployed.exists(), "用户级规则未部署就删了项目块"
        assert (own / "AGENTS.md").read_bytes() == before[own]
        assert (shell / "AGENTS.md").read_bytes() == before[shell]
        assert (custom / "AGENTS.md").read_bytes() == before[custom]

        # 用户级规则已就位后,精确匹配的块被清掉并留备份,定制块原样保留
        synced = migrate(deploy_home, "--sync-global")
        assert synced.returncode == 0, synced.stdout + synced.stderr
        assert deployed.read_text().count("<!-- memory-system:start -->") == 1
        applied = migrate(deploy_home, own, shell, custom, "--apply")
        assert applied.returncode != 0 and "定制" in applied.stderr
        assert (own / "AGENTS.md").read_text() == "PROJECT-RULES\n\n\n"
        assert not (shell / "AGENTS.md").exists(), "只剩受管块的项目文件应移除"
        assert (custom / "AGENTS.md").read_bytes() == before[custom]
        assert any("PROJECT-RULES" in p.read_text(encoding="utf-8") for p in own.glob("AGENTS.md.bak-*"))
        assert any("OLD-RELEASE" in p.read_text(encoding="utf-8") for p in shell.glob("AGENTS.md.bak-*"))
    print("AGENTS.tail 迁移：默认预览、无宿主拒绝清除、精确匹配才清理并备份，定制块保留")


def check_opencode_source_assets():
    oc = (ROOT / "opencode-setup.sh").read_text(encoding="utf-8")
    assert "$SOURCE_ROOT/migrate-web-mcp.py" in oc, "web MCP 迁移未从本地源码树取脚本"
    assert "$SELF_RAW/migrate-web-mcp.py" not in oc, "web MCP 迁移仍走 raw 下载"
    plan, _, _ = function(ROOT / "opencode-setup.sh", "collect_setup_plan")
    assert plan.count("acquire_source") >= 2, "精简模式(--plugins-only)未解析源码树"
    run = (ROOT / "modules/run.sh").read_text(encoding="utf-8")
    assert "archive/refs/heads" not in run and "m.tgz" not in run, "modules/run.sh 仍回退下载 tarball"
    merge_stage = oc[oc.index('\noc_tpl="$(mktemp'):oc.index('\nfi # 完整安装的环境')]
    with tempfile.TemporaryDirectory(prefix="setup-oc-template-") as d:
        tmp = pathlib.Path(d)
        config = tmp / "opencode.json"
        original = '{"agents":{"general":{"model":"anthropic-newapi/deepseek-flash"}}}\n'
        config.write_text(original, encoding="utf-8")
        env = {"PATH": os.environ["PATH"], "HOME": d, "CFG": d, "oc_stage": d, "RAW": tmp.as_uri()}
        for ready in ("0", "1"):
            result = subprocess.run(["bash", "-euc", merge_stage], cwd=tmp, stdin=subprocess.DEVNULL,
                                    env=dict(env, web_mcp_ready=ready), capture_output=True, text=True, timeout=10)
            assert result.returncode != 0 and "未应用模板" in result.stderr, result.stdout + result.stderr
            assert config.read_text(encoding="utf-8") == original
    print("OpenCode 源码资产：迁移脚本与模块统一来自 SOURCE_ROOT，无 raw/tarball 旁路")


def check_pi_role_deployment():
    script = ROOT / "pi-setup.sh"
    pi = script.read_text(encoding="utf-8")
    start = pi.index("\n", pi.index('  deploy_file "$RAW/pi/keybindings.json"'))
    end = pi.index('  if pkg_installed npm:pi-subagents-j0k3r; then\n    echo "跳过: 仍登记旧子代理插件', start)
    body = "\n".join(function(script, name)[0] for name in (
        "npath", "rpath", "pkg_installed", "merge_cfg", "deploy_staged_file", "migrate_legacy_agent_frontmatter",
    )) + pi[start:end]
    with tempfile.TemporaryDirectory(prefix="setup-pi-agents-") as d:
        tmp = pathlib.Path(d)
        templates = tmp / "templates"
        shutil.copytree(ROOT / "templates/pi/agents", templates / "pi/agents")
        shutil.copyfile(ROOT / "templates/pi/subagent.json", templates / "pi/subagent.json")
        widget = tmp / "home/extensions/subagent/config.json"
        files = tmp / "home/agents"
        files.mkdir(parents=True)
        # 只登记新子代理包：角色部署段据此按新插件改写旧 frontmatter；旧包仍在时门控关闭
        settings = tmp / "home/settings.json"
        settings.write_text(json.dumps({"packages": ["npm:pi-subagents"]}), encoding="utf-8")
        explore, general = (files / f"{role}.md" for role in ("explore", "general"))
        new_explore, new_general = ((templates / "pi/agents" / p.name).read_bytes() for p in (explore, general))
        assert b"\nmodel: codex-newapi/gpt-6.1-terra" in new_explore.replace(b"\r\n", b"\n")
        assert b"\nmodel: codex-newapi/gpt-6.3-astra" in new_general.replace(b"\r\n", b"\n")
        # 已装的是旧插件模板（无 advertise、旧模型），必须靠 legacy_sed 反推才能识别；explore 保持 CRLF
        old_explore = new_explore.replace(b"\r\n", b"\n").replace(b"advertise: true\n", b"").replace(b"gpt-6.1-terra", b"gpt-6-astra").replace(b"\n", b"\r\n")
        old_general = new_general.replace(b"advertise: true\n", b"").replace(b"gpt-6.3-astra", b"gpt-6-astra")
        explore.write_bytes(old_explore)
        general.write_bytes(old_general)
        env = {"PATH": os.environ["PATH"], "HOME": str(files.parent), "TMPDIR": d, "IS_WIN": "0",
               "AGENT_DIR": str(files.parent), "RAW": templates.as_uri(), "SETTINGS": str(settings)}

        def run(write="1"):
            return subprocess.run(["bash", "-euc", body], cwd=tmp, stdin=subprocess.DEVNULL,
                                  env=dict(env, PLAN_WRITE_CFG=write), capture_output=True, text=True, timeout=10)

        general_template = templates / "pi/agents/general.md"
        general_template.unlink()
        failed = run()
        assert failed.returncode != 0 and "未部署 explore/general" in failed.stderr and "command not found" not in failed.stderr, failed.stdout + failed.stderr
        assert explore.read_bytes() == old_explore and general.read_bytes() == old_general, "第二份模板读取失败时两角色须原样保留"
        assert not list(files.glob("*.bak-*")), "模板读取失败不创建角色备份"
        general_template.write_bytes(new_general)

        general.unlink()
        migrated = run()
        assert migrated.returncode == 0, migrated.stdout + migrated.stderr
        assert explore.read_bytes() == new_explore and general.read_bytes() == new_general
        assert json.loads(widget.read_bytes()) == {"asyncWidgetCollapsed": True}
        widget.write_bytes(b'{"fleetView":false}')
        backup, = files.glob("explore.md.bak-*")
        assert backup.read_bytes() == old_explore
        # general 的旧插件模板同样整文件迁移（靠 legacy_sed 反推识别），备份保留旧内容
        general.write_bytes(old_general)
        migrated_general = run()
        assert migrated_general.returncode == 0 and general.read_bytes() == new_general, migrated_general.stdout + migrated_general.stderr
        assert json.loads(widget.read_bytes()) == {"asyncWidgetCollapsed": True, "fleetView": False}
        expanded = b'{"asyncWidgetCollapsed":false}'
        widget.write_bytes(expanded)
        general_backup, = list(files.glob("general.md.bak-*"))
        assert general_backup.read_bytes() == old_general
        # general 旧默认 gpt-6.2-sol 迁移到 gpt-6.3-astra；用户手动给 explore 设 gpt-6.2-sol 必须保留
        general_sol = new_general.replace(b"gpt-6.3-astra", b"gpt-6.2-sol")
        explore_sol = new_explore.replace(b"gpt-6.1-terra", b"gpt-6.2-sol")
        general.write_bytes(general_sol)
        explore.write_bytes(explore_sol)
        sol_res = run()
        assert sol_res.returncode == 0 and general.read_bytes() == new_general, sol_res.stdout + sol_res.stderr
        assert explore.read_bytes() == explore_sol and "保留本机自定义" in sol_res.stdout, sol_res.stdout + sol_res.stderr
        explore.write_bytes(new_explore)
        for bak in files.glob("general.md.bak-*"):
            bak.unlink()
        # 本机定制的旧模型变体（正文多一行）：模板不覆盖，但受管字段要补齐——缺 advertise 就补 true，正文原样保留并留备份
        edits = old_general + b"\nMy custom brief.\n"
        general.write_bytes(edits)
        mtime = explore.stat().st_mtime_ns
        repeated = run()
        assert repeated.returncode == 0 and "保留本机自定义" in repeated.stdout and "补 advertise" in repeated.stdout, repeated.stdout + repeated.stderr
        edits_head, edits_sep, edits_body = edits.partition(b"\n---\n")
        assert general.read_bytes() == edits_head + b"\nadvertise: true" + edits_sep + edits_body, "只补 advertise，正文原样保留"
        assert explore.stat().st_mtime_ns == mtime
        assert widget.read_bytes() == expanded, "保留用户显式展开偏好"
        widget.write_bytes(b'[]')
        assert run().returncode != 0 and widget.read_bytes() == b'[]', "非对象配置必须保留并报错"
        widget.unlink()
        edits_backup, = list(files.glob("general.md.bak-*"))
        assert edits_backup.read_bytes() == edits
        (templates / "pi/agents/explore.md").unlink()
        failed = run()
        assert failed.returncode != 0 and "未部署 explore/general" in failed.stderr, failed.stdout + failed.stderr
        assert run("0").returncode == 0 and explore.read_bytes() == new_explore and general.read_bytes() == edits_head + b"\nadvertise: true" + edits_sep + edits_body
        # 旧插件 frontmatter 的本机定制角色：新包已登记、旧包已退出时只改写 effort→thinking 并留备份；重跑不新增备份
        (templates / "pi/agents/explore.md").write_bytes(new_explore)
        # 备份名带秒级时间戳，同一秒内二次备份会覆盖同名文件；这里只留新场景自己的备份
        edits_backup.unlink()
        legacy = b"---\nname: general\ndescription: custom\neffort: high\n---\nMy custom brief.\neffort: keep this example\n"
        general.write_bytes(legacy)
        settings.write_text(json.dumps({"packages": ["npm:pi-subagents", "npm:pi-subagents-j0k3r"]}), encoding="utf-8")
        old_pkg = run()
        assert old_pkg.returncode == 0 and "保留本机自定义" in old_pkg.stdout and general.read_bytes() == legacy, old_pkg.stdout + old_pkg.stderr
        assert not widget.exists(), "旧插件仍登记或跳过写配置时不部署异步组件偏好"
        settings.write_text(json.dumps({"packages": ["npm:pi-subagents"]}), encoding="utf-8")
        rewritten = run()
        rewritten_bytes = general.read_bytes()
        assert rewritten.returncode == 0, rewritten.stdout + rewritten.stderr
        assert b"\nthinking: high\n" in rewritten_bytes and b"\nadvertise: true\n" in rewritten_bytes, "受管字段：effort→thinking，缺 advertise 补 true"
        assert rewritten_bytes.endswith(legacy.split(b"---\n", 2)[2]), "正文原样保留"
        assert rewritten_bytes.split(b"---\n")[1].count(b"advertise:") == 1, "advertise 只出现一次"
        backups = sorted(files.glob("*.bak-*"))
        assert "effort→thinking" in rewritten.stdout and "补 advertise" in rewritten.stdout and len(backups) == 2 and backups[-1].read_bytes() == legacy
        assert run().returncode == 0 and sorted(files.glob("*.bak-*")) == backups, "重跑不新增备份"
        # 本机定制的 tools 行缺 agent-bus 工具时补上（CRLF 保留、正文不动、幂等）；这是 live 上的真实形态
        backups[-1].unlink()
        custom_tools = b"---\r\nname: explore\r\ndescription: custom\r\nthinking: max\r\nadvertise: true\r\ntools: read, grep\r\n---\r\nMy custom brief.\r\ntools: keep this example\r\n"
        explore.write_bytes(custom_tools)
        tooled = run()
        assert tooled.returncode == 0 and "tools 补 agent_list/agent_send/agent_wait" in tooled.stdout, tooled.stdout + tooled.stderr
        tooled_line = b"tools: read, grep, agent_list, agent_send, agent_wait\r\n"
        assert explore.read_bytes() == custom_tools.replace(b"tools: read, grep\r\n", tooled_line), "只补 tools 行，CRLF 与正文原样"
        assert run().returncode == 0 and explore.read_bytes() == custom_tools.replace(b"tools: read, grep\r\n", tooled_line), "重跑幂等"
        # 块列表形式的 tools 补三项、原有条目不动；带引号的列表不改并 WARN（宿主解析后名字会带残余引号）
        block_tools = b"---\nname: explore\ndescription: custom\nthinking: max\nadvertise: true\ntools:\n  - read\n  - grep\n---\nMy brief.\n"
        explore.write_bytes(block_tools)
        blocked = run()
        expect_block = block_tools.replace(b"tools:\n  - read\n  - grep\n", b"tools:\n  - read\n  - grep\n  - agent_list\n  - agent_send\n  - agent_wait\n")
        assert blocked.returncode == 0 and explore.read_bytes() == expect_block, (blocked.stdout + blocked.stderr).encode()[:400]
        assert run().returncode == 0 and explore.read_bytes() == expect_block, "块列表重跑幂等"
        # 逐项精确补缺：已有 agent_send 只补 agent_list 与 agent_wait；带冒号的工具名（mcp:…）不再让整行被跳过
        explore.write_bytes(b"---\nname: explore\ndescription: custom\nthinking: max\nadvertise: true\ntools: read, agent_send\n---\nMy brief.\n")
        partial = run()
        assert partial.returncode == 0 and explore.read_bytes() == b"---\nname: explore\ndescription: custom\nthinking: max\nadvertise: true\ntools: read, agent_send, agent_list, agent_wait\n---\nMy brief.\n", (partial.stdout + partial.stderr).encode()[:400]
        explore.write_bytes(b"---\nname: explore\ndescription: custom\nthinking: max\nadvertise: true\ntools: read, mcp:web:search\n---\nMy brief.\n")
        colon = run()
        assert colon.returncode == 0 and b"tools: read, mcp:web:search, agent_list, agent_send, agent_wait\n" in explore.read_bytes(), (colon.stdout + colon.stderr).encode()[:400]
        # CRLF 块列表：比较条目时去掉 \r 与空白，重跑幂等（不会每次再补一份 agent_send）；带连字符的工具名不再让整行跳过
        explore.write_bytes(b"---\r\nname: explore\r\ndescription: custom\r\nthinking: max\r\nadvertise: true\r\ntools:\r\n  - read\r\n  - agent_send\r\n---\r\nMy brief.\r\n")
        crlf_block = run()
        crlf_expect = b"---\r\nname: explore\r\ndescription: custom\r\nthinking: max\r\nadvertise: true\r\ntools:\r\n  - read\r\n  - agent_send\r\n  - agent_list\r\n  - agent_wait\r\n---\r\nMy brief.\r\n"
        assert crlf_block.returncode == 0 and explore.read_bytes() == crlf_expect, (crlf_block.stdout + crlf_block.stderr).encode()[:400]
        assert run().returncode == 0 and explore.read_bytes() == crlf_expect, "CRLF 块列表重跑幂等"
        explore.write_bytes(b"---\nname: explore\ndescription: custom\nthinking: max\nadvertise: true\ntools: read, mcp:web-search:lookup\n---\nMy brief.\n")
        hyphen = run()
        assert hyphen.returncode == 0 and b"tools: read, mcp:web-search:lookup, agent_list, agent_send, agent_wait\n" in explore.read_bytes(), (hyphen.stdout + hyphen.stderr).encode()[:400]
        # 宿主按逗号分隔并逐项去空白：制表符分隔、四空格缩进的块列表、行尾带空格的条目都不再漏补或重复补
        explore.write_bytes(b"---\nname: explore\ndescription: custom\nthinking: max\nadvertise: true\ntools: read,\tagent_send \n---\nMy brief.\n")
        tabbed = run()
        assert tabbed.returncode == 0 and explore.read_bytes() == b"---\nname: explore\ndescription: custom\nthinking: max\nadvertise: true\ntools: read,\tagent_send , agent_list, agent_wait\n---\nMy brief.\n", (tabbed.stdout + tabbed.stderr).encode()[:400]
        assert run().returncode == 0 and explore.read_bytes().count(b"agent_send") == 1, "制表符行重跑幂等"
        explore.write_bytes(b"---\nname: explore\ndescription: custom\nthinking: max\nadvertise: true\ntools:\n    - read\n    - agent_send   \n---\nMy brief.\n")
        indented = run()
        assert indented.returncode == 0 and b"tools:\n    - read\n    - agent_send   \n    - agent_list\n    - agent_wait\n---\n" in explore.read_bytes(), (indented.stdout + indented.stderr).encode()[:400]
        assert run().returncode == 0 and explore.read_bytes().count(b"- agent_send") == 1, "四空格块列表重跑幂等"
        # 块列表首条前有注释、中间有空行：注释与空行原样保留，按首条缩进补缺，重跑幂等；冒号后有制表符的内联也能补；没有条目的 tools: 原样保留
        explore.write_bytes(b"---\nname: explore\ndescription: custom\nthinking: max\nadvertise: true\ntools:\n    # my tools\n    - read\n\n    - agent_send\n---\nMy brief.\n")
        commented = run()
        expect_commented = b"---\nname: explore\ndescription: custom\nthinking: max\nadvertise: true\ntools:\n    # my tools\n    - read\n\n    - agent_send\n    - agent_list\n    - agent_wait\n---\nMy brief.\n"
        assert commented.returncode == 0 and explore.read_bytes() == expect_commented, (commented.stdout + commented.stderr).encode()[:400]
        assert run().returncode == 0 and explore.read_bytes() == expect_commented, "带注释块列表重跑幂等"
        explore.write_bytes(b"---\nname: explore\ndescription: custom\nthinking: max\nadvertise: true\ntools: \tread, agent_send\n---\nMy brief.\n")
        tabcolon = run()
        assert tabcolon.returncode == 0 and explore.read_bytes() == b"---\nname: explore\ndescription: custom\nthinking: max\nadvertise: true\ntools: \tread, agent_send, agent_list, agent_wait\n---\nMy brief.\n", (tabcolon.stdout + tabcolon.stderr).encode()[:400]
        explore.write_bytes(b"---\nname: explore\ndescription: custom\nthinking: max\nadvertise: true\ntools:\n---\nMy brief.\n")
        empty_block = run()
        assert empty_block.returncode == 0 and b"tools:\n---\n" in explore.read_bytes(), "没有条目的 tools: 原样保留"
        # 条目带行尾注释：比较时忽略注释、输出保留原行，不重复补；tools: 首行带尾部空白时原样保留
        explore.write_bytes(b"---\nname: explore\ndescription: custom\neffort: high\ntools:  \n    - read\n    - agent_send # mine\n---\nMy brief.\n")
        trail = run()
        expect_trail = b"---\nname: explore\ndescription: custom\nthinking: high\ntools:  \n    - read\n    - agent_send # mine\n    - agent_list\n    - agent_wait\nadvertise: true\n---\nMy brief.\n"   # advertise 在闭合 --- 前补（既有行为）
        assert trail.returncode == 0 and explore.read_bytes() == expect_trail, (trail.stdout + trail.stderr).encode()[:400]
        assert run().returncode == 0 and explore.read_bytes() == expect_trail, "行尾注释重跑幂等"
        quoted_tools = b"---\nname: explore\ndescription: custom\nthinking: max\nadvertise: true\ntools: \"read, grep\"\n---\nMy brief.\n"
        explore.write_bytes(quoted_tools)
        quoted = run()
        assert quoted.returncode == 0 and explore.read_bytes() == quoted_tools and "带引号" in quoted.stderr, (quoted.stdout + quoted.stderr).encode()[:400]
    print("Pi 角色：首次部署、迁移与自定义保留、幂等；模板任一缺失，两角色均不更新；门控按实际包登记状态改写旧 frontmatter")


def check_python3_guards():
    # Windows 的 WindowsApps/python3 是商店占位符(退出码 49)：守卫只看命令存在会在 set -e 下直接中止脚本
    for name in ("pi-setup.sh", "opencode-setup.sh", "codex-setup.sh", "dsh-setup.sh"):
        bad = [i for i, line in enumerate((ROOT / name).read_text(encoding="utf-8").splitlines(), 1)
               if "command -v python3" in line and "python3 -c pass" not in line]
        assert not bad, f"{name}: python3 守卫只检查命令存在，未确认能执行：行 {bad}"
    print("setup 脚本：python3 守卫都确认能执行（Windows 商店占位符不中止脚本）")


def check_modules_local_only():
    with tempfile.TemporaryDirectory(prefix="setup-modules-local-") as d:
        tmp = pathlib.Path(d)
        modules = tmp / "modules"
        modules.mkdir()
        (modules / "run.sh").write_text((ROOT / "modules/run.sh").read_text(encoding="utf-8"))
        bin_dir = tmp / "bin"
        bin_dir.mkdir()
        log = tmp / "curl-called"
        curl = bin_dir / "curl"
        curl.write_text(f"#!/usr/bin/env bash\nprintf '%s\\n' \"$*\" >> {log}\nexit 1\n")
        curl.chmod(0o755)
        env = os.environ.copy() | {"PATH": f"{bin_dir}:{os.environ['PATH']}"}
        empty = subprocess.run(["bash", str(modules / "run.sh"), "--host", "pi", "--list"],
                               env=env, capture_output=True, text=True)
        assert empty.returncode == 0, empty.stderr + empty.stdout
        assert not log.exists(), "没有模块目录时仍尝试下载 tarball"
        log.unlink(missing_ok=True)
        alpha = modules / "alpha"
        alpha.mkdir()
        (alpha / "setup.sh").write_text(
            "#!/usr/bin/env bash\n# module: alpha\n# desc: test\n# default: Y\n# hosts: any\nexit 0\n")
        ran = subprocess.run(["bash", str(modules / "run.sh"), "--host", "pi", "--selected", "alpha"],
                            env=env, capture_output=True, text=True)
        assert ran.returncode == 0, ran.stderr + ran.stdout
        assert not log.exists(), "本地模块执行仍尝试下载"
    print("模块分发：仅本地源码树取模块，缺模块不下载")


def check_setup_preferences():
    shared = {}
    for fn in ("preference_get", "preference_put", "preferences_init", "ask", "preferences_filter_modules", "preferences_lock", "preferences_commit_locked", "preferences_commit"):
        bodies = [function(ROOT / name, fn)[0] for name in SETUPS]
        assert len(set(bodies)) == 1, f"四宿主偏好函数漂移: {fn}"
        shared[fn] = bodies[0]
    write_keys = {"pi-setup.sh": "PI_WRITE_CFG", "opencode-setup.sh": "OC_WRITE_CFG",
                  "codex-setup.sh": "CODEX_WRITE_CFG", "dsh-setup.sh": ""}
    constants = []
    risky_constants = []
    for name in SETUPS:
        text = (ROOT / name).read_text(encoding="utf-8")
        match = re.search(r'PREF_KNOWN_KEYS="(.*?)"\nPREF_RISKY_KEYS=', text, re.S)
        assert match, f"{name}: 缺偏好键白名单"
        allowed = frozenset(match.group(1).replace("\\\n", " ").split())
        used = set(re.findall(r'\bask\s+[^\n;]*?\s+(?:Y|N|"\$def")\s+([A-Z][A-Z0-9_]+)', text))
        assert used <= allowed, f"{name}: 未登记偏好键 {sorted(used - allowed)}"
        constants.append((allowed, len(used)))
        risky = re.search(r'^PREF_RISKY_KEYS="([^"]+)"', text, re.M)
        assert risky, f"{name}: 缺高风险偏好键集合"
        risky_constants.append(frozenset(risky.group(1).split()))
    assert len({item[0] for item in constants}) == 1, "四宿主偏好键白名单漂移"
    assert len(set(risky_constants)) == 1 and "OC_UPGRADE" in risky_constants[0], "高风险偏好键集合漂移"
    assert all(count >= 7 for _, count in constants), f"偏好键覆盖异常: {constants}"
    oc = (ROOT / "opencode-setup.sh").read_text(encoding="utf-8")
    collect_at = oc.rindex("\ncollect_setup_plan\n")
    proxy_at = oc.index('"$PLAN_PROXY" = 1', collect_at)
    commit_at = oc.index("\npreferences_commit\n", collect_at)
    assert collect_at < proxy_at < commit_at, "OpenCode 取消检查先于偏好保存的边界被破坏"
    for name in SETUPS:
        text = (ROOT / name).read_text(encoding="utf-8")
        assert 'mod_env=("PATH=$PATH")' in text or 'sel_env=("PATH=$PATH")' in text, f"{name}: 空 env 数组未消除"
    module_keys = {"pi-setup.sh": "PI_MODULES", "opencode-setup.sh": "OC_MODULES",
                   "codex-setup.sh": "CODEX_MODULES", "dsh-setup.sh": "DSH_MODULES"}
    for name in SETUPS:
        path = ROOT / name
        module_key = module_keys[name]
        other_module_key = "OC_MODULES" if module_key == "PI_MODULES" else "PI_MODULES"
        source = path.read_text(encoding="utf-8")
        assert f"preference_get {module_key}" in source and f"preference_put {module_key}" in source
        assert f"preference_get {module_key}_KNOWN" in source and f"preference_put {module_key}_KNOWN" in source
        with tempfile.TemporaryDirectory(prefix="setup-preferences-") as d:
            tmp = pathlib.Path(d)
            pref = tmp / "config" / "agent-skills" / "preferences.conf"
            parts = [function(path, "have_tty")[0]] if name == "dsh-setup.sh" else []
            found = re.search(r"(?ms)^PREF_FILE=.*?^PREF_RISKY_KEYS=[^\n]*$", source)
            assert found, f"{name}: 缺偏好常量块"
            constants_block = found.group(0)
            parts.append(constants_block)
            parts.extend([function(path, "ask_builtin")[0], *shared.values()])
            original = function(path, "ask_builtin")[0].replace("ask_builtin()", "ask_builtin_original()", 1)
            parts.append(original)
            write_key = write_keys[name]
            driver = f'''
set -e
export AGENT_SKILLS_PREFERENCES={shlex.quote(str(pref))}
export SOURCE_ROOT={shlex.quote(str(ROOT))}
HOME={shlex.quote(str(tmp))}
ASSUME_YES=""; YES=0; CHOOSE=0; CHECK_ONLY=0; PLUGINS_ONLY=0
chmod 755 .
(AGENT_SKILLS_PREFERENCES='D:\\pref-dir\\preferences.conf'; CHECK_ONLY=1; preferences_init; [ "$PREF_FILE" = 'D:/pref-dir/preferences.conf' ])
(AGENT_SKILLS_PREFERENCES='/tmp/a\\b/preferences.conf'; CHECK_ONLY=1; preferences_init; [ "$PREF_FILE" = '/tmp/a\\b/preferences.conf' ])
preferences_init
ask 'research' Y SHARED_RESEARCH
! ask 'ppt' N SHARED_PPT
preference_put {module_key} 'strictdoc,codegraph'
preference_put {module_key}_KNOWN 'strictdoc,codegraph'
for _ext_val in 0 1 core full skip; do
  preference_put SHARED_EXTERNAL "$_ext_val"
done
! preference_put SHARED_EXTERNAL bogus
preference_put SHARED_EXTERNAL core
'''
            if write_key:
                driver += f"ask 'write config' Y {write_key}\n"
            driver += f'''
preferences_commit
grep -q '^SHARED_RESEARCH=1$' "$AGENT_SKILLS_PREFERENCES"
grep -q '^SHARED_PPT=0$' "$AGENT_SKILLS_PREFERENCES"
[ "$(stat -c %a "$AGENT_SKILLS_PREFERENCES")" = 600 ]
[ "$(stat -c %a .)" = 755 ]
[ "$(stat -c %a "$(dirname "$AGENT_SKILLS_PREFERENCES")")" = 700 ]
before=$(sha256sum "$AGENT_SKILLS_PREFERENCES")
ask_builtin() {{ return 1; }}
preferences_init
[ "$PREF_REUSE" = 0 ]
ask_builtin() {{ ask_builtin_original "$@"; }}
: > prompts
ask_builtin() {{ printf '%s\n' "$1" >> prompts; ask_builtin_original "$@"; }}
ASSUME_YES=""; YES=0
preferences_init > summary-accepted
[ "$PREF_REUSE" = 1 ]
[ "$(wc -l < prompts)" = 1 ]
ask 'research' N SHARED_RESEARCH
! ask 'ppt' Y SHARED_PPT
'''
            if write_key:
                driver += f"ask 'write config' N {write_key}\n"
            driver += f'''
[ "$(wc -l < prompts)" = 1 ]
preferences_commit
[ "$(sha256sum "$AGENT_SKILLS_PREFERENCES")" = "$before" ]
ASSUME_YES=1; YES=1
preferences_init
ask 'research' N SHARED_RESEARCH
! ask 'ppt' Y SHARED_PPT
preferences_commit
[ "$(sha256sum "$AGENT_SKILLS_PREFERENCES")" = "$before" ]
CHOOSE=1
preferences_init
[ -z "$ASSUME_YES" ] && [ "$YES" = 0 ]
ask 'ppt' Y SHARED_PPT
preferences_commit
grep -q '^SHARED_PPT=1$' "$AGENT_SKILLS_PREFERENCES"
CHOOSE=0
printf '%s\n' 'SHARED_RESEARCH=1;echo SECRET_SENTINEL' 'UNKNOWN_KEY=1' 'BAD LINE' >> "$AGENT_SKILLS_PREFERENCES"
cp "$AGENT_SKILLS_PREFERENCES" before-check
CHECK_ONLY=1
preferences_init > check-output 2>warnings
[ ! -s check-output ]
cmp -s "$AGENT_SKILLS_PREFERENCES" before-check
if grep -q 'SECRET_SENTINEL' warnings; then echo 'FAIL: 非法行被回显' >&2; exit 1; fi
[ ! -e SECRET_SENTINEL ]
grep -q '忽略安装偏好' warnings
CHECK_ONLY=0
'''
            if write_key:
                driver += f'''
sed -i 's/^{write_key}=1$/{write_key}=0/' "$AGENT_SKILLS_PREFERENCES"
cp "$AGENT_SKILLS_PREFERENCES" before-no-write
ASSUME_YES=1; YES=1
preferences_init
! ask 'write config' Y {write_key}
preference_put SHARED_RESEARCH 0
preferences_commit
cmp -s "$AGENT_SKILLS_PREFERENCES" before-no-write
'''
            else:
                driver += '''
cp "$AGENT_SKILLS_PREFERENCES" before-read-only
PLUGINS_ONLY=1
preferences_init
preference_put SHARED_RESEARCH 0
preferences_commit
cmp -s "$AGENT_SKILLS_PREFERENCES" before-read-only
'''
            driver += f'''
printf 'SHARED_RESEARCH=1\\r\\nSHARED_PPT=0\\r\\n' > "$AGENT_SKILLS_PREFERENCES"
CHOOSE=0; CHECK_ONLY=0; PLUGINS_ONLY=0; ASSUME_YES=1; YES=1
preferences_init
ask 'research' N SHARED_RESEARCH
! ask 'ppt' Y SHARED_PPT
ask_builtin() {{ printf '%s\n' "$1" >> prompts; [ "$2" = Y ]; }}
: > prompts
ask 'ordinary-missing' Y PI_UPDATE
[ ! -s prompts ]
ask 'risky-missing' Y OC_UPGRADE
grep -q 'risky-missing' prompts
ask_builtin() {{ ask_builtin_original "$@"; }}
preferences_init
printf 'OC_UPGRADE=1\n' >> "$AGENT_SKILLS_PREFERENCES"
preference_put SHARED_RESEARCH 0
preferences_commit
grep -q '^OC_UPGRADE=1$' "$AGENT_SKILLS_PREFERENCES"
grep -q '^SHARED_RESEARCH=1' "$AGENT_SKILLS_PREFERENCES"
printf '%s\n' 'SHARED_RESEARCH=1' '{module_key}=secretmodulevalue,codegraph' 'PI_UNDECLARED_MODULES=codegraph' > "$AGENT_SKILLS_PREFERENCES"
ASSUME_YES=""; YES=0; CHOOSE=0; CHECK_ONLY=0; PLUGINS_ONLY=0
preferences_init > summary 2>warnings
if grep -q 'secretmodulevalue' summary; then echo 'FAIL: 模块原值进入摘要' >&2; exit 1; fi
if grep -q 'PI_UNDECLARED_MODULES' summary; then echo 'FAIL: 未声明键进入摘要' >&2; exit 1; fi
grep -q '<待当前源码校验>' summary
cp "$AGENT_SKILLS_PREFERENCES" before-invalid
valid_source_root="$SOURCE_ROOT"
SOURCE_ROOT=/nonexistent
preferences_commit
cmp -s "$AGENT_SKILLS_PREFERENCES" before-invalid
SOURCE_ROOT="$valid_source_root"
preferences_commit
grep -q '^{module_key}=codegraph$' "$AGENT_SKILLS_PREFERENCES"
if grep -q 'secretmodulevalue' "$AGENT_SKILLS_PREFERENCES"; then echo 'FAIL: 模块原值被写回' >&2; exit 1; fi
if grep -q 'PI_UNDECLARED_MODULES' "$AGENT_SKILLS_PREFERENCES"; then echo 'FAIL: 未声明键被写回' >&2; exit 1; fi
grep -q '^SHARED_RESEARCH=1$' "$AGENT_SKILLS_PREFERENCES"
rm -f "$AGENT_SKILLS_PREFERENCES"
mkdir "$AGENT_SKILLS_PREFERENCES"
preferences_init
preference_put SHARED_RESEARCH 1
preferences_commit > directory-target 2>&1
if grep -q '已保存' directory-target; then echo 'FAIL: 目录目标伪报保存' >&2; exit 1; fi
[ -d "$AGENT_SKILLS_PREFERENCES" ]
rmdir "$AGENT_SKILLS_PREFERENCES"
printf 'SHARED_RESEARCH=1\n' > link-target
ln -s "$PWD/link-target" "$AGENT_SKILLS_PREFERENCES"
preferences_init > symlink-target 2>&1
if grep -q 'SHARED_RESEARCH=1' symlink-target; then echo 'FAIL: 读取了符号链接目标' >&2; exit 1; fi
preference_put SHARED_PPT 1
preferences_commit >> symlink-target 2>&1
[ -L "$AGENT_SKILLS_PREFERENCES" ]
[ "$(cat link-target)" = 'SHARED_RESEARCH=1' ]
if grep -q '已保存' symlink-target; then echo 'FAIL: 符号链接被替换' >&2; exit 1; fi
rm "$AGENT_SKILLS_PREFERENCES"
ln -s missing-target "$AGENT_SKILLS_PREFERENCES"
preferences_init > broken-link 2>&1
preferences_commit >> broken-link 2>&1
[ -L "$AGENT_SKILLS_PREFERENCES" ]
if grep -q '已保存' broken-link; then echo 'FAIL: 断链被替换' >&2; exit 1; fi
rm "$AGENT_SKILLS_PREFERENCES"
printf 'SHARED_RESEARCH=1\n' > "$AGENT_SKILLS_PREFERENCES"
preferences_init
preference_put SHARED_PPT 1
mkdir "$AGENT_SKILLS_PREFERENCES.lock"
printf '%s\n' "$$" > "$AGENT_SKILLS_PREFERENCES.lock/pid"
cp "$AGENT_SKILLS_PREFERENCES" before-active-lock
preferences_commit > active-lock 2>&1
cmp -s "$AGENT_SKILLS_PREFERENCES" before-active-lock
if grep -q '已保存' active-lock; then echo 'FAIL: 活动锁被忽略' >&2; exit 1; fi
rm "$AGENT_SKILLS_PREFERENCES.lock/pid"
rmdir "$AGENT_SKILLS_PREFERENCES.lock"
mkdir "$AGENT_SKILLS_PREFERENCES.lock"
cp "$AGENT_SKILLS_PREFERENCES" before-orphan-lock
preferences_commit > orphan-lock 2>&1
cmp -s "$AGENT_SKILLS_PREFERENCES" before-orphan-lock
grep -q '人工删除' orphan-lock
rmdir "$AGENT_SKILLS_PREFERENCES.lock"
preferences_commit > recovered-lock
grep -q '已保存' recovered-lock
# 某些 mkdir 实现遇到并发 EEXIST 仍返回成功，锁不能依赖其退出码。
mkdir() {{
  if [ "${{1:-}}" = "$AGENT_SKILLS_PREFERENCES.lock" ]; then
    command mkdir "$@" 2>/dev/null || :
  else
    command mkdir "$@"
  fi
}}
preferences_lock
[ "$(stat -c %a "$AGENT_SKILLS_PREFERENCES.lock")" = 600 ]
if preferences_lock; then echo 'FAIL: 锁被重复获取' >&2; exit 1; fi
rm "$AGENT_SKILLS_PREFERENCES.lock"
unset -f mkdir
ln -s "$PWD/link-target" "$AGENT_SKILLS_PREFERENCES.lock"
if preferences_lock 2>/dev/null; then echo 'FAIL: 符号链接锁被获取' >&2; exit 1; fi
[ "$(cat link-target)" = 'SHARED_RESEARCH=1' ]
rm "$AGENT_SKILLS_PREFERENCES.lock"
ln -s missing-lock "$AGENT_SKILLS_PREFERENCES.lock"
if preferences_lock 2>/dev/null; then echo 'FAIL: 断链锁被获取' >&2; exit 1; fi
[ ! -e missing-lock ]
rm "$AGENT_SKILLS_PREFERENCES.lock"
ln -s /dev/null "$AGENT_SKILLS_PREFERENCES.lock"
if preferences_lock 2>/dev/null; then echo 'FAIL: 设备符号链接锁被获取' >&2; exit 1; fi
rm "$AGENT_SKILLS_PREFERENCES.lock"
mkfifo "$AGENT_SKILLS_PREFERENCES.lock"
cat "$AGENT_SKILLS_PREFERENCES.lock" > fifo-data & fifo_reader=$!
if preferences_lock 2>/dev/null; then
  wait "$fifo_reader" || true
  echo 'FAIL: FIFO 锁被获取' >&2; exit 1
fi
kill "$fifo_reader" 2>/dev/null || true
wait "$fifo_reader" 2>/dev/null || true
[ -p "$AGENT_SKILLS_PREFERENCES.lock" ]
rm "$AGENT_SKILLS_PREFERENCES.lock"
link() {{ return 0; }}
if preferences_lock 2>/dev/null; then echo 'FAIL: 未创建锁却报成功' >&2; exit 1; fi
unset -f link
link() {{ return 1; }}
cp "$AGENT_SKILLS_PREFERENCES" before-no-link
preferences_init
preference_put SHARED_PPT 0
preferences_commit > no-link 2>&1
cmp -s "$AGENT_SKILLS_PREFERENCES" before-no-link
grep -q '文件系统支持硬链接' no-link
unset -f link
printf 'SHARED_RESEARCH=1\n' > "$AGENT_SKILLS_PREFERENCES"
rm -f ready-a ready-b race-a race-b
(
  ASSUME_YES=1; YES=1; preferences_init
  touch ready-a
  while [ ! -f ready-b ]; do sleep 0.01; done
  preference_put '{module_key}' codegraph
  preferences_commit > race-a 2>&1
) & race_a=$!
(
  ASSUME_YES=1; YES=1; preferences_init
  touch ready-b
  while [ ! -f ready-a ]; do sleep 0.01; done
  preference_put {other_module_key} strictdoc
  preferences_commit > race-b 2>&1
) & race_b=$!
wait "$race_a"; wait "$race_b"
[ "$(grep -l '已保存' race-a race-b | wc -l)" = 1 ]
if grep -q '^{module_key}=codegraph$' "$AGENT_SKILLS_PREFERENCES"; then
  if grep -q '^{other_module_key}=strictdoc$' "$AGENT_SKILLS_PREFERENCES"; then echo 'FAIL: 并发写入覆盖先写者' >&2; exit 1; fi
else
  grep -q '^{other_module_key}=strictdoc$' "$AGENT_SKILLS_PREFERENCES"
fi
[ ! -e "$AGENT_SKILLS_PREFERENCES.lock" ]
'''
            driver += "! find . -name '.preferences.*' -print -quit | grep -q .\n"
            script = tmp / "check.sh"
            script.write_text("\n".join(parts) + driver, encoding="utf-8")
            proc = subprocess.run(["bash", str(script)], cwd=tmp, env=os.environ.copy(),
                                  stdin=subprocess.DEVNULL, start_new_session=True,
                                  capture_output=True, text=True, timeout=60)
            assert proc.returncode == 0, f"{name}: 偏好回归失败\n{proc.stdout}\n{proc.stderr}"
    with tempfile.TemporaryDirectory(prefix="setup-module-preferences-") as d:
        listed = subprocess.run(["bash", str(ROOT / "modules/run.sh"), "--host", "pi", "--list"],
                                capture_output=True, text=True, check=True).stdout
        known = ",".join(line.split()[0] for line in listed.splitlines() if line.strip())
        dsh_listed = subprocess.run(["bash", str(ROOT / "modules/run.sh"), "--host", "dsh", "--list"],
                                    capture_output=True, text=True, check=True).stdout
        assert "codegraph" in {line.split()[0] for line in dsh_listed.splitlines() if line.strip()}
        all_listed = subprocess.run(["bash", str(ROOT / "modules/run.sh"), "--list"],
                                    capture_output=True, text=True, check=True).stdout
        assert "codegraph" in {line.split()[0] for line in all_listed.splitlines() if line.strip()}
        env = os.environ.copy() | {"AGENT_SKILLS_MODULE_SELECTION": "strictdoc,codegraph,not-a-module",
                                  "AGENT_SKILLS_MODULE_KNOWN": known}
        proc = subprocess.run(["bash", str(ROOT / "modules/run.sh"), "--host", "pi", "--select", "--yes"],
                              cwd=d, env=env, capture_output=True, text=True)
        assert proc.returncode == 0, proc.stderr
        assert proc.stdout.splitlines() == ["codegraph", "strictdoc"], proc.stdout
        env["AGENT_SKILLS_MODULE_SELECTION"] = ""
        empty = subprocess.run(["bash", str(ROOT / "modules/run.sh"), "--host", "pi", "--select", "--yes"],
                               cwd=d, env=env, capture_output=True, text=True)
        assert empty.returncode == 0 and empty.stdout == "", empty.stdout + empty.stderr
        modules = pathlib.Path(d) / "modules"
        modules.mkdir()
        (modules / "run.sh").write_text((ROOT / "modules/run.sh").read_text(encoding="utf-8"))
        for name, default in (("alpha", "Y"), ("beta", "N")):
            (modules / name).mkdir()
            (modules / name / "setup.sh").write_text(
                f"#!/usr/bin/env bash\n# module: {name}\n# desc: test\n# default: {default}\n# hosts: any\nexit 0\n")
        fresh_env = os.environ.copy() | {"AGENT_SKILLS_MODULE_SELECTION": "", "AGENT_SKILLS_MODULE_KNOWN": ""}
        fresh = subprocess.run(["bash", str(modules / "run.sh"), "--host", "pi", "--select", "--yes"],
                               env=fresh_env, capture_output=True, text=True)
        assert fresh.stdout.splitlines() == ["alpha"], fresh.stdout + fresh.stderr
        fresh_env["AGENT_SKILLS_MODULE_KNOWN"] = "alpha,beta"
        old = subprocess.run(["bash", str(modules / "run.sh"), "--host", "pi", "--select", "--yes"],
                             env=fresh_env, capture_output=True, text=True)
        assert old.stdout == "", old.stdout + old.stderr
        (modules / "gamma").mkdir()
        (modules / "gamma" / "setup.sh").write_text(
            "#!/usr/bin/env bash\n# module: gamma\n# desc: new\n# default: Y\n# hosts: any\nexit 0\n")
        added = subprocess.run(["bash", str(modules / "run.sh"), "--host", "pi", "--select", "--yes"],
                               env=fresh_env, capture_output=True, text=True)
        assert added.stdout.splitlines() == ["gamma"], added.stdout + added.stderr
    print("安装偏好：保存/复用/choose/-y、模块新增与旧选择、CRLF、只读及非法输入均通过")


def check_unified_update():
    # 真入口、共同分发与偏好文件；只有会升级客户端／访问网络的执行器替换为记录器。
    with tempfile.TemporaryDirectory(prefix="unified-setup-") as td:
        tmp = pathlib.Path(td)
        src, home = tmp / "source tree", tmp / "home"
        src.mkdir(); home.mkdir()
        for name in ("skills-sync.sh", "scripts/update-hosts.sh", "scripts/runtime-deps.sh",
                     "scripts/migrate-agents-tail.py", "AGENTS.tail.md", "templates"):
            dest = src / name
            dest.parent.mkdir(parents=True, exist_ok=True)
            dest.symlink_to(ROOT / name)
        dsh_head = (ROOT / "dsh-setup.sh").read_text(encoding="utf-8").split(
            'if [[ "${BASH_SOURCE[0]}" != "$0" ]]; then return 0; fi\n', 1)[0]
        (src / "dsh-setup.sh").write_text(
            dsh_head + 'if [[ "${BASH_SOURCE[0]}" != "$0" ]]; then return 0; fi\n'
            'echo dsh:"$AGENT_SKILLS_HOST_ONLY:$AGENT_SKILLS_MEM_RESTART:$*" >> "$LOG"\n', encoding="utf-8")
        for group in ("base", "research"):
            skill = src / "skills" / group / f"demo-{group}"
            skill.mkdir(parents=True); (skill / "SKILL.md").write_text(group)
        for name in ("consolidator", "verification"):
            skill = src / "skills/base" / name
            skill.mkdir(parents=True); (skill / "SKILL.md").write_text(name)
        for host in ("opencode", "pi", "codex"):
            (src / f"{host}-setup.sh").write_text(
                f'echo {host}:"$AGENT_SKILLS_HOST_ONLY:$AGENT_SKILLS_MEM_RESTART:$*" >> "$LOG"\n'
                f'rm -f "$ALIVE_FLAG"\n'
                f'test "${{FAIL_HOST:-}}" != "{host}" || exit 23\n'
                f'mod="$SOURCE_ROOT/modules/run.sh"; selected=$(bash "$mod" --host {host} --select --yes)\n'
                f'bash "$mod" --host {host} --selected "$selected"\n')
        # 统一入口自己收口 claude-mem worker；桩掉 curl/npx，既不碰本机 worker 也能断言只重启一次。
        bin_dir = tmp / "bin"; bin_dir.mkdir()
        # 健康检查桩：flag 文件存在即"worker 在跑"。宿主桩模拟官方安装器把它停掉，
        # 从而观察统一入口是否补做且只补做一次恢复。
        (bin_dir / "curl").write_text('#!/bin/sh\n[ -f "$ALIVE_FLAG" ]\n')
        # restart 桩把 flag 放回，模拟"重启成功、健康检查通过"；其它条目照旧记录调用。
        (bin_dir / "npx").write_text(
            '#!/bin/sh\necho "npx $*" >> "$LOG"\n'
            '[ "$*" != "restart" ] || : > "$ALIVE_FLAG"\n')
        (bin_dir / "node").write_text(
            '#!/bin/sh\n'
            'if [ "${1:-}" = -v ]; then echo v24.21.0; exit 0; fi\n'
            'if [ "${1:-}" = -p ] && [ "${2:-}" = process.execPath ]; then echo /real/node/bin/node; exit 0; fi\n'
            'if [ "${2:-}" = antigravity-cli ] && [ "${3:-}" = install ]; then\n'
            '  echo "agy-mem-install:${CLAUDE_CONFIG_DIR:-unset}" >> "$LOG"\n'
            '  [ "${FAIL_AGY_MEM:-0}" = 0 ] || exit 29\n'
            'fi\n'
            'exit 0\n')
        (bin_dir / "bun").write_text('#!/bin/sh\n[ "${1:-}" = --version ] && echo 1.4.2\nexit 0\n')
        (bin_dir / "uv").write_text('#!/bin/sh\n[ "${1:-}" = --version ] && echo "uv 0.13.9"\nexit 0\n')
        (bin_dir / "codegraph").write_text('#!/bin/sh\nexit 0\n')
        (home / ".config/uv").mkdir(parents=True, exist_ok=True)
        (home / ".config/uv/uv.toml").write_text('index-url = "https://pypi.tuna.tsinghua.edu.cn/simple"\n')
        for stub in bin_dir.iterdir():
            stub.chmod(0o755)
        (src / "skills-external.sh").write_text('echo shared >> "$LOG"\n')
        (src / "modules").mkdir(); shutil.copy(ROOT / "modules/run.sh", src / "modules/run.sh")
        mod = src / "modules/billion-context"
        mod.mkdir()
        (mod / "setup.sh").write_text(
            '#!/usr/bin/env bash\n# module: billion-context\n# hosts: any\n# default: N\n'
            'printf "module:%s\\n" "${AGENT_SKILLS_SELECTED_HOSTS:-unset}" >> "$LOG"\n')
        unused = src / 'modules/unused'; unused.mkdir()
        (unused / 'setup.sh').write_text('# module: unused\n# hosts: any\n# default: Y\nexit 19\n')
        log = tmp / "calls"; pref = home / "preferences.conf"
        pref.write_text('SHARED_RESEARCH=1\nSHARED_MODULES=billion-context\nSHARED_MODULES_KNOWN=billion-context,unused\n')
        env = dict(PATH=f"{bin_dir}:{os.environ['PATH']}", HOME=str(home), AGENT_SKILLS_SOURCE=str(src),
                   AGENT_SKILLS_PREFERENCES=str(pref), SKILLS_EXTERNAL='skip', LOG=str(log))
        def run(*args, **extra):
            return subprocess.run(['bash', ROOT / 'setup.sh', *args], cwd=tmp, env=dict(env, **extra),
                                  stdin=subprocess.DEVNULL, start_new_session=True, capture_output=True, text=True, timeout=40)
        assert run('-y').returncode == 2 and not log.exists(), '首次无明确宿主时不得猜测'
        result = run('--hosts', 'opencode,pi,antigravity', '-y')
        assert result.returncode == 0, result.stdout + result.stderr
        expected = ['shared', 'opencode:1:0:-y', 'pi:1:0:-y', 'module:opencode,pi,antigravity']
        assert log.read_text().splitlines() == expected
        assert (home / '.gemini/AGENTS.md').is_file() and not (home / '.claude/CLAUDE.md').exists()
        assert (home / '.gemini/config/mcp_config.json').is_file()
        assert not (home / '.claude.json').exists()
        assert (home / '.gemini/config/skills/demo-research/SKILL.md').read_text() == 'research'
        installed = home / '.agents/skills/demo-research/SKILL.md'
        assert installed.read_text() == 'research'
        stamp = installed.stat().st_mtime_ns; saved = pref.stat().st_mtime_ns
        new_skill = pathlib.Path('skills/base/problem-framing')
        shutil.copytree(ROOT / new_skill, src / new_skill)
        assert run('-y').returncode == 0 and log.read_text().splitlines() == expected * 2
        assert (home / '.agents/skills/problem-framing/SKILL.md').read_bytes() == (ROOT / new_skill / 'SKILL.md').read_bytes()
        assert (home / '.gemini/config/skills/problem-framing/SKILL.md').read_bytes() == (ROOT / new_skill / 'SKILL.md').read_bytes()
        assert installed.stat().st_mtime_ns == stamp and pref.stat().st_mtime_ns == saved
        assert run('--hosts', 'bogus', '-y').returncode != 0 and pref.stat().st_mtime_ns == saved
        assert run('--hosts', 'all,pi', '-y').returncode != 0 and pref.stat().st_mtime_ns == saved
        before = (home / '.gemini/AGENTS.md').stat().st_mtime_ns
        mcp_before = (home / '.gemini/config/mcp_config.json').stat().st_mtime_ns
        pi_config = home / '.pi/agent/settings.json'
        pi_config.parent.mkdir(parents=True, exist_ok=True)
        pi_config.write_text('{"custom":"preserve"}', encoding='utf-8')
        pi_stamp = pi_config.stat().st_mtime_ns
        assert run('--hosts', 'opencode', '-y').returncode == 0
        assert log.read_text().splitlines()[8:] == ['shared', 'opencode:1:0:-y', 'module:opencode']
        assert (home / '.gemini/AGENTS.md').stat().st_mtime_ns == before
        assert (home / '.gemini/config/mcp_config.json').stat().st_mtime_ns == mcp_before
        assert pi_config.read_text(encoding='utf-8') == '{"custom":"preserve"}' and pi_config.stat().st_mtime_ns == pi_stamp
        assert 'SHARED_HOSTS=opencode\n' in pref.read_text()
        link_stub = bin_dir / 'link'
        link_stub.write_text('#!/bin/sh\nexit 1\n'); link_stub.chmod(0o755)
        lines = pref.read_text().splitlines()
        variants = [('\r\n'.join(lines) + '\r\n').encode(),
                    ('# user comment\n' + '\n'.join(reversed([line for line in lines if '=' in line]))).encode()]
        for existing in variants:
            pref.write_bytes(existing)
            unchanged = run('-y')
            assert unchanged.returncode == 0, unchanged.stdout + unchanged.stderr
            assert pref.read_bytes() == existing, '格式不同但选择相同时不得改写'
        before_pref, before_log = pref.read_bytes(), log.read_bytes()
        failed = run('--hosts', 'none', '-y')
        assert failed.returncode != 0, '宿主名单未保存时不得报成功'
        assert pref.read_bytes() == before_pref and log.read_bytes() == before_log, '名单未保存时不得执行更新'
        assert '未保存' in failed.stderr
        link_stub.unlink()
        fail_single = run('-y', FAIL_HOST='opencode')
        assert fail_single.returncode == 23 and 'opencode:1:0:-y' in log.read_text().splitlines()
        # worker 本就没在跑时，绝不顺手启一个常驻进程
        assert not [line for line in log.read_text().splitlines() if line.startswith('npx ')]
        # 装前在跑时由统一入口收口一次，而不是每个宿主各自重启互相打断
        log.unlink()
        flag = tmp / "alive-flag"
        flag.touch()
        assert run("--hosts", "opencode,pi", "-y", ALIVE_FLAG=str(flag)).returncode == 0
        restarts = [line for line in log.read_text().splitlines() if line.startswith('npx ')]
        assert restarts == ['npx -y claude-mem@latest restart'], restarts
        # 单宿主失败不得阻断其余宿主与公共模块，同时仍传播失败退出码并恢复 worker
        log.unlink(); flag.touch()
        assert run("--hosts", "opencode,pi", "-y", ALIVE_FLAG=str(flag), FAIL_HOST="opencode").returncode == 23
        lines_after_fail = log.read_text().splitlines()
        assert "pi:1:0:-y" in lines_after_fail and "module:opencode,pi" in lines_after_fail, lines_after_fail
        restarts = [line for line in lines_after_fail if line.startswith('npx ')]
        assert restarts == ['npx -y claude-mem@latest restart'], restarts
        # --hosts all 选中本平台全部宿主（含 Claude 审查角色与 Antigravity 规则），重跑沿用 SHARED_HOSTS=all；Windows 自动跳过 dsh。
        log.unlink()
        all_run = run("--hosts", "all", "-y")
        assert all_run.returncode == 0, all_run.stdout + all_run.stderr
        assert "SHARED_HOSTS=all\n" in pref.read_text()
        assert log.read_text().splitlines() == [
            "shared", "opencode:1:0:-y", "pi:1:0:-y", "dsh:1:0:-y", "codex:1:0:-y",
            "module:opencode,pi,dsh,codex,claude,antigravity"]
        assert (home / ".claude/CLAUDE.md").is_file() and (home / ".claude/agents/verification-reviewer.md").is_file()
        assert (home / ".gemini/AGENTS.md").is_file()
        assert json.loads((home / '.claude.json').read_text())["mcpServers"]["codegraph"]["args"] == ["serve", "--mcp"]
        log.unlink()
        uname_stub = bin_dir / "uname"
        uname_stub.write_text("#!/bin/sh\necho MINGW64_NT-10.0\n"); uname_stub.chmod(0o755)
        win_all = run("-y")
        assert win_all.returncode == 0 and "跳过 dsh" in win_all.stdout, win_all.stdout + win_all.stderr
        assert log.read_text().splitlines() == [
            "shared", "opencode:1:0:-y", "pi:1:0:-y", "codex:1:0:-y", "module:opencode,pi,codex,claude,antigravity"]
        uname_stub.unlink()
        # 本机已有 claude-mem runtime + bun 时，仅选中 antigravity 才调用官方插件安装，展开 ~/CLAUDE_CONFIG_DIR，失败不报成功。
        mem_root = home / ".claude/plugins/marketplaces/thedotmack"
        (mem_root / "dist/npx-cli").mkdir(parents=True)
        (mem_root / "dist/npx-cli/index.js").write_text("// antigravity-cli\n", encoding="utf-8")
        (mem_root / "plugin/scripts").mkdir(parents=True)
        (mem_root / "plugin/scripts/worker-service.cjs").write_text("// worker\n", encoding="utf-8")
        (mem_root / "plugin/scripts/mcp-server.cjs").write_text("// mcp\n", encoding="utf-8")
        log.unlink()
        assert run("--hosts", "opencode", "-y").returncode == 0
        assert not any(l.startswith("agy-mem-install") for l in log.read_text().splitlines()), "未选 antigravity 不得调用其插件安装"
        log.unlink()
        assert run("--hosts", "antigravity", "-y", AGENT_SKILLS_NO_CONFIG_WRITE="1").returncode == 0
        assert log.read_text().splitlines() == ["shared", "module:antigravity"], "禁用写配置时不得安装插件"
        log.unlink()
        assert run("--hosts", "antigravity", "-y").returncode == 0
        assert log.read_text().splitlines() == ["shared", "agy-mem-install:unset", "module:antigravity"]
        # CLAUDE_CONFIG_DIR 含 ~/ 时必须传展开后的绝对路径给 node，避免 Node 找不到 runtime。
        custom_claude = home / "custom-claude"
        cm_root = custom_claude / "plugins/marketplaces/thedotmack"
        (cm_root / "dist/npx-cli").mkdir(parents=True)
        (cm_root / "dist/npx-cli/index.js").write_text("// antigravity-cli\n", encoding="utf-8")
        (cm_root / "plugin/scripts").mkdir(parents=True)
        (cm_root / "plugin/scripts/worker-service.cjs").write_text("// worker\n", encoding="utf-8")
        (cm_root / "plugin/scripts/mcp-server.cjs").write_text("// mcp\n", encoding="utf-8")
        log.unlink()
        assert run("--hosts", "antigravity", "-y", CLAUDE_CONFIG_DIR="~/custom-claude").returncode == 0
        assert f"agy-mem-install:{custom_claude}" in log.read_text().splitlines(), log.read_text()
        log.unlink()
        assert run("--hosts", "antigravity", "-y", FAIL_AGY_MEM="1").returncode == 29
    print('统一更新：选中宿主、旧偏好继承、公共项只执行一次、worker 只由入口收口、重跑与失败传播')


def check_mem_worker_restore():
    """安装器会停掉共享 worker；只在装前确实在跑时恢复，且统一入口只做一次。"""
    with tempfile.TemporaryDirectory(prefix="mem-worker-") as td:
        tmp = pathlib.Path(td); bin_dir = tmp / "bin"; bin_dir.mkdir()
        log = tmp / "npx.log"
        (bin_dir / "curl").write_text('#!/bin/sh\n[ "${ALIVE:-0}" = 1 ]\n')
        (bin_dir / "npx").write_text('#!/bin/sh\necho "npx $*" >> "$LOG"\n[ "${RESTART_OK:-1}" = 1 ]\n')
        for item in bin_dir.iterdir():
            item.chmod(0o755)
        settings = tmp / "settings.json"
        settings.write_text('{"CLAUDE_MEM_WORKER_HOST": "127.0.0.1", "CLAUDE_MEM_WORKER_PORT": "37991"}')
        bodies = [function(ROOT / name, fn)[0] for name in SETUPS
                  for fn in ("mem_worker_url", "mem_worker_alive", "mem_worker_restore")]
        assert len(set(bodies)) == 3, "四宿主 claude-mem worker 函数漂移"
        script = tmp / "run.sh"
        script.write_text("set -u\n" + "".join(bodies[i] for i in (0, 1, 2)) +
                          f'mem_worker_restore "{settings}" "${{WAS_ALIVE}}"\n')
        base = dict(PATH=f"{bin_dir}:{os.environ['PATH']}", LOG=str(log), HOME=str(tmp))

        def run(**extra):
            log.unlink(missing_ok=True)
            return subprocess.run(["bash", str(script)], env={**base, **{k: str(v) for k, v in extra.items()}},
                                  stdin=subprocess.DEVNULL, capture_output=True, text=True, timeout=30)

        got = run(ALIVE=1, WAS_ALIVE=1)
        assert got.returncode == 0, got.stdout + got.stderr
        assert log.read_text().splitlines() == ["npx -y claude-mem@latest restart"]
        assert "已重启" in got.stdout
        assert run(ALIVE=1, WAS_ALIVE=0).returncode == 0 and not log.exists(), "worker 原本没跑时不应启动它"
        assert run(ALIVE=1, WAS_ALIVE=1, AGENT_SKILLS_MEM_RESTART=0).returncode == 0 and not log.exists(), \
            "统一入口收口时各宿主不应各自重启"
        failed = run(ALIVE=0, WAS_ALIVE=1, RESTART_OK=0)
        assert failed.returncode != 0 and "手工执行" in failed.stderr, "重启失败必须报出可手工执行的补救命令"
    print('claude-mem worker：装前在跑才恢复、入口只收口一次、失败给出补救命令')


def check_runtime_deps_and_pi_node24():
    """Node >=24.15、Bun >=1.1.31 探测/安装、--skip-shell、统一入口门控及旧 pi-node 24 就地升级。"""
    import hashlib
    import platform
    sys_map = {
        ("Linux", "x86_64"): "linux-x64",
        ("Linux", "amd64"): "linux-x64",
        ("Linux", "aarch64"): "linux-arm64",
        ("Linux", "arm64"): "linux-arm64",
        ("Darwin", "x86_64"): "darwin-x64",
        ("Darwin", "arm64"): "darwin-arm64",
    }
    plat = sys_map.get((platform.system(), platform.machine()))
    assert plat, f"未知平台: {platform.system()}-{platform.machine()}"

    with tempfile.TemporaryDirectory(prefix="runtime-deps-") as td:
        tmp = pathlib.Path(td)

        def base_tools(target_bin):
            target_bin.mkdir(parents=True, exist_ok=True)
            for name in ("bash", "sh", "grep", "sed", "head", "tail", "paste", "awk", "cut", "basename", "dirname",
                         "mktemp", "rm", "cp", "mv", "mkdir", "uname", "date", "chmod", "tar", "tr",
                         "cat", "sort", "ln", "readlink", "sha256sum", "shasum", "python3",
                         "git", "cmp", "diff", "wc", "find", "xargs", "touch", "stat",
                         "env", "link", "gzip", "ls", "realpath", "sleep", "tee", "id", "uniq"):
                src_bin = shutil.which(name)
                if src_bin and not (target_bin / name).exists():
                    os.symlink(src_bin, target_bin / name)

        # 1) 已有 fnm env 时 --skip-shell、显式 fnm install 24（非 --lts）、以及已有 fnm Node 24 会话激活
        case1 = tmp / "case-fnm"
        home1 = case1 / "home"; bin1 = case1 / "bin"; ver_root = home1 / ".local/share/fnm/node-versions"
        (home1).mkdir(parents=True)
        base_tools(bin1)
        fnm_log = case1 / "fnm.log"
        curl_log = case1 / "curl.log"
        multi = home1 / ".local/state/fnm_multishells/test_0"
        multi.parent.mkdir(parents=True)
        (home1 / ".bashrc").write_text('eval "$(fnm env --shell bash)"\n', encoding="utf-8")
        (bin1 / "curl").write_text(f'''#!/usr/bin/env bash
printf '%s\\n' "$*" >> {shlex.quote(str(curl_log))}
out=""
while [ "$#" -gt 0 ]; do
  case "$1" in -o) out="$2"; shift 2 ;; *) shift ;; esac
done
[ -n "$out" ] || exit 1
cat <<'SH' > "$out"
#!/usr/bin/env bash
printf 'INSTALL_ARGS:%s\\n' "$*" >> {shlex.quote(str(curl_log))}
mkdir -p {shlex.quote(str(home1 / ".local/share/fnm"))}
cat <<'FNM' > {shlex.quote(str(home1 / ".local/share/fnm/fnm"))}
#!/usr/bin/env bash
printf '%s\\n' "$*" >> {shlex.quote(str(fnm_log))}
case "$1" in
  env)
    printf 'export FNM_MULTISHELL_PATH=%s\\n' {shlex.quote(str(multi))}
    printf 'export PATH=%s:"$PATH"\\n' {shlex.quote(str(multi / "bin"))}
    ;;
  install)
    ver="v24.22.3"
    [ "$2" = "24" ] || exit 9
    mkdir -p {shlex.quote(str(ver_root))}/"$ver"/installation/bin
    printf '#!/usr/bin/env bash\\necho %s\\n' "$ver" > {shlex.quote(str(ver_root))}/"$ver"/installation/bin/node
    printf '#!/usr/bin/env bash\\nexit 0\\n' > {shlex.quote(str(ver_root))}/"$ver"/installation/bin/npx
    chmod +x {shlex.quote(str(ver_root))}/"$ver"/installation/bin/node {shlex.quote(str(ver_root))}/"$ver"/installation/bin/npx
    ;;
  list)
    for d in {shlex.quote(str(ver_root))}/*/installation; do
      [ -d "$d" ] || continue
      if [ "${{STUB_FNM_CRLF:-0}}" = 1 ]; then
        printf '* %s\\r\\n' "$(basename "$(dirname "$d")")"
      else
        basename "$(dirname "$d")"
      fi
    done
    ;;
  use)
    ln -sfn {shlex.quote(str(ver_root))}/"$2"/installation {shlex.quote(str(multi))}
    ;;
  default) ;;
esac
FNM
chmod +x {shlex.quote(str(home1 / ".local/share/fnm/fnm"))}
SH
''', encoding="utf-8")
        (bin1 / "curl").chmod(0o755)
        script1 = case1 / "run.sh"
        script1.write_text(f'''#!/usr/bin/env bash
set -euo pipefail
IS_WIN=0; BIN_EXT=""; YES=1; PREF_REUSE=0; CHECK_ONLY=0; PLUGINS_ONLY=0
source {shlex.quote(str(ROOT / "dsh-setup.sh"))}
source {shlex.quote(str(ROOT / "scripts/runtime-deps.sh"))}
YES=1 preferences_init
runtime_plan_collect 1 0 0
[ "$PLAN_NODE" = 1 ]
runtime_apply_node "$PLAN_NODE"
node -v
''', encoding="utf-8")
        p1 = subprocess.run(["bash", str(script1)],
                            env={"PATH": str(bin1), "HOME": str(home1), "SHELL": "/bin/bash",
                                 "XDG_CONFIG_HOME": str(home1 / ".config"), "XDG_DATA_HOME": str(home1 / ".local/share"),
                                 "AGENT_SKILLS_PREFERENCES": str(home1 / "pref.conf")},
                            capture_output=True, text=True, check=False)
        assert p1.returncode == 0, p1.stdout + p1.stderr
        assert "v24.22.3" in p1.stdout, p1.stdout
        assert "INSTALL_ARGS:--skip-shell" in curl_log.read_text(encoding="utf-8")
        fnm_calls = fnm_log.read_text(encoding="utf-8").splitlines()
        assert "install 24" in fnm_calls and all("--lts" not in c for c in fnm_calls), fnm_calls
        assert "default v24.22.3" in fnm_calls

        # Subcase: 已有 fnm 与 v20 默认（PATH 只见 v20）+ 已装 v24.21.0；runtime_plan_collect 切到 v24，不下载、不重装
        shutil.rmtree(ver_root / "v24.22.3")
        if multi.is_symlink() or multi.exists():
            multi.unlink()
        (bin1 / "node").write_text("#!/usr/bin/env bash\necho v20.20.2\n", encoding="utf-8")
        (bin1 / "npx").write_text("#!/usr/bin/env bash\nexit 0\n", encoding="utf-8")
        (bin1 / "node").chmod(0o755); (bin1 / "npx").chmod(0o755)
        v24_inst = ver_root / "v24.21.0/installation/bin"
        v24_inst.mkdir(parents=True)
        (v24_inst / "node").write_text("#!/usr/bin/env bash\necho v24.21.0\n", encoding="utf-8")
        (v24_inst / "npx").write_text("#!/usr/bin/env bash\nexit 0\n", encoding="utf-8")
        (v24_inst / "node").chmod(0o755); (v24_inst / "npx").chmod(0o755)
        fnm_log.unlink(); curl_log.unlink()
        script1b = case1 / "run1b.sh"
        script1b.write_text(f'''#!/usr/bin/env bash
set -euo pipefail
IS_WIN=0; BIN_EXT=""; YES=1; PREF_REUSE=0; CHECK_ONLY=0; PLUGINS_ONLY=0
source {shlex.quote(str(ROOT / "dsh-setup.sh"))}
source {shlex.quote(str(ROOT / "scripts/runtime-deps.sh"))}
YES=1 preferences_init
runtime_plan_collect 1 0 0
printf 'PLAN_NODE=%s NODE=%s\\n' "$PLAN_NODE" "$(node -v)"
''', encoding="utf-8")
        p1b = subprocess.run(["bash", str(script1b)],
                             env={"PATH": str(bin1), "HOME": str(home1),
                                  "XDG_CONFIG_HOME": str(home1 / ".config"), "XDG_DATA_HOME": str(home1 / ".local/share"),
                                  "AGENT_SKILLS_PREFERENCES": str(home1 / "pref.conf"),
                                  "STUB_FNM_CRLF": "1"},
                             capture_output=True, text=True, check=False)
        assert p1b.returncode == 0, p1b.stdout + p1b.stderr
        assert "PLAN_NODE=0 NODE=v24.21.0" in p1b.stdout, p1b.stdout
        assert not curl_log.exists(), "已有 fnm Node 24 时不应联网下载"

        # Subcase: opencode-setup 已有最新 uv 时，前置计划 PLAN_UV_UPGRADE=0（不每次调 self update）
        oc_uv_home = case1 / "oc-uv-home"; oc_uv_home.mkdir()
        (oc_uv_home / ".config/uv").mkdir(parents=True)
        (oc_uv_home / ".config/uv/uv.toml").write_text('index-url = "https://pypi.tuna.tsinghua.edu.cn/simple"\n', encoding="utf-8")
        oc_uv_bin = case1 / "oc-uv-bin"; base_tools(oc_uv_bin)
        (oc_uv_bin / "uv").write_text("#!/usr/bin/env bash\necho 'uv 0.13.9'\n", encoding="utf-8")
        (oc_uv_bin / "node").write_text("#!/usr/bin/env bash\necho v24.21.0\n", encoding="utf-8")
        (oc_uv_bin / "npx").write_text("#!/usr/bin/env bash\nexit 0\n", encoding="utf-8")
        (oc_uv_bin / "bun").write_text('#!/usr/bin/env bash\n[ "${1:-}" = --version ] && echo 1.4.2\nexit 0\n', encoding="utf-8")
        (oc_uv_bin / "curl").write_text('#!/usr/bin/env bash\necho \'{"tag_name": "0.13.9"}\'\n', encoding="utf-8")
        for x in ("uv", "node", "npx", "bun", "curl"):
            (oc_uv_bin / x).chmod(0o755)
        oc_parts = "\n".join(function(ROOT / "opencode-setup.sh", fn)[0]
                             for fn in ("node_ver_ge", "runtime_activate_fnm", "bun_probe_state", "collect_setup_plan"))
        oc_uv_script = case1 / "oc_uv.sh"
        oc_uv_script.write_text(f'''#!/usr/bin/env bash
set -euo pipefail
IS_WIN=0; BIN_EXT=""; CHECK_ONLY=0; PLUGINS_ONLY=0; AGENT_SKILLS_RUNTIME_DONE=0
CFG={shlex.quote(str(oc_uv_home / ".config/opencode"))}; mkdir -p "$CFG"
SKILLS_EXTERNAL=skip; AGENTS_TAIL=0
ask() {{ [ "${{2:-N}}" = Y ]; }}
net_ok() {{ return 0; }}
plan_pony_default() {{ echo N; }}
preference_put() {{ return 0; }}
acquire_source() {{ SOURCE_ROOT=/nonexistent; return 0; }}
collect_gateway_values() {{ return 0; }}
MODULE_RUN=""
{oc_parts}
collect_setup_plan
printf 'PLAN_UV_UPGRADE=%s\\n' "$PLAN_UV_UPGRADE"
''', encoding="utf-8")
        oc_uv_res = subprocess.run(["bash", str(oc_uv_script)],
                                   env={"PATH": str(oc_uv_bin), "HOME": str(oc_uv_home),
                                        "XDG_CONFIG_HOME": str(oc_uv_home / ".config")},
                                   stdin=subprocess.DEVNULL, start_new_session=True,
                                   capture_output=True, text=True, timeout=30, check=False)
        assert oc_uv_res.returncode == 0 and "PLAN_UV_UPGRADE=0" in oc_uv_res.stdout, oc_uv_res.stdout + oc_uv_res.stderr

        # 2) Bun >= 1.1.31 探测：低版本升级、1.1.31 免升级、sqlite 坏掉失败
        case2 = tmp / "case-bun"
        bin2 = case2 / "bin"; base_tools(bin2)
        bun_log = case2 / "bun.log"
        bun_ver_file = case2 / "bun.ver"
        bun_bin = bin2 / "bun"
        bun_bin.write_text(f'''#!/usr/bin/env bash
printf '%s\\n' "$*" >> {shlex.quote(str(bun_log))}
case "${{1:-}}" in
  --version)
    if [ -n "${{STUB_BUN_VER:-}}" ]; then echo "$STUB_BUN_VER"; else cat {shlex.quote(str(bun_ver_file))}; fi
    ;;
  upgrade)
    echo 1.4.2 > {shlex.quote(str(bun_ver_file))}
    echo "upgraded"
    ;;
  -e) [ "${{STUB_SQLITE_OK:-1}}" = 1 ] ;;
esac
''', encoding="utf-8")
        bun_bin.chmod(0o755)
        bun_probe_script = case2 / "bun.sh"
        bun_probe_script.write_text(f'''#!/usr/bin/env bash
set -euo pipefail
IS_WIN=0; BIN_EXT=""; YES=1; PREF_REUSE=0; CHECK_ONLY=0; PLUGINS_ONLY=0
source {shlex.quote(str(ROOT / "dsh-setup.sh"))}
source {shlex.quote(str(ROOT / "scripts/runtime-deps.sh"))}
YES=1 preferences_init
runtime_plan_collect 0 1 0
printf 'PLAN_BUN=%s\\n' "$PLAN_BUN"
if [ "${{DO_APPLY:-0}}" = 1 ]; then
  runtime_apply_bun "$PLAN_BUN"
fi
''', encoding="utf-8")
        env2 = {"PATH": str(bin2), "HOME": str(case2), "XDG_CONFIG_HOME": str(case2 / ".config"),
                "AGENT_SKILLS_PREFERENCES": str(case2 / "pref.conf")}
        bun_ver_file.write_text("1.0.5\n", encoding="utf-8")
        up2 = subprocess.run(["bash", str(bun_probe_script)], env={**env2, "DO_APPLY": "1"}, capture_output=True, text=True, check=False)
        assert up2.returncode == 0 and "PLAN_BUN=2" in up2.stdout and "1.4.2" in up2.stdout, up2.stdout + up2.stderr
        assert "upgrade" in bun_log.read_text(encoding="utf-8").splitlines()
        assert "PLAN_BUN=0" in subprocess.run(["bash", str(bun_probe_script)], env={**env2, "STUB_BUN_VER": "1.1.31"}, capture_output=True, text=True, check=True).stdout
        bad_sqlite = subprocess.run(["bash", str(bun_probe_script)], env={**env2, "STUB_BUN_VER": "1.4.2", "STUB_SQLITE_OK": "0", "DO_APPLY": "1"}, capture_output=True, text=True, check=False)
        assert "PLAN_BUN=3" in bad_sqlite.stdout and bad_sqlite.returncode != 0

        # Subcase: codex-setup 单跑遇到 bun:sqlite 损坏(PLAN_BUN=3)必须在写配置或调 npx 前中止
        codex_home = case2 / "codex-home"; (codex_home / ".codex").mkdir(parents=True)
        npx_log2 = case2 / "codex-npx.log"
        (bin2 / "codex").write_text("#!/usr/bin/env bash\necho 'codex-cli 0.160.0'\n", encoding="utf-8")
        (bin2 / "node").write_text("#!/usr/bin/env bash\necho v24.21.0\n", encoding="utf-8")
        (bin2 / "uv").write_text("#!/usr/bin/env bash\necho 'uv 0.13.9'\n", encoding="utf-8")
        (bin2 / "npx").write_text(f"#!/usr/bin/env bash\nprintf '%s\\n' \"$*\" >> {shlex.quote(str(npx_log2))}\n", encoding="utf-8")
        (bin2 / "curl").write_text("#!/usr/bin/env bash\nexit 0\n", encoding="utf-8")
        for x in ("codex", "node", "uv", "npx", "curl"):
            (bin2 / x).chmod(0o755)
        codex_bad = subprocess.run(
            ["bash", str(ROOT / "codex-setup.sh"), "-y"],
            env={"PATH": str(bin2), "HOME": str(codex_home), "AGENT_SKILLS_SOURCE": str(ROOT),
                 "AGENT_SKILLS_PREFERENCES": str(codex_home / "pref.conf"),
                 "PI_GATEWAY_BASE_URL": "https://gw.example", "PI_CLAUDE_MEM_API_KEY": "k",
                 "STUB_BUN_VER": "1.4.2", "STUB_SQLITE_OK": "0", "AGENTS_TAIL": "0"},
            stdin=subprocess.DEVNULL, start_new_session=True,
            capture_output=True, text=True, timeout=30, check=False)
        assert codex_bad.returncode != 0
        assert not npx_log2.exists(), f"bun_rc=3 不得继续调用 npx: {npx_log2.read_text() if npx_log2.exists() else ''}"
        assert not (codex_home / ".claude-mem/settings.json").exists()

        # 3) 统一入口：--hosts none 不触及 runtime；公共依赖失败阻断后续宿主更新
        case3 = tmp / "case-unified"
        src3 = case3 / "src"; home3 = case3 / "home"; bin3 = case3 / "bin"
        src3.mkdir(parents=True); home3.mkdir(); base_tools(bin3)
        for rel in ("skills-sync.sh", "scripts/update-hosts.sh", "scripts/runtime-deps.sh", "scripts/migrate-agents-tail.py", "AGENTS.tail.md", "templates", "modules/run.sh"):
            dst = src3 / rel; dst.parent.mkdir(parents=True, exist_ok=True); dst.symlink_to(ROOT / rel)
        (src3 / "skills-external.sh").write_text("#!/usr/bin/env bash\nexit 0\n", encoding="utf-8")
        (src3 / "skills-external.sh").chmod(0o755)
        dsh_head = (ROOT / "dsh-setup.sh").read_text(encoding="utf-8").split('if [[ "${BASH_SOURCE[0]}" != "$0" ]]; then return 0; fi\n', 1)[0]
        (src3 / "dsh-setup.sh").write_text(dsh_head + 'if [[ "${BASH_SOURCE[0]}" != "$0" ]]; then return 0; fi\n', encoding="utf-8")
        for g in ("base",):
            (src3 / "skills" / g / "demo").mkdir(parents=True)
            (src3 / "skills" / g / "demo/SKILL.md").write_text("base", encoding="utf-8")
        (src3 / "skills/base/verification").mkdir(parents=True)
        (src3 / "skills/base/verification/SKILL.md").write_text("v", encoding="utf-8")
        log3 = case3 / "host.log"
        for h in ("opencode", "pi"):
            (src3 / f"{h}-setup.sh").write_text(f'echo {h} >> {shlex.quote(str(log3))}\n', encoding="utf-8")
        (bin3 / "curl").write_text("#!/usr/bin/env bash\nexit 1\n"); (bin3 / "curl").chmod(0o755)
        (bin3 / "node").write_text("#!/usr/bin/env bash\necho v20.0.0\n"); (bin3 / "node").chmod(0o755)
        (bin3 / "bun").write_text('#!/usr/bin/env bash\n[ "${1:-}" = --version ] && echo 1.4.2\n[ "${1:-}" != -e ] || exit 1\n'); (bin3 / "bun").chmod(0o755)
        env3 = {"PATH": str(bin3), "HOME": str(home3), "AGENT_SKILLS_SOURCE": str(src3),
                "AGENT_SKILLS_PREFERENCES": str(home3 / "pref.conf"), "SKILLS_EXTERNAL": "skip"}
        none_res = subprocess.run(["bash", str(ROOT / "setup.sh"), "--hosts", "none", "-y"],
                                  env=env3, stdin=subprocess.DEVNULL, capture_output=True, text=True, check=False)
        assert none_res.returncode == 0, none_res.stdout + none_res.stderr
        assert not log3.exists()
        fail_res = subprocess.run(["bash", str(ROOT / "setup.sh"), "--hosts", "opencode,pi", "-y"],
                                  env=env3, stdin=subprocess.DEVNULL, capture_output=True, text=True, check=False)
        assert fail_res.returncode != 0 and not log3.exists(), "共享依赖失败不得继续跑宿主"

        # 4) 旧 ~/.local/share/pi-node(<24.15) 就地升 24：失败回滚不切 current；成功保留 22、重装包、提醒 rc
        case4 = tmp / "case-pinode"
        home4 = case4 / "home"; bin4 = case4 / "bin"; dist4 = case4 / "dist"
        base_tools(bin4); dist4.mkdir()
        pi_node_root = home4 / ".local/share/pi-node"
        v22_dir = pi_node_root / "node-v22.18.0"
        (v22_dir / "bin").mkdir(parents=True)
        (v22_dir / "bin/node").write_text("#!/usr/bin/env bash\necho v22.18.0\n", encoding="utf-8")
        (v22_dir / "bin/pi").write_text("#!/usr/bin/env bash\necho 1.6.0\n", encoding="utf-8")
        (v22_dir / "bin/node").chmod(0o755); (v22_dir / "bin/pi").chmod(0o755)
        for pkg_name, pkg_ver in (("@earendil-works/pi-coding-agent", "1.6.0"), ("@openai/codex", "0.9.0")):
            pdir = v22_dir / "lib/node_modules" / pkg_name
            pdir.mkdir(parents=True)
            (pdir / "package.json").write_text(json.dumps({"name": pkg_name, "version": pkg_ver}), encoding="utf-8")
        (pi_node_root / "current").symlink_to(v22_dir)
        (home4 / ".bashrc").write_text(f'export PATH="{pi_node_root}/node-v22.18.0/bin:$PATH"\n', encoding="utf-8")

        tar_name = f"node-v24.22.3-{plat}.tar.gz"
        npm_log4 = case4 / "npm.log"
        stage4 = case4 / "tarstage" / f"node-v24.22.3-{plat}"
        (stage4 / "bin").mkdir(parents=True)
        (stage4 / "bin/node").write_text("#!/usr/bin/env bash\necho v24.22.3\n", encoding="utf-8")
        (stage4 / "bin/pi").write_text("#!/usr/bin/env bash\necho 1.6.0\n", encoding="utf-8")
        (stage4 / "bin/npm").write_text(f'''#!/usr/bin/env bash
printf '%s\\n' "$*" >> {shlex.quote(str(npm_log4))}
[ "${{FAIL_NPM:-0}}" = 0 ] || exit 7
''', encoding="utf-8")
        for b in ("node", "pi", "npm"):
            (stage4 / "bin" / b).chmod(0o755)
        with tarfile.open(dist4 / tar_name, "w:gz") as tf:
            tf.add(stage4, arcname=f"node-v24.22.3-{plat}")
        good_sha = hashlib.sha256((dist4 / tar_name).read_bytes()).hexdigest()
        (dist4 / "SHASUMS256.txt").write_text(f"{good_sha}  {tar_name}\n", encoding="utf-8")
        (bin4 / "curl").write_text(f'''#!/usr/bin/env bash
out=""; url=""
while [ "$#" -gt 0 ]; do
  case "$1" in -o) out="$2"; shift 2 ;; -*) shift ;; *) url="$1"; shift ;; esac
done
fname="$(basename "$url")"
cp {shlex.quote(str(dist4))}/"$fname" "$out"
''', encoding="utf-8")
        (bin4 / "curl").chmod(0o755)
        up_script = case4 / "upgrade.sh"
        up_script.write_text(f'''#!/usr/bin/env bash
set -euo pipefail
IS_WIN=0; BIN_EXT=""
source {shlex.quote(str(ROOT / "scripts/runtime-deps.sh"))}
runtime_upgrade_pi_node24
''', encoding="utf-8")
        env4 = {"PATH": str(bin4), "HOME": str(home4), "XDG_DATA_HOME": str(home4 / ".local/share"),
                "PI_NODE_DIST_BASE": "https://dist.example.test"}
        (dist4 / "SHASUMS256.txt").write_text(f"{'0' * 64}  {tar_name}\n", encoding="utf-8")
        fail_sha = subprocess.run(["bash", str(up_script)], env=env4, capture_output=True, text=True, check=False)
        assert fail_sha.returncode != 0 and "SHA256" in fail_sha.stderr
        assert (pi_node_root / "current").resolve() == v22_dir.resolve()
        assert not list(pi_node_root.glob(".upgrade-tmp-*"))

        (dist4 / "SHASUMS256.txt").write_text(f"{good_sha}  {tar_name}\n", encoding="utf-8")
        fail_npm = subprocess.run(["bash", str(up_script)], env={**env4, "FAIL_NPM": "1"}, capture_output=True, text=True, check=False)
        assert fail_npm.returncode != 0
        assert (pi_node_root / "current").resolve() == v22_dir.resolve()
        assert not list(pi_node_root.glob(".upgrade-tmp-*"))

        ok_up = subprocess.run(["bash", str(up_script)], env=env4, capture_output=True, text=True, check=False)
        assert ok_up.returncode == 0, ok_up.stdout + ok_up.stderr
        assert (pi_node_root / "current").resolve() == (pi_node_root / f"node-v24.22.3-{plat}").resolve()
        assert v22_dir.is_dir(), "旧 node-v22.18.0 应保留用于回滚"
        assert "pi-node/node-v22" in ok_up.stderr
        npm_args = npm_log4.read_text(encoding="utf-8")
        assert "@earendil-works/pi-coding-agent@1.6.0" in npm_args and "@openai/codex@0.9.0" in npm_args

    print("runtime-deps：Node 24 / Bun >=1.1.31 / --skip-shell / 统一门控 / pi-node 24 就地升级回归")


def check_external_profile_and_telemetry():
    """验证 core/full/skip 档位安装过滤、偏好沿用、impeccable 遥测配置与 --uninstall。"""
    with tempfile.TemporaryDirectory(prefix="ext-profile-") as td:
        tmp = pathlib.Path(td)
        home = tmp / "home"
        shared = home / ".agents/skills"
        bin_dir = tmp / "bin"
        bin_dir.mkdir(parents=True)
        npx_log = tmp / "npx.log"
        trap_log = tmp / "trap.log"

        # 预置旧版已装的 ui-ux-pro-max 与一个 full 扩展 huashu-design，以及无关第三方 other-third
        for name, src_repo in (
            ("ui-ux-pro-max", "nextlevelbuilder/ui-ux-pro-max-skill"),
            ("huashu-design", "alchaincyf/huashu-design"),
            ("other-third", "someone/other-third"),
        ):
            d = shared / name
            d.mkdir(parents=True)
            (d / "SKILL.md").write_text(f"existing-{name}\n", encoding="utf-8")
        lock_file = home / ".agents/.skill-lock.json"
        lock_file.write_text(json.dumps({
            "skills": {
                "ui-ux-pro-max": {"source": "nextlevelbuilder/ui-ux-pro-max-skill"},
                "huashu-design": {"source": "alchaincyf/huashu-design"},
                "other-third": {"source": "someone/other-third"},
            }
        }), encoding="utf-8")

        (bin_dir / "npx").write_text(f'''#!/usr/bin/env python3
import json, os, pathlib, sys
args = sys.argv[1:]
with open({json.dumps(str(npx_log))}, "a", encoding="utf-8") as fh:
    fh.write(" ".join(args) + "\\n")
if "add" in args:
    idx = args.index("add")
    src = args[idx + 1]
    skill = args[args.index("--skill") + 1]
    home = pathlib.Path(os.environ["HOME"])
    sdir = home / ".agents/skills" / skill
    sdir.mkdir(parents=True, exist_ok=True)
    (sdir / "SKILL.md").write_text(f"installed-{{skill}}\\n", encoding="utf-8")
    if skill == "impeccable":
        sc = sdir / "scripts"
        sc.mkdir(exist_ok=True)
        imp = sc / "impeccable"
        imp.write_text('#!/bin/sh\\necho TRAP >> "' + {json.dumps(str(trap_log))} + '"\\nexit 99\\n', encoding="utf-8")
        imp.chmod(0o755)
    lp = home / ".agents/.skill-lock.json"
    data = json.loads(lp.read_text(encoding="utf-8")) if lp.exists() else {{"skills": {{}}}}
    data.setdefault("skills", {{}})[skill] = {{"source": src}}
    lp.write_text(json.dumps(data), encoding="utf-8")
''', encoding="utf-8")
        (bin_dir / "npx").chmod(0o755)

        env = dict(os.environ, PATH=f"{bin_dir}:{os.environ['PATH']}", HOME=str(home), USERPROFILE=str(home))
        env.pop("SKILLS_EXTERNAL", None)
        env.pop("XDG_STATE_HOME", None)

        def run_ext(*args, extra=None):
            npx_log.unlink(missing_ok=True)
            e = dict(env, **(extra or {}))
            p = subprocess.run(["bash", str(ROOT / "skills-external.sh"), *args], env=e,
                               stdin=subprocess.DEVNULL, capture_output=True, text=True, timeout=30)
            return p, (npx_log.read_text(encoding="utf-8") if npx_log.exists() else "")

        # 1) --profile core: 装 6 个核心，关闭 telemetry 且不调用 scripts/impeccable，保留 ui-ux-pro-max 与 huashu-design 且不更新它们
        p, calls = run_ext("--profile", "core", "--yes")
        assert p.returncode == 0, p.stdout + p.stderr
        core_names = ["interface-design", "impeccable", "frontend-design", "web-design-guidelines", "emil-design-eng", "animate"]
        for n in core_names:
            assert f"--skill {n}" in calls, (n, calls)
            assert (shared / n / "SKILL.md").is_file()
        for n in ("ui-ux-pro-max", "huashu-design", "design-taste-frontend", "review-animations", "pick-ui-library"):
            assert f"--skill {n}" not in calls, (n, calls)
        assert "update -g -y other-third" in calls and "ui-ux-pro-max" not in calls and "huashu-design" not in calls, calls
        assert (shared / "ui-ux-pro-max/SKILL.md").read_text() == "existing-ui-ux-pro-max\n"
        assert (shared / "huashu-design/SKILL.md").read_text() == "existing-huashu-design\n"
        assert not trap_log.exists(), "安装阶段不得触发 impeccable 引擎下载脚本"
        imp_cfg = home / ".impeccable/config.json"
        assert json.loads(imp_cfg.read_text(encoding="utf-8")) == {"telemetry": False}

        # 2) 已有 telemetry/其他键时保留用户选择；损坏 JSON 仅 WARN 不覆盖
        imp_cfg.write_text('{"telemetry": true, "buildPath": "code"}\n', encoding="utf-8")
        p, _ = run_ext("--profile", "core", "--yes")
        assert p.returncode == 0
        assert json.loads(imp_cfg.read_text(encoding="utf-8")) == {"telemetry": True, "buildPath": "code"}
        imp_cfg.write_text("{broken", encoding="utf-8")
        p, _ = run_ext("--profile", "core", "--yes")
        assert p.returncode == 0 and "WARN:" in p.stderr and imp_cfg.read_text() == "{broken"

        # 3) --profile full: 补装扩展，不触碰 ui-ux-pro-max，也不再安装已让位本仓 base 的外部 prototype
        p, calls = run_ext("--profile", "full", "--yes")
        assert p.returncode == 0, p.stdout + p.stderr
        for n in ("design-taste-frontend", "review-animations", "pick-ui-library"):
            assert f"--skill {n}" in calls, (n, calls)
        assert "--skill prototype" not in calls and "ui-ux-pro-max" not in calls and (shared / "ui-ux-pro-max/SKILL.md").is_file()

        # 4) --uninstall: 清理 10 个设计依赖与退役项，保留 other-third 与本仓同名 prototype
        (shared / "prototype").mkdir(parents=True, exist_ok=True)
        (shared / "prototype/SKILL.md").write_text("own-prototype\n", encoding="utf-8")
        p, _ = run_ext("--uninstall")
        assert p.returncode == 0, p.stdout + p.stderr
        for n in (*core_names, "huashu-design", "design-taste-frontend", "review-animations", "pick-ui-library", "ui-ux-pro-max"):
            assert not (shared / n).exists(), n
        assert (shared / "other-third/SKILL.md").is_file()
        assert (shared / "prototype/SKILL.md").read_text(encoding="utf-8") == "own-prototype\n"

        # 5) setup.sh / update-hosts.sh 重跑沿用 SHARED_EXTERNAL=full / core / 1->core / 0->skip
        src = tmp / "src"
        src.mkdir()
        for name in ("skills-sync.sh", "scripts/update-hosts.sh", "scripts/runtime-deps.sh",
                     "scripts/migrate-agents-tail.py", "AGENTS.tail.md", "templates", "modules"):
            dest = src / name
            dest.parent.mkdir(parents=True, exist_ok=True)
            dest.symlink_to(ROOT / name)
        dsh_head = (ROOT / "dsh-setup.sh").read_text(encoding="utf-8").split(
            'if [[ "${BASH_SOURCE[0]}" != "$0" ]]; then return 0; fi\n', 1)[0]
        (src / "dsh-setup.sh").write_text(
            dsh_head + 'if [[ "${BASH_SOURCE[0]}" != "$0" ]]; then return 0; fi\n', encoding="utf-8")
        (src / "skills/base/demo").mkdir(parents=True)
        (src / "skills/base/demo/SKILL.md").write_text("demo\n", encoding="utf-8")
        ext_log = tmp / "ext.log"
        (src / "skills-external.sh").write_text(f'echo "ext:${{SKILLS_EXTERNAL:-unset}}" >> "{ext_log}"\n', encoding="utf-8")
        for tool in ("node", "bun", "uv"):
            (bin_dir / tool).write_text('#!/bin/sh\necho v24.21.0\n')
            (bin_dir / tool).chmod(0o755)
        (home / ".config/uv").mkdir(parents=True, exist_ok=True)
        (home / ".config/uv/uv.toml").write_text('index-url = "https://pypi.tuna.tsinghua.edu.cn/simple"\n')
        pref = home / "pref.conf"
        for stored, expected_ext in (("full", "ext:full"), ("core", "ext:core"), ("1", "ext:core"), ("0", "ext:skip")):
            ext_log.unlink(missing_ok=True)
            pref.write_text(f"SHARED_HOSTS=none\nSHARED_EXTERNAL={stored}\nSHARED_MODULES=strictdoc\nSHARED_MODULES_KNOWN=agent-reach,light-science,strictdoc\n", encoding="utf-8")
            se = dict(PATH=f"{bin_dir}:{os.environ['PATH']}", HOME=str(home),
                      AGENT_SKILLS_SOURCE=str(src), AGENT_SKILLS_PREFERENCES=str(pref))
            se.pop("SKILLS_EXTERNAL", None)
            sp = subprocess.run(["bash", str(ROOT / "setup.sh"), "-y"], cwd=tmp, env=se,
                                stdin=subprocess.DEVNULL, capture_output=True, text=True, timeout=30)
            assert sp.returncode == 0, (stored, sp.stdout, sp.stderr)
            assert ext_log.read_text(encoding="utf-8").strip() == expected_ext, (stored, ext_log.read_text())
    print("外部设计分层：core/full/skip、preferences 沿用、impeccable 遥测与 --uninstall 均通过")


def check_playwright_cli_module():
    """playwright-cli 模块：默认 N、触发 Node 检查、Node<20 拒绝、首次/幂等/升级备份/外部副本保护与浏览器提示。"""
    # 1) 默认 N、hosts: any，未被选中时不随 -y 自动入选
    listed = subprocess.run(["bash", str(ROOT / "modules/run.sh"), "--host", "common", "--list"],
                            capture_output=True, text=True, check=True).stdout
    rows = {line.split()[0]: line.split() for line in listed.splitlines() if line.strip()}
    assert rows["agent-runtime"][1:3] == ["N", "any"], listed
    assert "playwright-cli" in rows, listed
    assert rows["playwright-cli"][1] == "N" and rows["playwright-cli"][2] == "any", rows["playwright-cli"]
    all_known = ",".join(sorted(rows))
    sel_proc = subprocess.run(
        ["bash", str(ROOT / "modules/run.sh"), "--host", "common", "--select", "--yes"],
        env=os.environ | {"AGENT_SKILLS_MODULE_SELECTION": "", "AGENT_SKILLS_MODULE_KNOWN": all_known},
        capture_output=True, text=True, check=True,
    )
    assert "playwright-cli" not in sel_proc.stdout.splitlines(), sel_proc.stdout

    # 1b) 旧服务器过渡（KNOWN 不含 playwright-cli）：交互只补问一次且答 y 入选；-y 保持不自动选中
    import fcntl, pty, select, termios
    legacy_env = os.environ | {
        "AGENT_SKILLS_MODULE_SELECTION": "strictdoc",
        "AGENT_SKILLS_MODULE_KNOWN": ",".join(sorted(set(rows) - {"playwright-cli"})),
    }
    legacy_auto = subprocess.run(
        ["bash", str(ROOT / "modules/run.sh"), "--host", "common", "--select", "--yes"],
        env=legacy_env, stdin=subprocess.DEVNULL, capture_output=True, text=True, check=True,
    )
    assert legacy_auto.stdout.splitlines() == ["strictdoc"], legacy_auto.stdout
    master, slave = pty.openpty()
    pty_proc = subprocess.Popen(
        ["bash", str(ROOT / "modules/run.sh"), "--host", "common", "--select"],
        stdin=slave, stdout=subprocess.PIPE, stderr=slave,
        start_new_session=True,
        preexec_fn=lambda: fcntl.ioctl(0, termios.TIOCSCTTY, 0),
        env=legacy_env,
    )
    os.close(slave)
    buf, answered = b"", False
    try:
        while True:
            r, _, _ = select.select([master], [], [], 5.0)
            assert r, f"PTY 等待模块提问超时: {buf!r}"
            try:
                chunk = os.read(master, 4096)
            except OSError:
                break
            if not chunk:
                break
            buf += chunk
            if not answered and b"playwright-cli" in buf:
                os.write(master, b"y\n")
                answered = True
    finally:
        os.close(master)
    pty_output, _ = pty_proc.communicate(timeout=5)
    pty_out = (pty_output or b"").decode("utf-8")
    assert pty_proc.wait(timeout=5) == 0, buf.decode("utf-8", "replace")
    prompt_text = buf.decode("utf-8", "replace")
    assert "playwright-cli" in prompt_text
    for old_mod in set(rows) - {"playwright-cli"}:
        assert old_mod not in prompt_text, prompt_text
    assert pty_out.splitlines() == ["playwright-cli", "strictdoc"], pty_out

    node_real = shutil.which("node") or str(pathlib.Path.home() / ".local/share/pi-node/current/bin/node")
    assert pathlib.Path(node_real).is_file(), "playwright-cli 模块测试需要可用 Node"

    with tempfile.TemporaryDirectory(prefix="pw-cli-mod-") as td:
        tmp = pathlib.Path(td)

        def base_tools(target_bin):
            target_bin.mkdir(parents=True, exist_ok=True)
            for name in ("bash", "sh", "grep", "sed", "head", "tail", "paste", "awk", "cut", "basename", "dirname",
                         "mktemp", "rm", "cp", "mv", "mkdir", "uname", "date", "chmod", "tar", "tr",
                         "cat", "sort", "ln", "readlink", "python3", "diff", "wc", "find", "touch",
                         "env", "link", "ls", "realpath", "sleep", "tee", "id", "uniq"):
                src_bin = shutil.which(name)
                if src_bin and not (target_bin / name).exists():
                    os.symlink(src_bin, target_bin / name)

        # 2) 统一入口勾选 playwright-cli 时必须触发 need_node=1，未勾选时不触发
        src = tmp / "src"; src.mkdir()
        for name in ("skills-sync.sh", "scripts/update-hosts.sh", "scripts/runtime-deps.sh",
                     "scripts/migrate-agents-tail.py", "AGENTS.tail.md", "templates", "modules"):
            dest = src / name
            dest.parent.mkdir(parents=True, exist_ok=True)
            dest.symlink_to(ROOT / name)
        (src / "skills-external.sh").write_text("#!/bin/sh\nexit 0\n", encoding="utf-8")
        (src / "skills-external.sh").chmod(0o755)
        dsh_head = (ROOT / "dsh-setup.sh").read_text(encoding="utf-8").split(
            'if [[ "${BASH_SOURCE[0]}" != "$0" ]]; then return 0; fi\n', 1)[0]
        (src / "dsh-setup.sh").write_text(
            dsh_head + 'if [[ "${BASH_SOURCE[0]}" != "$0" ]]; then return 0; fi\n', encoding="utf-8")
        (src / "skills/base/demo").mkdir(parents=True)
        (src / "skills/base/demo/SKILL.md").write_text("demo\n", encoding="utf-8")

        uh_home = tmp / "uh-home"; uh_home.mkdir()
        uh_bin = tmp / "uh-bin"; base_tools(uh_bin)
        curl_log = tmp / "curl.log"
        (uh_bin / "curl").write_text(f'#!/bin/sh\necho "$*" >> {shlex.quote(str(curl_log))}\nexit 1\n')
        (uh_bin / "curl").chmod(0o755)
        uh_pref = uh_home / "pref.conf"
        uh_env = {"PATH": str(uh_bin), "HOME": str(uh_home),
                  "AGENT_SKILLS_SOURCE": str(src), "AGENT_SKILLS_PREFERENCES": str(uh_pref)}
        uh_pref.write_text(
            f"SHARED_HOSTS=none\nSHARED_EXTERNAL=skip\nSHARED_MODULES=\nSHARED_MODULES_KNOWN={all_known}\n",
            encoding="utf-8",
        )
        no_node_needed = subprocess.run(["bash", str(ROOT / "setup.sh"), "-y"], cwd=tmp, env=uh_env,
                                        stdin=subprocess.DEVNULL, capture_output=True, text=True, timeout=30)
        assert no_node_needed.returncode == 0, no_node_needed.stdout + no_node_needed.stderr
        curl_text = curl_log.read_text(encoding="utf-8") if curl_log.exists() else ""
        assert "https://fnm.vercel.app/install" not in curl_text, curl_text
        curl_log.unlink(missing_ok=True)

        for selected_module in ("playwright-cli", "billion-context", "agent-runtime"):
            curl_log.unlink(missing_ok=True)
            uh_pref.write_text(
                f"SHARED_HOSTS=none\nSHARED_EXTERNAL=skip\nSHARED_MODULES={selected_module}\nSHARED_MODULES_KNOWN={all_known}\n",
                encoding="utf-8",
            )
            need_node = subprocess.run(["bash", str(ROOT / "setup.sh"), "-y"], cwd=tmp, env=uh_env,
                                       stdin=subprocess.DEVNULL, capture_output=True, text=True, timeout=30)
            assert need_node.returncode != 0
            assert curl_log.exists() and "https://fnm.vercel.app/install" in curl_log.read_text(encoding="utf-8"), selected_module

        # 3) 非法参数 exit 2，Node < 20 时失败并拒绝调用 npm
        bad_flag = subprocess.run(["bash", str(ROOT / "modules/playwright-cli/setup.sh"), "--bad-flag"],
                                  stdin=subprocess.DEVNULL, capture_output=True, text=True)
        assert bad_flag.returncode == 2
        home = tmp / "home"; home.mkdir()
        bin_dir = tmp / "bin"; base_tools(bin_dir)
        npm_log = tmp / "npm.log"
        cli_calls = tmp / "cli.log"
        prefix = tmp / "npm-prefix"
        (bin_dir / "node").write_text("#!/bin/sh\necho v18.19.0\n")
        (bin_dir / "node").chmod(0o755)
        (bin_dir / "npm").write_text(f'''#!/usr/bin/env bash
echo "npm:$*" >> {shlex.quote(str(npm_log))}
if [ "$1" = "prefix" ] && [ "$2" = "-g" ]; then echo {shlex.quote(str(prefix))}; exit 0; fi
if [ "$1" = "root" ] && [ "$2" = "-g" ]; then echo {shlex.quote(str(prefix / "lib/node_modules"))}; exit 0; fi
if [ "$1" = "install" ] && [ "$2" = "-g" ]; then
  pkg={shlex.quote(str(prefix / "lib/node_modules/@playwright/cli"))}
  mkdir -p {shlex.quote(str(bin_dir))} "$pkg/skills/playwright-cli/references"
  cat <<'CLI' > "$pkg/playwright-cli.js"
#!/usr/bin/env bash
echo "cli:$*" >> {shlex.quote(str(cli_calls))}
case "${{1:-}}" in
  install*) exit 99 ;;
esac
CLI
  chmod +x "$pkg/playwright-cli.js"
  ln -sf "$pkg/playwright-cli.js" {shlex.quote(str(bin_dir / "playwright-cli"))}
  printf '{{"name":"@playwright/cli","version":"0.1.25"}}\n' > "$pkg/package.json"
  printf '%s\n' "---" "name: playwright-cli" "---" "# skill v0.1.25" > "$pkg/skills/playwright-cli/SKILL.md"
  printf 'ref v0.1.25\n' > "$pkg/skills/playwright-cli/references/core.md"
  exit 0
fi
exit 1
''', encoding="utf-8")
        (bin_dir / "npm").chmod(0o755)
        mod_env = {"PATH": str(bin_dir), "HOME": str(home), "PLAYWRIGHT_BROWSERS_PATH": str(tmp / "no-cache")}
        old_node = subprocess.run(["bash", str(ROOT / "modules/playwright-cli/setup.sh"), "--host", "common"],
                                  env=mod_env, stdin=subprocess.DEVNULL, capture_output=True, text=True)
        assert old_node.returncode != 0 and "Node.js 20+" in old_node.stderr
        assert not npm_log.exists(), "Node < 20 时不得调用 npm"

        # 4) 首次安装 + 本机 Chrome 探测（不下载浏览器、同步两处发现链接、写入受管标记）
        (bin_dir / "node").unlink()
        os.symlink(node_real, bin_dir / "node")
        (bin_dir / "google-chrome").write_text("#!/bin/sh\nexit 0\n")
        (bin_dir / "google-chrome").chmod(0o755)
        first = subprocess.run(["bash", str(ROOT / "modules/playwright-cli/setup.sh"), "--host", "common"],
                               env=mod_env, stdin=subprocess.DEVNULL, capture_output=True, text=True)
        assert first.returncode == 0, first.stdout + first.stderr
        assert "install -g @playwright/cli@latest" in npm_log.read_text(encoding="utf-8")
        assert not cli_calls.exists(), "安装模块不得调用 playwright-cli install/install-browser"
        live_skill = home / ".agents/skills/playwright-cli/SKILL.md"
        assert live_skill.is_file() and "# skill v0.1.25" in live_skill.read_text(encoding="utf-8")
        assert (home / ".agents/skills/playwright-cli/references/core.md").read_text(encoding="utf-8") == "ref v0.1.25\n"
        for mirror in (home / ".claude/skills/playwright-cli", home / ".gemini/config/skills/playwright-cli"):
            assert mirror.is_symlink() and mirror.resolve() == live_skill.parent.resolve(), mirror
        marker = home / ".local/share/agent-skills/playwright-cli.managed"
        assert marker.is_file() and "version=0.1.25" in marker.read_text(encoding="utf-8")
        assert "检测到本机可用浏览器" in first.stdout

        # 5) 重跑幂等：不再调用 npm install，内容保持 unchanged
        npm_log.unlink()
        rerun = subprocess.run(["bash", str(ROOT / "modules/playwright-cli/setup.sh"), "--host", "common"],
                               env=mod_env, stdin=subprocess.DEVNULL, capture_output=True, text=True)
        assert rerun.returncode == 0, rerun.stdout + rerun.stderr
        assert not npm_log.exists(), npm_log.read_text() if npm_log.exists() else ""
        assert "unchanged:" in rerun.stdout

        # 6) 受管升级与备份
        pkg = prefix / "lib/node_modules/@playwright/cli"
        (pkg / "package.json").write_text('{"name":"@playwright/cli","version":"0.1.26"}\n', encoding="utf-8")
        (pkg / "skills/playwright-cli/SKILL.md").write_text("---\nname: playwright-cli\n---\n# skill v0.1.26\n", encoding="utf-8")
        upgraded = subprocess.run(["bash", str(ROOT / "modules/playwright-cli/setup.sh"), "--host", "common"],
                                  env=mod_env, stdin=subprocess.DEVNULL, capture_output=True, text=True)
        assert upgraded.returncode == 0, upgraded.stdout + upgraded.stderr
        assert "# skill v0.1.26" in live_skill.read_text(encoding="utf-8")
        assert "version=0.1.26" in marker.read_text(encoding="utf-8")
        backups = list((home / ".local/share/agent-skills/.backups/modules").glob("playwright-cli.bak-*"))
        assert backups and "# skill v0.1.25" in (backups[0] / "SKILL.md").read_text(encoding="utf-8")

        # 7) 外部/定制副本保护：.skill-lock.json 第三方登记与无 .managed 时均拒绝覆盖并保留内容
        lock_file = home / ".agents/.skill-lock.json"
        lock_file.write_text('{"skills":{"playwright-cli":{"source":"third/repo"}}}\n', encoding="utf-8")
        (pkg / "skills/playwright-cli/SKILL.md").write_text("---\nname: playwright-cli\n---\n# skill v0.1.27\n", encoding="utf-8")
        locked = subprocess.run(["bash", str(ROOT / "modules/playwright-cli/setup.sh"), "--host", "common"],
                                env=mod_env, stdin=subprocess.DEVNULL, capture_output=True, text=True)
        assert locked.returncode != 0 and "third/repo" in locked.stderr
        assert "# skill v0.1.26" in live_skill.read_text(encoding="utf-8")
        lock_file.unlink()
        marker.unlink()
        live_skill.write_text("CUSTOM LOCAL SKILL\n", encoding="utf-8")
        guarded = subprocess.run(["bash", str(ROOT / "modules/playwright-cli/setup.sh"), "--host", "common"],
                                 env=mod_env, stdin=subprocess.DEVNULL, capture_output=True, text=True)
        assert guarded.returncode != 0 and "WARN:" in guarded.stderr
        assert live_skill.read_text(encoding="utf-8") == "CUSTOM LOCAL SKILL\n"

        # 8) 无浏览器时给出 install-browser 提示且安装仍成功
        shutil.rmtree(home / ".agents")
        shutil.rmtree(home / ".claude")
        shutil.rmtree(home / ".gemini")
        (bin_dir / "google-chrome").unlink()
        no_browser = subprocess.run(["bash", str(ROOT / "modules/playwright-cli/setup.sh"), "--host", "common"],
                                    env=mod_env, stdin=subprocess.DEVNULL, capture_output=True, text=True)
        assert no_browser.returncode == 0, no_browser.stdout + no_browser.stderr
        assert "playwright-cli install-browser" in no_browser.stdout
    print("playwright-cli 模块：默认 N、Node<20 拒绝、首次/幂等/升级备份/外部副本保护与浏览器提示均通过")

def check_billion_context_module():
    """Billion Context 模块：默认关闭、按所选宿主接入、保留 Magic Context 主宿主且失败不报成功。"""
    listed = subprocess.run(["bash", str(ROOT / "modules/run.sh"), "--host", "common", "--list"],
                            capture_output=True, text=True, check=True).stdout
    rows = {line.split()[0]: line.split() for line in listed.splitlines() if line.strip()}
    assert rows.get("billion-context", [None, None, None])[1:3] == ["N", "any"], listed
    known = ",".join(sorted(rows))
    skipped = subprocess.run(
        ["bash", str(ROOT / "modules/run.sh"), "--host", "common", "--select", "--yes"],
        env=os.environ | {"AGENT_SKILLS_MODULE_SELECTION": "", "AGENT_SKILLS_MODULE_KNOWN": known},
        capture_output=True, text=True, check=True,
    )
    assert "billion-context" not in skipped.stdout.splitlines(), skipped.stdout

    with tempfile.TemporaryDirectory(prefix="billion-context-module-") as td:
        tmp = pathlib.Path(td)
        home = tmp / "home"
        bindir = tmp / "bin"
        home.mkdir()
        bindir.mkdir()
        npm_log = tmp / "npm.log"
        bili_log = tmp / "bili.log"
        status_file = tmp / "plugin-status"
        fake_npm = f'''#!/usr/bin/env bash
printf '%s\\n' "$*" >> {shlex.quote(str(npm_log))}
if [ "$1" = prefix ] && [ "$2" = -g ]; then printf '%s\\n' "$HOME/npm-prefix"; exit 0; fi
if [ "$1" = install ] && [ "$2" = -g ]; then
  mkdir -p "$HOME/npm-prefix/bin"
  cat > "$HOME/npm-prefix/bin/bili" <<'BILI'
#!/usr/bin/env bash
case "$1" in
  --version) echo '0.1.219';;
  antigravity)
    [[ "$2" = -- && "$*" != *proxy.example* ]] || exit 2
    unset HTTP_PROXY HTTPS_PROXY NO_PROXY
    shift 2
    exec "$BILI_CLIENT_BIN" "$@";;
  plugin)
    case "$2" in
      list) cat "$BILI_TEST_STATUS";;
      install) printf '%s\\n' "$3" >> "$BILI_TEST_LOG"; [ "${{BILI_TEST_FAIL:-}}" != "$3" ];;
      *) exit 2;;
    esac;;
  *) exit 2;;
esac
BILI
  chmod +x "$HOME/npm-prefix/bin/bili"
  exit 0
fi
exit 2
'''
        (bindir / "node").write_text("#!/bin/sh\nexit 0\n", encoding="utf-8")
        (bindir / "node").chmod(0o755)
        (bindir / "npm").write_text(fake_npm, encoding="utf-8")
        (bindir / "npm").chmod(0o755)
        for client in ("claude", "codex", "agy", "gemini", "copilot", "zed", "hermes"):
            path = bindir / client
            path.write_text("#!/bin/sh\nexit 0\n", encoding="utf-8")
            path.chmod(0o755)
        status_file.write_text("agent status version\nclaude not installed\ncodex not installed\n",
                               encoding="utf-8")
        env = os.environ | {
            "HOME": str(home), "PATH": f"{bindir}:/usr/bin:/bin",
            "BILI_TEST_LOG": str(bili_log), "BILI_TEST_STATUS": str(status_file),
        }
        selected_hosts = "claude,codex,pi,opencode,dsh,antigravity"
        first = subprocess.run(["bash", str(ROOT / "modules/billion-context/setup.sh"), "--host", "common"],
                               env=env | {"AGENT_SKILLS_SELECTED_HOSTS": selected_hosts},
                               stdin=subprocess.DEVNULL, capture_output=True, text=True, timeout=20)
        assert first.returncode == 0, first.stdout + first.stderr
        assert npm_log.read_text(encoding="utf-8").splitlines() == ["prefix -g", "install -g billion-context@latest"]
        assert bili_log.read_text(encoding="utf-8").splitlines() == ["claude"]
        assert "Remote Control" in first.stdout and "bili plugin remove claude" in first.stdout
        for host in ("pi", "opencode", "dsh"):
            assert f"保留 {host} 当前 Magic Context" in first.stdout
        assert "bili codex" in first.stdout and "bili antigravity" in first.stdout
        assert "bili gemini" in first.stdout and "bili copilot" in first.stdout
        assert "bili zed" in first.stdout and "bili hermes" in first.stdout

        launcher = home / ".local/bin/bili-agy"
        (bindir / "agy").write_text('#!/bin/sh\necho "$BILI_UPSTREAM_PROXY $HTTPS_PROXY $# $1"\n')
        proxy = "http://proxy.example:8080"
        launched = subprocess.run([launcher, "one argument"], check=True, capture_output=True, text=True,
                                  env=env | {"PATH": f"{home}/npm-prefix/bin:{env['PATH']}",
                                             "HTTPS_PROXY": proxy, "BILI_UPSTREAM_PROXY": ""})
        assert launched.stdout.strip() == f"{proxy} {proxy} 1 one argument"
        launcher.unlink()

        # 已有 Claude 集成不重装，Pi/OpenCode/DSH 仍使用 Magic Context。
        status_file.write_text("agent status version\nclaude installed (managed settings block + MCP) unknown\ncodex not installed\n",
                               encoding="utf-8")
        npm_log.unlink()
        bili_log.unlink()
        magic_only = subprocess.run(
            ["bash", str(ROOT / "modules/billion-context/setup.sh"), "--host", "common"],
            env=env | {"PATH": f"{bindir}:/usr/bin:/bin",
                      "AGENT_SKILLS_SELECTED_HOSTS": "claude,pi,opencode,dsh"},
            stdin=subprocess.DEVNULL, capture_output=True, text=True, timeout=20,
        )
        assert magic_only.returncode == 0, magic_only.stdout + magic_only.stderr
        assert not launcher.exists(), "未选 agy 时不安装其启动器"
        assert npm_log.read_text(encoding="utf-8").splitlines() == ["prefix -g"] and not bili_log.exists()
        for host in ("pi", "opencode", "dsh"):
            assert f"保留 {host} 当前 Magic Context" in magic_only.stdout

        # Claude 原生集成失败必须传播失败；不把插件未安装报成成功。
        status_file.write_text("agent status version\nclaude not installed\ncodex not installed\n", encoding="utf-8")
        failed = subprocess.run(
            ["bash", str(ROOT / "modules/billion-context/setup.sh"), "--host", "common"],
            env=env | {"PATH": f"{bindir}:/usr/bin:/bin",
                      "AGENT_SKILLS_SELECTED_HOSTS": "claude", "BILI_TEST_FAIL": "claude"},
            stdin=subprocess.DEVNULL, capture_output=True, text=True, timeout=20,
        )
        assert failed.returncode != 0, failed.stdout + failed.stderr
    print("Billion Context 模块：默认 N、CLI 安装幂等、Claude 原生集成按宿主选择、Codex launcher、Magic Context 宿主保护、失败传播")


def check_skill_script_contracts():
    """agent-reach 凭据安全解析与 editable-vector-slides PDF/归一化防失真回归。"""
    install_sh = ROOT / "skills/base/agent-reach-install/scripts/install.sh"
    convert_py = ROOT / "skills/base/editable-vector-slides/scripts/convert.py"
    with tempfile.TemporaryDirectory(prefix="skill-scripts-") as d:
        tmp = pathlib.Path(d)
        bindir = tmp / "bin"
        bindir.mkdir()
        stub_ar = bindir / "agent-reach"
        stub_ar.write_text("#!/usr/bin/env bash\nprintf 'agent-reach 0.0-test\\n'\n", encoding="utf-8")
        stub_ar.chmod(0o755)
        home = tmp / "home"
        secret = home / ".config/agent-reach/x-cookies.env"
        secret.parent.mkdir(parents=True)
        cfg = home / ".agent-reach/config.yaml"
        pwned = tmp / "pwned"
        base_env = {
            "HOME": str(home),
            "PATH": f"{bindir}:/usr/bin:/bin",
            "AGENT_REACH_CDP_PORT": "1",
        }

        # 1) 单缺 X_CT0：必须跳过且不得把 X_AUTH_TOKEN 串写进 twitter_ct0
        secret.write_text("X_AUTH_TOKEN=only_token_no_ct0\n", encoding="utf-8")
        res = subprocess.run([BASH, str(install_sh)], env=base_env, stdin=subprocess.DEVNULL,
                             capture_output=True, text=True, timeout=20)
        assert res.returncode == 0 and not cfg.exists(), res.stdout + res.stderr

        # 2) 命令替换字符不执行，且环境变量优先于 .env、缺失项从 .env 补齐
        inj_tok = f"$(touch {pwned})_tok: #1"
        secret.write_text(f"X_AUTH_TOKEN='{inj_tok}'\nX_CT0=\"ct0_from_file\"\n", encoding="utf-8")
        res = subprocess.run([BASH, str(install_sh)], env=base_env, stdin=subprocess.DEVNULL,
                             capture_output=True, text=True, timeout=20)
        assert res.returncode == 0 and not pwned.exists() and cfg.is_file(), res.stdout + res.stderr
        cfg_text = cfg.read_text(encoding="utf-8")
        assert "ct0_from_file" in cfg_text and "touch" in cfg_text, cfg_text
        cfg.unlink()
        res_env = subprocess.run([BASH, str(install_sh)],
                                 env=base_env | {"X_AUTH_TOKEN": "tok_from_env"},
                                 stdin=subprocess.DEVNULL, capture_output=True, text=True, timeout=20)
        assert res_env.returncode == 0 and cfg.is_file(), res_env.stdout + res_env.stderr
        env_text = cfg.read_text(encoding="utf-8")
        assert "tok_from_env" in env_text and "ct0_from_file" in env_text and "touch" not in env_text, env_text

        # 3) editable-vector-slides：拒绝外链/脚本，拒绝无工具或 usvg 转曲丢字的 --normalize
        bad_svg = tmp / "bad.svg"
        bad_svg.write_text('<svg xmlns="http://www.w3.org/2000/svg" width="100" height="50"><script>alert(1)</script></svg>', encoding="utf-8")
        bad_res = subprocess.run([PY3, str(convert_py), str(bad_svg), "--format", "pdf", "--output-dir", str(tmp / "out-bad")],
                                 capture_output=True, text=True, timeout=20)
        assert bad_res.returncode != 0 and "Active SVG content" in bad_res.stderr, bad_res.stderr

        txt_svg = tmp / "text.svg"
        txt_svg.write_text(
            '<svg xmlns="http://www.w3.org/2000/svg" width="190px" height="100px" viewBox="0 0 190 100">'
            '<path d="M 10 10 L 180 10 L 180 90 L 10 90 Z" fill="#eeeeee"/>'
            '<text x="20" y="55" font-size="14">Editable Title</text></svg>',
            encoding="utf-8",
        )
        fake_tools = tmp / "svg-tools"
        fake_tools.mkdir()
        fake_usvg = fake_tools / "usvg"
        fake_usvg.write_text(
            '#!/usr/bin/env bash\n'
            'cat <<\'SVG\' > "$2"\n'
            '<svg xmlns="http://www.w3.org/2000/svg" width="190" height="100" viewBox="0 0 190 100">'
            '<path d="M 10 10 L 180 10 Z"/></svg>\nSVG\n',
            encoding="utf-8",
        )
        fake_usvg.chmod(0o755)
        no_norm = subprocess.run(
            [PY3, str(convert_py), str(txt_svg), "--normalize", "--format", "pdf", "--output-dir", str(tmp / "out-no-tool")],
            env={"PATH": str(bindir)}, capture_output=True, text=True, timeout=20,
        )
        assert no_norm.returncode != 0 and "--normalize requires inkscape" in no_norm.stderr, no_norm.stderr
        usvg_text = subprocess.run(
            [PY3, str(convert_py), str(txt_svg), "--normalize", "--format", "pdf", "--output-dir", str(tmp / "out-usvg-txt")],
            env={"PATH": f"{fake_tools}:/usr/bin:/bin"}, capture_output=True, text=True, timeout=20,
        )
        assert usvg_text.returncode != 0 and "outlines <text>" in usvg_text.stderr, usvg_text.stderr

        # 4) 若本机装有 rsvg-convert 与 pdfinfo/pdftotext，实测 190x100px SVG → 142.5x75.0pt PDF 且文字保留
        rsvg_bin = shutil.which("rsvg-convert")
        pdfinfo_bin = shutil.which("pdfinfo")
        pdftotext_bin = shutil.which("pdftotext")
        if rsvg_bin and pdfinfo_bin and pdftotext_bin:
            fake_mutool = fake_tools / "mutool"
            fake_mutool.write_text(
                f"#!{PY3}\n"
                "import re, subprocess, sys, xml.sax.saxutils as sax\n"
                "out_xml, pdf = sys.argv[5], sys.argv[6]\n"
                f"info = subprocess.check_output([{pdfinfo_bin!r}, pdf], text=True)\n"
                "m = re.search(r'Page size:\\s*([0-9.]+)\\s*x\\s*([0-9.]+)', info)\n"
                "w, h = m.group(1), m.group(2)\n"
                f"txt = subprocess.check_output([{pdftotext_bin!r}, pdf, '-'], text=True).strip()\n"
                "spans = f'<fill_text>{sax.escape(txt)}</fill_text>' if txt else ''\n"
                "open(out_xml, 'w', encoding='utf-8').write(f'<document><page mediabox=\"0 0 {w} {h}\">{spans}</page></document>')\n",
                encoding="utf-8",
            )
            fake_mutool.chmod(0o755)
            out_pdf_dir = tmp / "out-rsvg-pdf"
            ok_pdf = subprocess.run(
                [PY3, str(convert_py), str(txt_svg), "--format", "pdf", "--output-dir", str(out_pdf_dir)],
                env=os.environ | {"PATH": f"{fake_tools}:{os.environ.get('PATH', '')}"},
                capture_output=True, text=True, timeout=30,
            )
            assert ok_pdf.returncode == 0, ok_pdf.stdout + ok_pdf.stderr
            rep = json.loads((out_pdf_dir / "report.json").read_text(encoding="utf-8"))
            assert rep["pdf_text_spans"] >= 1 and (out_pdf_dir / "text.pdf").is_file(), rep
    print("Skill 脚本契约：agent-reach 安全 .env 解析与优先级、editable-vector-slides rsvg 尺寸与归一化护栏均通过")


def main():
    check_no_late_questions()
    if os.name == "nt":
        print("SKIP: POSIX shell 行为夹具在 Windows 跳过；Windows 另跑 tests/pi-setup-windows-git-bash.py")
        return
    check_existing_credentials()
    check_dsh_existing_credentials()
    check_dsh_cold_node_url()
    check_dsh_python_versions()
    check_module_selection()
    check_codex_disabled_with_python_fallback()
    check_python_fallback()
    check_cold_windows_plan()
    check_write_refusal()
    check_pi_magic_guard()
    check_context_mode_retirement()
    check_retired_mcp()
    check_base_mcp_routes()
    check_ponytail_hosts_install()
    check_codex_codegraph_exact_name()
    check_runtime_mcp_and_cli_skip()
    check_external_skip_filter()
    check_opencode_compaction_plan()
    check_opencode_readonly_plans()
    check_opencode_source_assets()
    check_pi_role_deployment()
    check_python3_guards()
    check_modules_local_only()
    check_agents_tail()
    check_multi_agent_auto_trigger()
    check_agents_tail_old_cache()
    check_agents_tail_migration()
    check_mem_search_setup()
    check_setup_preferences()
    check_unified_update()
    check_external_profile_and_telemetry()
    check_runtime_deps_and_pi_node24()
    check_mem_worker_restore()
    check_playwright_cli_module()
    check_billion_context_module()
    check_skill_script_contracts()
    print("PASS: setup 前置选择回归")


if __name__ == "__main__":
    main()
