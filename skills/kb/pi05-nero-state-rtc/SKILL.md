---
name: pi05-nero-state-rtc
description: "课题组具身智能知识库配方（kb）：在 16 自由度 NERO 双臂机器人上微调与核验 OpenPI π0.5 策略，涵盖本体感知离散分箱编码（Discretized Bin Index）、训练期实时动作分块（Training-Time RTC / RTC50）、后缀重加权流匹配损失、预检冒烟与检查点重载一致性校验（Pre-flight Smoke Check & Checkpoint Reload Parity）。"
---

# $\pi_{0.5}$ (`OpenPI`) on NERO: Discrete State & Training-Time `RTC50` Recipe

本知识库条目沉淀课题组在 16-DoF NERO 双臂机械臂上微调 $\pi_{0.5}$（[`OpenPI`](https://github.com/Physical-Intelligence/openpi)）的完整算法与工程契约：**将连续本体状态映射为文本流离散化分箱索引（Discretized Bin Index），并在流匹配训练的每个微批内按 50% 无前缀（`d=0`）与 50% 干净示范前缀（`d ∈ 1..8`）联合优化后缀重加权速度场损失（`RTC50`）**，使实机推理在存在通信/计算延迟 $d$ 时仍能跨动作块平滑衔接，全程锁定 **10 步去噪契约（`num_steps=10`）**。

已有检查点需要做跨动作块续接或三路开环误差拆解时，直接跳转 [open-loop.md](references/open-loop.md)。未经明确算力与实验授权前仅作只读代码与公式核验。

## Glossary

- **Discretized Bin Index（离散化分箱索引）**：将分位数归一化后的 16 维本体状态 $z \in [-1, 1]$ 均匀离散为 `0..255` 整数索引并拼入 VLM 文本提示（`Task: <prompt>, State: <bins>;\nAction: `）。
- **Training-Time Real-Time Action Chunking（`RTC50`）**：在 16 帧动作块训练批中，严格令一半样本无条件预测（$d=0$），另一半样本以 $d \in \{1,\dots,8\}$ 帧零噪声真实动作作为条件前缀（$t_i=0, \forall i<d$），且损失仅对后缀 $16-d$ 帧按 $\frac{16}{16-d}$ 重加权求均值。
- **Action Chunk & Re-planning Horizon（动作块与重规划窗口）**：单次固定输出 16 帧动作（与去噪步数无关），按执行窗口（如 8 帧）与推理延迟 $d$ 通过 `rtc_prev_actions` 衔接在途动作块尾部。
- **Pre-flight Smoke Check & Checkpoint Reload Parity（预检冒烟验证与检查点重载一致性）**：正式起训前在目标硬件跑 3 步真实数据、保存并在全新进程重载，核验梯度有限、`RTC50` 延迟直方图精确、`FP32` 主权重确实累积更新且重载输出一致。

## 1. 四项核心实现契约自检

审计代码库（配置、数据变换、训练循环、`forward` 与 `sample_actions`）时先排除四类常见伪实现：

| 审计维度 | 合格判定条件 | 典型伪实现陷阱 |
| --- | --- | --- |
| **State 真实进入主干** | 固定图像、指令与初始噪声，改变 **Discretized Bin Index** 后文本 token 与模型内部归一化动作预测同步改变 | 模型内部忽略 state，仅在后处理把预测关节增量加回当前物理关节角 |
| **精确 `RTC50` 延迟分布** | 每张卡微批内 `d=0` 严格占 `1/2`、`d=1..8` 平分剩余 `1/2`，且同一批延迟张量显式传入 `forward` | 仅设 `rtc_max_delay=8` 做 `0..8` 均匀采样（导致 `d=0` 仅占 `1/9`） |
| **干净前缀与后缀损失** | 前缀帧 $i < d$ 满足 $t_i = 0, x_i = a_i$，后缀 $i \ge d$ 共享流时间 $t$，且损失乘 $\frac{16}{16-d}$ | 仅有推理期梯度引导队列，或直接将零屏蔽后的 16 帧求和除以 16（低估长前缀样本） |
| **去噪步数锁定 `10`** | 策略构造、检查点重载校验与开环评测脚本均显式运行 `num_steps=10` | 调用方传参 `num_steps=5` 静默覆盖模型默认配置 |

## 2. 观测、本体状态分箱与 16 帧动作块对齐

1. **三路视觉与指令预处理**：每帧读取 `third_person`、`left_wrist`、`right_wrist` 三路 RGB（各自等比缩放补边至 `224×224`，保留全部 768 个视觉 token）、`observation.state` 与原始任务指令（清理首尾空白并将下划线/换行转为空格）。
2. **16-DoF 物理排布与夹爪量纲核验**：向量固定按 `[左 7 关节, 左夹爪(idx=7), 右 7 关节, 右夹爪(idx=15)]` 排列。NERO 常见采集数据中夹爪 state 为 `0..0.1` 物理开度，而动作指令为 `0`（闭）/ `1`（开）绝对量；接入前先从数据集与控制器核实单位，严防对已含分位数归一化的管道重复除以 `0.1`。
3. **关节相对增量与段尾边界**：从时刻 `s` 截取本 episode 内 `action[s : s+16]`（不足 16 帧时重复本段末帧，绝不跨段拼接）；14 个臂关节目标均减去同一个起始 `state[s]`，下标 `7, 15` 两路夹爪保持绝对指令不变。
4. **分位数统计与 256 级离散分箱**：从 Base 新训时，在训练集全量 `N` 个起点状态与 `16N` 行动作窗口上分别逐维统计 `q01`、`q99`（随检查点持久化分发）。
5. **文本编码与 32 维对齐**：按 $z = 2(x - q_{01}) / (q_{99} - q_{01} + 10^{-6}) - 1$ 线性变换，对 16 维 state 用 `np.digitize(z, np.linspace(-1, 1, 257)[:-1]) - 1` 计算 **Discretized Bin Index**，编码 `Task: {prompt}, State: {bins};\nAction: `（确认 200 个文本位置无截断），并将连续 state 与动作右侧补零至 32 维。

## 3. 每卡 `RTC50` 流匹配构造与后缀损失核算

要求单卡微批大小可被 `16` 整除（例如单卡 `32` 条时构造 `([0]*8 + list(range(1, 9))) * 2` 并每步随机打乱，实现单卡 `d=0` 共 16 条、`d=1..8` 各 2 条；8 卡全局批量 `256` 时分别为 `128` 条与各 `16` 条）。

对每条 16 帧示范动作块 $a$ 采样标量流时间 $t = 0.999 \cdot \text{Beta}(1.5, 1) + 0.001$：前缀帧 $i < d$ 令 $t_i = 0$（直接输入含双夹爪在内的真实干净示范前缀），后缀帧 $i \ge d$ 令 $t_i = t$，构造加噪输入 $x_i = (1 - t_i) a_i + t_i \epsilon_i$ 与目标速度场 $\epsilon - a$（逐帧时间条件一并送入动作专家）。可用以下纯标准库脚本离线对表项目损失实现：

```python
from collections import Counter
from math import isclose

delays = ([0] * 8 + list(range(1, 9))) * 2
assert Counter(delays) == {0: 16, **{d: 2 for d in range(1, 9)}}
for d in range(9):
    elem_mse = [100.0] * d + [1.0] * (16 - d)
    suffix_loss = sum(e * 16 / (16 - d) for i, e in enumerate(elem_mse) if i >= d) / 16
    assert isclose(suffix_loss, 1.0)
```

## 4. 昇腾 910B 已验证微调配方与门禁（Done when）

以下为课题组在 `8 × Ascend 910B` 上验证通过的 PyTorch 全量微调基线（跨硬件迁移时保持数学契约不变并重验吞吐与精度）：

- **规模与采样**：从官方 $\pi_{0.5}$ Base（`step 0`，`pi05=True, discrete_state_input=True, rtc_max_delay=8`）起训；30 Hz 逐帧采样，`seed=42`，DDP 每轮 `set_epoch` 并丢弃不整除尾批；`8 × 32 = 256` 全局批量，共 `30,000` 步，每 `10,000` 步保存检查点。
- **混合精度与 `FP32` 主权重**：`BF16` 前反向计算 + 各 rank 维护 **`FP32` 主权重与 AdamW 状态**（$\beta=(0.9, 0.95), \epsilon=10^{-8}, \text{weight\_decay}=10^{-10}$），DDP 梯度规约后全局裁剪 `1.0`，更新后再回写广播 `BF16` 计算权重。
- **余弦学习率调度**：零起点步号 $s < 1000$ 时线性预热 $2.5\times 10^{-5} \cdot (s+1)/1001$，随后余弦衰减 $2.5\times 10^{-6} + 1.125\times 10^{-5}(1 + \cos(\pi(s-1000)/29000))$。

- [ ] **Pre-flight Smoke Check & Checkpoint Reload Parity**：真实示范跑通 3 步并保存至独立输出目录，核实 loss/grad 有限、每卡 `RTC50` 计数精确、`FP32` 主权重相对初值确有累积变化，且新进程严格重载后在固定噪声下 `d=0` 与 `d=1, 8` 前缀保持性符合契约。
- [ ] **30k 终验门禁**：核对权重、配置与 `q01/q99` 统计文件配套；抽取 8 条前 8 帧含夹爪开合切换的真实样本，在固定噪声与 `num_steps=10` 下对比 `d=0` 与 `d=8`：确认 `[8, 16, 32]` 预测有限、`d=8` 前 8 帧精确等于输入前缀且后 8 帧随前缀变化而改变。
- [ ] 需要开环轨迹量化对比时，已按 [open-loop.md](references/open-loop.md) 完成同一示范下的三路提前量对齐评测。

## Rejected framings

- **仅看 `BF16` 计算权重单步数值未变就断定梯度断流**：在 `2.5e-6` 尾段学习率下，微小更新可能低于 `BF16` 尾数间距，必须检查 `FP32` 主权重与优化器动量是否在持续累积。
- **不核对余弦调度位置就从 `30,000` 末步检查点直接“续训”新数据**：末步学习率已锁死在谷底 `2.5e-6`，未重置或重对齐调度器会导致后续微调几乎停滞。
- **在计算关节相对动作时减去未来各帧的 `state[s+k]`**：推理期机器人无法预知未来本体状态，整个 16 帧窗口的 14 个关节必须统一减去当前起始帧 `state[s]`。
