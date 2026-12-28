---
name: research-evidence
description: "文献检索与科研数据作图的薄适配入口：按项目隔离目录调用 literature-search 与 light-chart，保留文献锚点与统计口径。Use when searching/reading academic papers, verifying citations, or plotting real experiment data via Light-Science."
---

# Research Evidence & Scientific Figures Adapter

文献检索与科研绘图是**保持项目既有目录拓扑与上游工具数据契约分离的薄适配层（Thin Evidence Adapter）**。直接复用已安装的第三方 `literature-search` 与 `light-chart` 原生能力并维持其内部 JSON Schema 不变，同时将读写边界严格限定在项目指定子工作区，防止污染仓库根目录或引入第二套项目记忆底座。

调用前先读取 [light-science.md](references/light-science.md) 核对版本基线、依赖约束（如 `pandas==2.3.3`）与实际安装路径（常规共享路径为 `~/.agents/skills/<技能名>/`）。

## 1. 按研究诉求正交路由

| 当前任务诉求 | 调用入口 | 交付准出标准 |
| --- | --- | --- |
| 学术文献多源检索、引文核查、PDF 精读或双语译注 | `literature-search`（上游源码子目录 `light-literature`） | 明确检索式与覆盖数据库、DOI／版本身份、真实 PDF 页码／章节锚点及未覆盖缺口 |
| 基于真实实验数据绘制出版级科研图表或 LaTeX 表格 | `light-chart` | 数据列映射、独立统计单位与误差条定义、可复现绘图代码、导出矢量／位图及目视版式核验 |
| 厘清模糊假说、设计消融／DOE 矩阵或执行实验 | [`exp-workflow`](../exp-workflow/SKILL.md)（代理标定配 [`exp-calibration`](../exp-calibration/SKILL.md)） | 先锁定竞争解释与有效实验证据，再进入成图或文献对比 |
| 绘制架构图、方法机制示意图或矢量化重建幻灯片 | [`image-gen`](../../base/image-gen/SKILL.md) / [`editable-vector-slides`](../../base/editable-vector-slides/SKILL.md) | 准确表达拓扑与数学关系，并与实测数据定量图表严格区分标注 |

目标机器未安装 `light-science` 模块时，按 [light-science.md](references/light-science.md) 提示可选安装入口，并在既有可信 Python / R 绘图或文献工具链内继续完成当前授权工作，不擅自改写宿主全局配置。

## 2. 工作区隔离与 `--out` 路径防覆盖契约

执行任何写入命令前先锁定目标路径，保持上游原生字段名不变，且**不初始化上游 `Memory/`、`Workflow/` 或根 `project.json`**（跨会话结论统一归本项目的 [`load-mem`](../../base/load-mem/SKILL.md) / [`save-mem`](../../base/save-mem/SKILL.md)）：

- **复用项目既有布局**：沿用当前仓库已有的文献、数据分析与图表目录；仅在尚无对应目录时新建本次任务所需的独立子目录，不套用单篇论文模板强拆多路线仓库。
- **禁止将文献库 `--out` 指向项目根目录**：`literature-search` 的 `search --run` 与 `literature --out` 接收**专用子工作区目录**，运行时会直接重写该目录下的 `README.md` 与 `manifest.json`；指向仓库根目录会覆盖项目主 `README.md`。
- **区分目录参数与 JSON 文件参数**：`light-chart` 的 `figure_job.py --out <图件工作区>/decision.json` 接收的是**具体 JSON 文件路径**（同名覆盖，迭代时注意保留历史版本），真实导出的 PDF/SVG/PNG 图件路径另行在绘图脚本中指定。

- [ ] 写入目标已确认为专用子工作区或明确 JSON 文件路径，无覆盖仓库根 `README.md` 或手工文档风险。
- [ ] Python / R 绘图环境与共享深度学习训练环境隔离，未向主训练环境批量注入绘图依赖。

## 3. 文献核查与定量成图的证据底线

- **文献精读必经原文核实**：`run_litsearch.py` 生成的 `MODEL_PARSE.md` / `AGENT_TASKS.md` 仅为阅读脚手架；交付学术引证前必须真实读取 PDF 原文对应页码与图表，不把摘要元数据匹配或高被引数直接等同于“原文支持该机制主张”，获取全文严格遵守开放获取（OA）与合法访问权限。
- **定量数据图严守统计保真**：
  - 绘图输入必须源自真实实验记录，显式绑定数据指纹与绘图脚本版本，保留配对结构与缺失／失败格（不插值伪造观测点、不用 `0` 掩盖缺失）。
  - 在图注中写清独立随机化单位、样本量 $n$ 与误差条统计定义（`95% CI` / `SD` / `IQR`），导出后亲自读取渲染图像核查坐标轴量纲、字号遮挡、图例映射与多面板对齐；若修订推翻了既有路线判断，经 [`save-mem`](../../base/save-mem/SKILL.md) 标注受影响的稿件范围。

- [ ] 文献结论均附带已核实的原文页码／章节锚点与检索范围说明；无全文权限时已如实收窄结论边界。
- [ ] 导出图件已完成真实视觉检查与第三方模板许可证核对（见 [light-science.md](references/light-science.md)），代码、数据版本与图注统计口径一一对应。

## Rejected framings

- **把 `--out .` 传给文献工具，或顺手初始化 Light-Science 的 `Memory/` / `project.json`**：前者会直接覆写项目根 `README.md`，后者会在仓库内制造分裂的第二套记忆与状态台账。
- **只跑完 `plan init` / `library.py route` / `figure_job.py` 就当成已完成文献综述或出图**：这些命令只产出检索骨架、候选脚本路由或任务 JSON；真实 PDF 阅读、脚本绘图执行与渲染图目视检查才是交付核心。
- **在 Pandas 3.x 环境强跑固定基线 `light-chart` 或往共享 PyTorch 训练环境乱装绘图包**：上游 `chart_plan.py` 在 Pandas 3.x Copy-on-Write 掩码下会抛只读数组异常，应在独立 `venv` 中固定 `pandas==2.3.3`。
