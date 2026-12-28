---
name: model-datasets
description: "大模型权重与数据集存储架构、双源拉取（Hugging Face / ModelScope scripts/dl）与离线加载规范。Use when downloading, organizing (/data/models, HF_HUB_CACHE), or loading models and datasets on compute servers."
---

# Model & Dataset Artifact Storage (`model-datasets`)

模型权重与数据集管理的核心决策是**先选定存储布局契约（跨双源一致的扁平实体目录 vs. 多版本去重的内容寻址缓存），再把传输通道（Hugging Face、镜像站、ModelScope、`hf_transfer`）降级为可互换的拉取适配器**，使训练与评测代码彻底脱离运行时外网解析。

统一双源扁平下载脚本位于同目录 [scripts/dl](scripts/dl)（可软链或复制到 `~/.local/bin/dl`）。

## Glossary

- **Flat Local Directory（扁平实体目录）**：用 `--local-dir /data/{models,datasets}/<org>__<name>` 将 `config.json`、`*.safetensors` 或原始数据文件直接置于可读目录根部，无 `snapshots/<sha>` 中间层，跨 Hugging Face 与 ModelScope 目录形态完全一致。
- **Content-Addressed Artifact Cache（内容寻址构件缓存）**：保留 `HF_HUB_CACHE` 原生 `blobs/` + `snapshots/<commit-sha>` 软链结构，配合显式 `revision="<commit-sha>"` 与运行期 `HF_HUB_OFFLINE=1`，实现同一仓库多分支/多检查点间的分块级去重。
- **Arrow Pre-Tokenized Dataset（Arrow 内存映射数据集）**：经 `Dataset.save_to_disk()` 序列化后的本地 Arrow 目录，训练期通过 `datasets.load_from_disk()` 零拷贝 `mmap` 读取，有别于读取原始仓库文件的 `datasets.load_dataset()`。

## 1. 存储布局架构取舍：扁平目录 vs 内容寻址缓存

模型与数据集必须存放在大容量数据卷（约定根路径 `/data`；若宿主机大盘挂载在其他路径如 `/mnt/storage`，在 `/data` 不存在时建立软链指向该卷，切勿写入系统根盘或 `/home` 小配额目录）：

| 维度 | Flat Local Directory（`/data/models/<org>__<name>`） | Content-Addressed Cache（`HF_HUB_CACHE` + `revision=`） |
| --- | --- | --- |
| **适用主场景** | 课题组单主线基座模型共享、HF 与 ModelScope 双源混用、人工直读配置与权重 | 同一仓库多 `revision`/多步检查点对比、严格锁定上游 commit SHA 审计 |
| **磁盘与版本特性** | 目录直观无哈希嵌套；多版本并存需另起目录名（`--name`）且不跨版本去重 | `blobs/` 内容寻址自动跨分支共享未变分片，天然防原地覆写污染 |
| **离线加载方式** | 只传绝对路径 `from_pretrained("/data/models/<org>__<name>")` | 设 `HF_HUB_OFFLINE=1`，调用 `from_pretrained(repo_id, revision="<sha>")` |

## 2. CLI 工具链与传输协议配置

用 `uv tool` 在隔离环境中安装双源 CLI（可执行文件自动暴露于 `~/.local/bin`）：

```bash
uv tool install huggingface_hub
uv tool install modelscope-hub   # CLI 可执行文件拆分在 modelscope-hub 包中，而非裸 modelscope
hf --version && modelscope --help
```

按宿主机实际网络边界配置传输环境变量：

- **存储根与缓存分离**：设 `HF_HOME=/data/hub/hf`（即 `HF_HUB_CACHE=/data/hub/hf/hub`）、`MODELSCOPE_CACHE=/data/hub/ms`。`/data/hub` 为可清理下载缓存，扁平模式下的 `/data/models` 与 `/data/datasets` 为持久构件目录。
- **Xet 协议按端点条件开关**：直连官方 `https://huggingface.co` 时保持 Xet 默认开启以享受块级高吞吐传输；仅当 `HF_ENDPOINT` 指向 `https://hf-mirror.com` 等不支持 Xet 鉴权反代的镜像站时，才设置 `HF_HUB_DISABLE_XET=1` 回退标准 HTTP（避免 `401 Unauthorized`）。[scripts/dl](scripts/dl) 已内置该条件判断。
- **高带宽直连加速（`hf_transfer`）**：在千兆/万兆直连或兼容对象存储网关上，可执行 `uv tool install --with hf_transfer huggingface_hub` 并导出 `HF_HUB_ENABLE_HF_TRANSFER=1` 跑满带宽（遇到内网代理断流时关闭以恢复断点容错）。

## 3. 下载与确定性加载

### 扁平实体目录模式（使用 [scripts/dl](scripts/dl)）

将 `repo_id` 中的 `/` 映射为 `__`（如 `ZhipuAI/GLM-4.7-Flash` → `/data/models/ZhipuAI__GLM-4.7-Flash`）：

```bash
install -Dm755 skills/accel/model-datasets/scripts/dl ~/.local/bin/dl
dl hf meta-llama/Llama-3.1-8B-Instruct
dl ms ZhipuAI/GLM-4.7-Flash --revision master
dl hf HuggingFaceH4/ultrachat_200k --type dataset
```

### Python 加载契约（区分原始数据集与预处理 Arrow 目录）

```python
from datasets import load_dataset, load_from_disk
from transformers import AutoModelForCausalLM, AutoTokenizer

model_dir = "/data/models/ZhipuAI__GLM-4.7-Flash"
tokenizer = AutoTokenizer.from_pretrained(model_dir, local_files_only=True)
model = AutoModelForCausalLM.from_pretrained(model_dir, local_files_only=True)

# 原始下载的数据集目录（Parquet/JSONL/Arrow 脚本仓）用 load_dataset：
raw_ds = load_dataset("/data/datasets/HuggingFaceH4__ultrachat_200k")
# 经 dataset.save_to_disk() 产出的预处理 Arrow 目录必须用 load_from_disk：
tokenized_ds = load_from_disk("/data/datasets/ultrachat_200k__tokenized_4k")
```

## 4. 验收准出条件（Done when）

- [ ] `df -h /data` 确认指向高容量数据卷而非系统根分区，且 `/data/models`、`/data/datasets`、`/data/hub` 权限正确。
- [ ] `dl hf hf-internal-testing/tiny-random-gpt2` 实测拉取成功、能以 `local_files_only=True` 离线读取 `config.json`，并在冒烟后清理测试目录。
- [ ] `HF_HUB_DISABLE_XET=1` 仅在使用不支持 Xet 的镜像端点时生效，直连官方源未无故禁用 Xet。

## Rejected framings

- **无论是否走镜像站都全局硬写 `HF_HUB_DISABLE_XET=1`**：直连 Hugging Face 官方源时禁用 Xet 会平白损失块级并发与去重带宽。
- **把预处理 `save_to_disk()` 产物传给 `load_dataset()`（或反之）**：两者目录元数据格式（`dataset_info.json` + `state.json` vs 原始数据分片）互不兼容。
- **在训练脚本里直接写裸 `repo_id` 依赖计算节点实时联网拉取**：无 `local_files_only=True` / `HF_HUB_OFFLINE=1` 与 `revision` 锁定时，多机作业极易因节点断网、限流或上游静默更新权重而失败。
