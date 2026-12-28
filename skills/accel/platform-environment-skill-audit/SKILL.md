---
name: platform-environment-skill-audit
description: "算力平台 Skill 与集群文档发布前安全脱敏审计（仅手动或回流前触发）：结合 gitleaks/trufflehog/detect-secrets 与确定性宿主机指纹检索，隔离入仓资产与仅留本机档案。"
disable-model-invocation: true
---

# Platform Environment Skill Audit

发布算力平台文档的核心门禁是**用成熟静态密钥扫描器加确定性主机指纹规则做机械拦截，并按四级所有权分类（`portable / local-platform / workload / sensitive`）裁决去留**：可迁移的厂商标准路径原样保留，绑定单机的事实迁入宿主机本地档案（`never upstreamed`），凭据与私密源彻底清除。

## Glossary

- **`portable`（跨机可迁移事实）**：同平台任意合规机器皆成立的厂商标准路径（如 `/usr/local/Ascend`、`/opt/rocm`）、官方包名、公开索引 URL 与带核验日期的版本兼容元组，允许进入 **`upstreaming path`**。
- **`local-platform`（宿主机绑定事实）**：仅对单台服务器或特定集群队列成立的主机名、挂载卷名、共享缓存路径、队列分区与本地环境清单，只准留在 `.agents/host-profile.md` 或本机 `<host>-environment` 档案（**`never upstreamed`**）。
- **`workload`（特定项目负载事实）**：单一实验仓库的检查点路径、分支名、模型权重名与评测批次记录，归项目自身文档维护。
- **`sensitive`（严禁公开的敏感凭据）**：API Token、网关 Key、Cookie、带鉴权参数的内网镜像 URL、SSH 别名/端口与跨用户私有目录路径。

## 1. 成熟密钥扫描器 + 确定性宿主机指纹双轨扫描

对待审计目录及其相对链接可达的所有脚本、模板与参考文件，依次执行工具扫描与主机指纹匹配，不单靠肉眼通读：

```bash
TARGET_DIR="${1:?specify skill or doc directory}"

# 1) 优先调用成熟密钥扫描器（按本机已安装工具执行，覆盖高熵密钥、Token、私钥头与 URL 内嵌凭据）
if command -v gitleaks >/dev/null 2>&1; then
  gitleaks detect --no-git --source "$TARGET_DIR" -v
fi
if command -v trufflehog >/dev/null 2>&1; then
  trufflehog filesystem "$TARGET_DIR" --only-verified=false --fail
fi
if command -v detect-secrets >/dev/null 2>&1; then
  detect-secrets scan "$TARGET_DIR"
fi

# 2) 确定性宿主机指纹与内网拓扑检索（hostname / $USER / 个人家目录 / RFC1918 私网 IP / 调度器队列痕迹）
HOST_PAT="$(hostname -s 2>/dev/null || echo 'UNKNOWN_HOST')"
USER_PAT="${USER:-UNKNOWN_USER}"
grep -rnE "(/home/[a-z0-9_.-]+/|C:/Users/[A-Za-z0-9_.-]+/|192\.168\.[0-9]+\.[0-9]+|10\.[0-9]+\.[0-9]+\.[0-9]+|172\.(1[6-9]|2[0-9]|3[0-1])\.[0-9]+\.[0-9]+|${HOST_PAT}|${USER_PAT})" "$TARGET_DIR" || true
```

若本机未安装 `gitleaks`、`trufflehog` 或 `detect-secrets`，必须在审计结论中显式披露未运行的扫描器，并额外检索 `api_key|secret|token|password|cookie|authorization|sk-` 等敏感字面量与软链跨用户指向（`find "$TARGET_DIR" -type l -ls`）。

## 2. `accel-*` 与 `kb-*` 入仓路径（`upstreaming path`）裁决规则

审计本仓 `accel-platform-install`、`accel-pytorch-python`、`accel-pytorch-code-porting`（含 `references/<vendor>.md`）与 `kb-accel-sdk` 时，严格区分厂商标准与单机状态：

- **保留厂商标准具体值（拒绝过度占位符化）**：官方默认前缀（如 `/usr/local/Ascend/ascend-toolkit`）、精确包名（如 `mccl-s5000`、`torch_npu`）、公开镜像源与真实报错符号属于 `portable` 级高价值锚点，不得删改成模糊空话。
- **剥离宿主机绑定指纹（迁往 `never upstreamed` 层）**：真实用户名、`/home/<具体用户>/`（一律改为 `$HOME/` 或 `/home/<user>/`）、服务器主机名、LVM 裸设备名、实验日志中的 PID/Slurm Job ID，以及未经目标环境实测却直接照搬他机的“本地未安装/已安装”瞬态描述，必须从入仓文件中移除；确需留存的本机状态迁入宿主机 `.agents/host-profile.md`（参见 [`accel-skill-template`](../accel-skill-template/SKILL.md)）。
- **版本与性能证据必须带条件边界**：所有实测版本元组或评测记录（如 `kb` 组案例）须标明核验日期、硬件卡型与 SDK 版本，区分动态链接通过、单卡计算通过、多卡通信通过与真实业务验收。

## 3. 交付准出条件（Done when）

- [ ] 密钥扫描器（如 `gitleaks detect --no-git`）与确定性宿主机指纹检索在修改后复跑通过，零 `sensitive` 凭据（彻底删除而非仅遮盖半截字符）。
- [ ] 入仓文件（`upstreaming path`）中零具体个人家目录、服务器主机名、RFC1918 私网 IP、作业 PID 及未注明来源日期的他机状态断言。
- [ ] 宿主机专属路径与环境清册已妥善隔离至本机档案（`never upstreamed`），且所有软链无悬空或指向他人私有目录。

## Rejected framings

- **靠手写几条简单正则替代 `gitleaks` / `trufflehog` / `detect-secrets`**：自造规则极易漏检 Base64/URL 内嵌凭据、云厂商特定前缀密钥与私钥块；成熟扫描器与主机指纹检索必须配合使用。
- **把厂商标准路径也当成“路径泄露”打码**：把 `/usr/local/Ascend/nnal/atb/set_env.sh` 抹成 `/path/to/vendor/script` 只会让文档丧失可执行性。
- **把专用宿主机本地档案改成含糊的通用建议并推入公共仓**：宿主机档案的价值恰在于精确绑定单机，正确做法是保持其 `never upstreamed` 隔离属性。
