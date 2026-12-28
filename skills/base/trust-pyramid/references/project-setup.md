# 项目工程规则建基与静态检查归属（Project Rules Setup）

为现有仓库建立或校准一组小而硬的长期工程契约：先从代码与真实故障取证，再按五层信任金字塔落到成熟静态工具或统一检查目录，不凭空下发教条禁令。

开启单次任务的验证与评价基座用 [`verification-setup`](../../verification-setup/SKILL.md)；阶段性目录与模块优雅度只读审计用 [`codebase-taste`](../../codebase-taste/SKILL.md)。

## 1. 取证并限定范围

读取 `AGENTS.md`、`README.md`、`ARCHITECTURE.md` / `ADR`（或既有项目画像）、包配置与 CI 脚本，抽读 1–2 条代表性调用链核实真实模块边界（不凭目录名臆断，也不先搭空目录）。

候选规则必须源自**明确外部契约、已确认架构决策，或已发生 $\ge 2$ 次的真实失误**；无具体故障对应的抽象美德（如“所有模块必须解耦”）不立为硬规则。

## 2. 将模糊质量词转化为可判定边界（Architectural Fitness Functions）

围绕四个会改变代码形态的具体问题取证，仅对未决且影响外部契约的取舍合并一轮向用户提问：

- **兼容**：对外承诺的 API、CLI、配置格式、持久化 schema 与版本跨度分别是什么？（内部私有模块不默认背负兼容包袱。）
- **隔离**：哪些状态、文件、数据库、端口或算力设备禁止跨模块/跨并发任务共享？
- **独立**：需要独立测试、构建、部署还是独立演进？（选真实需要的一项，不混为一谈。）
- **模块化**：谁拥有状态和职责（唯一 owner）？依赖允许朝哪个方向单向流动，跨界经由哪道公开接缝（Seam）？

## 3. 按五层模型选最高可执行落点

对每项不变量从高到低选落点：

1. **Codebase**：调整 API、类型、可见性或默认参数，使正确路径最自然、非法依赖无法编译（仅在当前授权范围内做最小改动）。
2. **Static Analysis**：适用于可机械、确定地判断的源码、依赖图、AST 模式或配置 schema；工具必须能解析项目真实语法与路径别名。
3. **Verification**：行为、隔离、兼容、故障传播和资源副作用须由真实入口或可编程 fixture 运行证明，并入统一测试门禁。
4. **Prose**：只有需要上下文判断的原则、原因、所有权决定和不能自动判定的例外留文字，不复述机器规则。
5. **Human Review**：保留对需求是否合理、风险是否可接受和最终取舍的判断；Agent 提供证据，不替人签收。

## 4. 静态检查工具优先级与文件正式归属

先认项目已有约定；成熟的 `tools/lint/`、`scripts/checks/`、monorepo package-local config 等优先沿用，不造第二套目录或 runner。新建检查器遵循以下准则：

- **成熟工具绝对优先于手写脚本**：
  1. 项目已安装的 Linter / Type Checker 原生规则（`Ruff`、`Biome`、`ESLint`、`tsc`、`pyright`）；
  2. 声明式多语言 AST 与架构边界引擎：**`ast-grep` (`sg` YAML 规则 + `sg test`)**、**`semgrep`**、Python **`tach` / `import-linter`**、JS/TS **`dependency-cruiser`**、死代码 **`knip` / `vulture` / `deptry`**、配置与链接 **`check-jsonschema` / `taplo` / `lychee` / `markdownlint-cli2`**、Git 钩子 **`lefthook` / `pre-commit`**；
  3. **仅当现成工具确实无法表达该领域契约时**，才编写单职责小型自定义 checker，持久 checker 统一放在 `scripts/checks/`（按关注点命名）。
- **Checker 与测试严格分家**：回归测试和 checker 自测放项目既有测试目录（如 `tests/`，Python 可用 `test_*.py`，JavaScript 常用 `*.test.ts`／`*.spec.ts`）；`.tsx` 是 JSX/TSX 源模块，不用它承载 lint；绝不把静态检查器实现随手写成 `.sh` 正则扫描脚本。
- **可行动报错与单一入口**：所有检查接入本地与 CI 共用的同一个 `check` / `lint` 命令；报错必须指出 `文件:行号 + 违反的边界 + 允许的正确调用路径`，且排除生成物与 `vendor/`。

## 5. 原位写回与正反例实跑（Done when）

短规则原位写入 `AGENTS.md`（无则新建唯一入口），架构取舍记入 `ADR`，机器规则合入现有配置。**每条新规则必须实跑一个合法例通过和一个违规例失败**（覆盖真实路径别名与合法豁免）。

- [ ] 新规则优先采用了成熟 Linter / `ast-grep` / 依赖分析器而非手搓正则脚本，已在违规样例上实跑变红，且本地与 CI 共用同一命令入口。
