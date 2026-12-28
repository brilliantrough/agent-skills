# 跨动作块衔接与三路开环评测规程（Action Chunk Handover & Open-Loop Evaluation）

本规程用于对已完成训练期 `RTC50` 微调的 $\pi_{0.5}$ NERO 策略（见 [`SKILL.md`](../SKILL.md)）执行在途动作块续接校验与离线开环误差拆解。评测全程固定 **`num_steps=10`**（使用 OpenPI 风格接口时显式传入 `sample_kwargs={"num_steps": 10}`），并校验检查点随附的 `q01/q99` 统计文件与物理单位。

## 1. 跨动作块平滑衔接契约（Action Chunk & Re-planning Horizon）

记 $t=0$ 时刻输出的**初始动作块（Initial Action Chunk）**为 16 帧 × 16 维物理指令 `first`。当控制器以执行窗口 `H=8` 执行完前 8 帧（`first[:8]`）、在 $t=8$ 采得新观测 `obs8` 且实测推理延迟为 $d=8$ 帧时，**在途动作块（In-Flight Action Chunk）**尚未执行的剩余尾部 `first[8:]` 作为条件前缀送入下一次重规划：

```python
import numpy as np

first = policy.infer(obs0)["actions"]  # Initial Action Chunk: [16, 16]
next_chunk = policy.infer(dict(
    obs8,
    rtc_prev_actions=first[8:].copy(),  # In-Flight tail copy (physical targets incl. both grippers)
    rtc_inference_delay=8,
    rtc_execution_horizon=8,
))["actions"]
np.testing.assert_allclose(next_chunk[:8], first[8:], atol=2e-6, rtol=0)
```

- **坐标系重对齐契约**：`rtc_prev_actions` 传入物理空间绝对目标的**独立副本**（`.copy()`，防止原地减法篡改控制器在途队列，且不同时传入 `actions` 键）。策略内部必须基于当前时刻的新本体状态 `obs8["state"]` 重新计算前 $d$ 帧 14 个关节的相对增量、归一化并补零至 32 维。
- **动态延迟边界**：每轮推理仍输出完整 16 帧，前 $d$ 帧时间条件与速度更新恒为零；新块返回控制器时仅拼接 `next_chunk[d:]`。实机部署按真实控制帧号动态计算 $0 \le d \le \min(8, \text{可用在途前缀帧数}, \text{执行窗口})$。

## 2. 同示范三路对照：分离单步预测误差与队列自回归累积误差

对每个含示范的任务，按 `(length, episode_index)` 升序选取中位下标 `n // 2` 的完整 episode（无示范任务单独列明），锁定每个重规划时刻的随机数种子（如 `[42, episode_index, frame_index]`），在同一检查点与 `num_steps=10` 下运行三组对照：

| 对照组 | 条件前缀输入（`Action Chunk` 模式） | 诊断目的 |
| --- | --- | --- |
| **无前缀组（`d=0`）** | 每个规划帧独立生成 16 帧，不传前缀 | 衡量纯视觉+指令+当前离散本体状态下的开环基准预测误差 |
| **自回归队列组（连续 `d=8`）** | 从第 0 帧初始动作块起，每 8 帧取上一块生成的后 8 帧作 `rtc_prev_actions` | 模拟真实连续重规划，衡量预测偏差沿动作队列的自回归传播 |
| **Oracle 示范前缀组（`d=8`）** | 每 8 帧取当前规划时刻起的 8 帧真实示范动作作前缀（不回写连续队列） | 剥离历史队列累积偏差，单独检验模型对理想前缀的续接能力 |

### 相同预测提前量（Lead-Time）误差对齐公式

自回归队列组在规划时刻 $t$ 实际落地执行的是偏移 $k \in \{8,\dots,15\}$ 的新生成后缀（对应真实时刻 $t+8 \dots t+15$）。因此三组对比 MAE / RMSE 时，**必须统一截取规划帧 $t$ 偏移 `8..15` 的预测与示范 `t+8..t+15` 配对比较**（不能拿逐帧 `d=0` 偏移 `0` 的零提前量预测与延迟 8–15 帧的预测混比）：

```python
length = 27
plan_frames = range(8, length - 8, 8)
eval_targets = [t + k for t in plan_frames for k in range(8, 16) if t + k < length]
assert eval_targets == list(range(16, length))  # 精确覆盖第 16..26 帧（含不足 8 帧的段尾）
```

- **分部位原单位汇报**：分别输出左臂 7 关节、右臂 7 关节与双臂 14 关节的物理单位 MAE、RMSE 及匹配帧数（跨任务汇总时 MAE 按有效目标帧数加权，RMSE 按均方误差加权后再开方）；两路夹爪（以 `< 0.5` 判闭合）在全轨迹独立统计开合状态不符帧数与切换时刻偏差。

## 3. 工件缓存溯源与判读准出条件（Done when）

- [ ] 预测缓存目录按 `(检查点步数, 数据与统计版本, episode 标识, num_steps=10, 队列策略, 随机种子)` 唯一区分；历史 `num_steps=5` 数据绝不混入 `10` 步汇总表，绘图完整保留原始任务 `prompt`（含大小写与下划线）。
- [ ] `np.testing.assert_allclose` 已验证 `next_chunk[:d]` 与输入 `rtc_prev_actions` 在 `atol=2e-6` 内严格一致。
- [ ] 若出现“自回归队列组误差显著大于 Oracle 示范前缀组”，已优先核查 `rtc_prev_actions` 是否误传了归一化前后的错位坐标或切块帧号偏移。

## Rejected framings

- **把逐帧 `d=0` 的第 0 帧即时预测与连续 `d=8` 的第 8–15 帧远期预测直接比 MAE**：预测提前量相差 8–15 帧，不对齐 `t+8..t+15` 会产生偏向 `d=0` 的虚假优势。
- **直接传递未 `.copy()` 的在途动作数组引用作为 `rtc_prev_actions`**：策略内部的关节相对差分原地运算会直接污染外部待执行队列。
- **将离线示范开环 MAE 低直接宣称为真机闭环任务成功率**：开环评测始终输入专家示范图像与本体轨迹，无法反映闭环接触动力学与分布外纠偏能力。
