# 独立领域库衔接边界：`kernel-knowledge`

`kernel-knowledge` 是面向底层硬件架构与 DSL 算子工程的[独立仓库](https://git.nju.edu.cn/iscl/kernel-knowledge)（需对应访问权限）。本套件仅通过 `kernel-worker` 维护任务契约与资源隔离接口，不复制其算子教程正文，不自动代装或接管其版本更新。

## 1. 职责切分

| 本套件（`agent-skills`）职责 | 独立领域库（`kernel-knowledge`）职责 |
| --- | --- |
| `pytorch-perf-tuning` 剖析应用时间线、核算单次调用预算 $\Delta / n$、执行整模接回验收 | 维护硬件微架构参数、DSL（Triton / TileLang / Ascend C）编程模式、片上流水与 SOL 计量规范 |
| `kernel-worker` 封装冻结负载快照、数值契约、隔离工作树与独占设备配额 | 通过 `kernel-optimization-pipeline` 及目标平台子技能组织底层实现、PMU 剖析与候选迭代 |
| `distill-project-kb` 识别具备跨项目迁移价值的实验实证 | 按领域库 `ADMISSION.md` 与发布规范维护算子案例、代码资产与技能打包 |

## 2. 定位、只读引用与安装边界

- **路径解析**：优先读取用户或项目环境已登记的 `KERNEL_KB_ROOT` 并核对仓库 revision；未登记时向用户确认，不猜测服务器私人目录，也不将本机绝对路径写回可迁移 Skill 正文。
- **按需直读无需全量安装**：仓库可读时直接检索其 `INDEX.md`、`skills/kernel-optimization-pipeline/SKILL.md` 及对应硬件平台技能（如昇腾 910B 架构、Triton-Ascend、TileLang-Ascend、msprof 与 Roofline 技能，具体清单以该库当前发布为准）。确需安装副本时由用户按该库 `INSTALL.md` 运行 `tools/install_skills.py --dry-run` 核对差异后部署。
- **独立更新通道**：不将 `kernel-knowledge` 写入本套件的 `skills-external.sh` 锁表，也不通过 `npx skills` 混装同名目录。
- **优雅降级**：目标机器无此领域库时，清晰标注能力边界，利用项目既有参考实现、官方编译器文档与标准微基准（`triton.testing.do_bench`）在契约内完成有界开发；缺失必需专用剖析工具时如实返回阻塞。
- **可选引擎协作**：使用领域库导读的 Atrex / KLineage 等自动算子演化工具前，须实测当前环境后端与 Evaluator 就绪，并遵守单一候选写入者原则。

## 3. 经验回流单一真理源

- 实验原始日志与临时快照留在当前业务项目；经实测验证的底层算子技巧、硬件踩坑与 PMU 计量方法，在阅读 `KERNEL_KB_ROOT` 下的 `AGENTS.md` 与 `ADMISSION.md` 后直接回流至该领域库主体技能（`sources/local-skills/` 仅作历史快照），本套件只同步更新高层交接契约。
