# 静态检查工具选型与落地指南

落地静态防线时遵循**成熟工具优先（Adopt / Configure > Write Custom Script）**：优先配置语言生态内经过工业界打磨的 Linter、AST 模式引擎与依赖图分析器，绝不用脆弱的 Shell `grep`/正则脚本冒充语法或模块解析器。

## 1. 按约束类型选成熟工具栈

| 要锁定的工程契约 | 首选成熟工具（Adopt / Configure） | 判定边界与注意事项 |
| --- | --- | --- |
| **源码常规缺陷、格式化与禁用 API** | Python: **`Ruff`**（如 `TID251` 禁 API、`ERA001` 注释代码、`BLE001` 吞异常）<br>JS/TS: **`Biome`** 或 **`ESLint`**（`no-restricted-imports`/`syntax`） | 毫秒级反馈；`per-file-ignores` 仅精确豁免底层 Adapter 文件 |
| **项目自定义语法/结构反模式** | **`ast-grep` (`sg`)**（跨语言声明式 YAML AST 规则 + 内置 `sg test` 正反例测试）或 **`Semgrep`** | 几行 YAML 即可精确匹配 AST 节点与元变量，彻底淘汰手写几百行 Python `ast` 遍历脚本 |
| **模块分层与单向依赖边界（Fitness Functions）** | Python: **`tach`**（Rust 高速模块边界与公开接口强制）或 **`import-linter`**<br>JS/TS: **`dependency-cruiser`** 或 **`eslint-plugin-boundaries`** | 覆盖跨文件传递依赖与路径别名，显著优于只看单文件的正则匹配 |
| **死代码、孤儿导出与冗余依赖** | JS/TS: **`knip`**<br>Python: **`vulture`**（死代码）、**`deptry`**（废依赖/漏声明依赖）<br>跨语言克隆: **`jscpd`** | 静态找出候选后，核对一次动态反射/CLI 入口即可安全清理 |
| **配置文件、文档与敏感信息** | JSON/YAML/TOML: **`check-jsonschema`**、**`taplo`**<br>Markdown 断链与文风: **`lychee`**、**`markdownlint-cli2`**、**`Vale`**<br>密钥防泄露: **`gitleaks`**、**`detect-secrets`** | 零业务运行开销，适合放进提交前快检（**`lefthook`** / **`pre-commit`**）与 CI |
| **Shell 脚本与跨文件打包闭包** | **`bash -n`** + **`ShellCheck`**；仅在现有工具无法表达跨文件清单核对时，才在 `scripts/checks/` 写小型确定性 Python/Node 脚本 | 语法检查不证明运行时幂等或私密值保留，后者须配隔离环境行为回归 |

## 2. 给 Agent 看的高信噪比报错规范

自定义规则（无论是 `Ruff TID251`、`ast-grep` `message` 还是 `scripts/checks/`）的报错信息必须同时写清三件事，让 Agent 看一眼报错即可一次改对：

1. **精确违规点**：`文件:行号` + 命中的规则 ID 与违规调用；
2. **正向替代路径**：应当改调哪个标准模块、函数或类型；
3. **合法豁免位置**：若确属底层适配代码，应放入哪个受管 Adapter 目录。

### 示例 A：用 `ast-grep` 声明式拦截热路径 `.item()` 同步（零手搓解析器）

```yaml
# rules/no-hotpath-item-sync.yml — 运行: sg scan -r rules/no-hotpath-item-sync.yml src/models/
id: no-hotpath-item-sync
language: python
rule:
  pattern: $TENSOR.item()
message: "热路径禁止调用 .item() 触发 Host-Device 同步阻塞；请改用张量级异步累积，或在日志边界按每 N 步降频读取。"
```

### 示例 B：用 `Ruff TID251` 收口底层 HTTP 调用

```toml
[tool.ruff.lint]
extend-select = ["TID251"]

[tool.ruff.lint.flake8-tidy-imports.banned-api]
"requests.get".msg = "请改用 project.http.get 以复用统一超时与重试策略；底层封装仅限 src/project/http.py。"

[tool.ruff.lint.per-file-ignores]
"src/project/http.py" = ["TID251"]
```

## 3. 四步落地闭环

1. **确认正向替代已就绪**：在封禁旧写法前，先确保推荐的新接口或模块在当前代码库已可正常工作。
2. **最小范围接入**：合入项目现有 `pyproject.toml`、`biome.json`、`sgconfig.yml` 或 `tach.toml`，显式排除 `vendor/` 与构建产物目录；路径解析失败必须报错而非静默放行。
3. **正反例实跑（Red-to-Green）**：拿 1 个最小违规反例确认退出码非零且报错清晰，拿 1 个合法例（含路径别名与受管 Adapter 豁免）确认通过。
4. **并入统一门禁**：接到项目既有的单一 `lint` / `check` 命令与 `lefthook` / CI 入口，不另起平行检查体系。
