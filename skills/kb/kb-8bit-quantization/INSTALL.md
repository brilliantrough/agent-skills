# 安装与独立迁移（`kb-8bit-quantization`）

## 1. 随套件同步安装

在 `agent-skills` 仓库根目录执行统一同步脚本：

```bash
bash skills-sync.sh base kb
```

- `base` 提供项目经验提炼入口 `distill-project-kb`；`kb` 同步包含本库在内的全部公共知识库（算法实验编排按需追加 `research`）。
- 同步目标目录为 `$HOME/.agents/skills/`；阅读知识条目无需安装特定 Python 依赖或加载模型权重。
- `kb` 组每次执行覆盖刷新；若在服务器副本上补充了新实证数据，先同步合入上游仓库或手动备份后再重跑同步器。

## 2. 独立目录迁移

直接将完整 `kb-8bit-quantization/` 目录复制到目标宿主扫描的 skills 目录（切勿只复制单文件 `SKILL.md`，以免丢失 `references/` 与 `assets/` 数据表）。

## 3. 目录资产清单

- `SKILL.md`：核心数值契约、生产框架选型路由表与诊断工作流入口。
- `references/`：格式与归约轴、配方与向量化搜索、尺度代理协议、精度退化诊断、本地实证台账、外部文献与引擎证据摘要，以及两份按字节锁定的外部调研原文。
- `assets/local-results.csv`：96 行本地逐配置／逐任务结构化结果（分比较组记录，准确率单位 `%`，`drop` 为 `BF16 - 候选` 的绝对百分点 `pp`）。
- `assets/glm-hif8-sq-group128.yaml`：本地已验证的 `HiFloat8` 融合 SmoothQuant + `group128` 数值配方快照（供研究核对，非通用推理引擎直读配置）。
- `assets/recipe-record.yaml`：新量化实验元数据记录模板。
- `assets/provenance.json`：随包原始文献调研与实验报告的 SHA256 溯源校验清单。

本知识包不捆绑模型权重、校准激活张量或数千条离线尺度缓存；复现具体算例需自备对应基座权重与评测数据集。
