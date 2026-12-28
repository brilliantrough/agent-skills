# Light-Science 模块基线、环境契约与 CLI 速查

本套件仅接入 `literature-search` 与 `light-chart` 两个专业子技能，锁定上游基线为 [Light0305/Light-Science@6597430](https://github.com/Light0305/Light-Science/tree/6597430ad09d8f7c3518ec4cb08829be2b417e18)（2026-11-08 核对）。未接入其 Write、Review、Journal、Leader、Memory 等其余模块。

## 1. 可选模块安装与独立 Python 环境契约

用户可在运行套件统一入口 `setup.sh` 时先勾选 `research` 技能组，再启用默认关闭（`N`）的 `light-science` 可选模块（详见 `modules/light-science/README.md`）。

| 安装后技能名 | 上游源码子目录 | 运行时核心依赖 |
| --- | --- | --- |
| `literature-search` | `light-literature/` | Python ≥ 3.11、`requests`、`pypdfium2`、`Pillow`（PDF 图文核对依赖宿主多模态／文件读取工具） |
| `light-chart` | `light-chart/skills/light-chart/` | `figure_job.py` 依赖 `numpy`、`pandas==2.3.3`、`matplotlib`；具体出图按所选脚本按需补充 Python / R 绘图库 |

- **独立虚拟环境（禁止污染训练环境）**：新建环境使用干净 `python3 -m venv`（不加 `--system-site-packages`，避免新版 NumPy 与系统旧版 Matplotlib ABI 冲突；`figure_job.py` 在任务准备阶段即会导入 `matplotlib`）。
- **锁定 `pandas==2.3.3`**：在 Pandas 3.x（如 `3.1.1`）下，上游 `chart_plan.py` 原地修改 NumPy 掩码会触发 `ValueError: output array is read-only`；在独立绘图环境中固定安装 `pandas==2.3.3`（已验证兼容组合示例：Python 3.12、`numpy` 2.5、`pandas==2.3.3`、`matplotlib` 3.11），不直接篡改共享的上游安装源码。
- **凭据隔离**：检索 API 密钥沿用用户本地环境变量或配置（上游会依次探测技能目录、当前工作目录与用户配置目录的 `.env` / `litsearch.toml`，缓存默认位于 `~/.cache/litsearch`，可通过 `LITSEARCH_CACHE_DIR` 覆盖），严禁把密钥写入项目仓库。

## 2. `literature-search` 标准命令流

将 `<PYTHON>` 替换为具备依赖的隔离环境解释器，`<LIT>` 替换为已安装的 `literature-search` 技能真实目录（注意 `--out` 必须指向专用子目录，绝不可指向仓库根目录）：

```bash
<PYTHON> <LIT>/run_litsearch.py plan init --direction "研究问题" --domain general --out <检索工作区>/query_plan.json
<PYTHON> <LIT>/run_litsearch.py plan validate --plan <检索工作区>/query_plan.json
<PYTHON> <LIT>/run_litsearch.py search --plan <检索工作区>/query_plan.json --run <检索工作区>
<PYTHON> <LIT>/run_litsearch.py literature add --pdf <本地论文.pdf> --out <专用文献库子目录>
<PYTHON> <LIT>/run_litsearch.py literature verify --out <专用文献库子目录>
```

- `plan init` 仅生成空白配置骨架，填妥检索词、数据源与配额后再跑 `validate` 与 `search`；单篇本地 PDF 精读直接调用 `literature add` 即可。
- 从检索结果批量入库使用 `literature build --run <检索工作区> --out <专用文献库子目录>`（拉取 OA 全文需显式加 `--fetch-pdfs`）；完成解析后必须按生成的 `MODEL_PARSE.md` / `AGENT_TASKS.md` 锚点真实阅读对应 PDF 页面。

## 3. `light-chart` 标准命令流与第三方许可边界

先读取真实实验数据表与已安装的 `<CHART>/SKILL.md`，检索匹配图型路由：

```bash
<PYTHON> <CHART>/scripts/library.py route --query "budget sweep" --backend python
<PYTHON> <CHART>/scripts/figure_job.py --data <数据文件> --spec <任务配置.json> --out <图件工作区>/decision.json
```

- `library.py route` 仅检索候选参考实现与输入规范，`figure_job.py`（`--out` 为具体 `.json` 文件路径）仅生成任务与数据绑定配置；随后须调用或编写对应绘图脚本实际导出图件并完成视觉与统计审查。
- **分层开源许可核查**：上游仓库主体的 MIT 许可不覆盖其收集的全部外部图库素材；详见上游 [THIRD_PARTY_NOTICES.md](https://github.com/Light0305/Light-Science/blob/6597430ad09d8f7c3518ec4cb08829be2b417e18/light-chart/skills/light-chart/THIRD_PARTY_NOTICES.md)（其中 `figures4papers` 素材受 **CC BY-NC 4.0** 非商业协议约束，商业场景或公开再分发前须逐项核实授权）。
- 本套件的 `exp-workflow` 在实验主张、对照设计与三层证据解耦上吸收了上游方法论精华，但保持单一项目记忆与原生文件布局不变。
