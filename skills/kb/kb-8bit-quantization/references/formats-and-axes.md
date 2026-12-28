# 数值格式、定标尺度与统计归约轴

更新日期：2026-10-20。下表码本参数均为**未乘尺度 $\Delta$ 的归一化码本域**；实际张量元素落入哪一精度区间由归一化变换 $z = (x - c) / \Delta$ 决定。

## 1. 核心 8-bit 码本参数与动态范围取舍

| 格式／约定 | 最大有限正值 $F_{\max}$ | 最小正值 | 规格化区间精度特征 | 核心动态范围取舍 |
| --- | ---: | ---: | --- | --- |
| 对称 `INT8`（`-127..127`） | `127` | `1` | 码本固定步长 `1`（原域均匀步长 $\Delta$） | 峰值撑大 $\Delta$ 时，全区间中小幅值同步损失分辨率 |
| `E4M3FN` | `448` | `2^-9` | 3 位显式尾数；最小 normal 为 `2^-6` | 常用幅值段相对精度高，指数跨度小于 `E5M2` |
| `E5M2` | `57344` | `2^-16` | 2 位显式尾数；最小 normal 为 `2^-14` | 动态跨度宽，同指数段相对间距比 `E4M3FN` 粗一倍 |
| `HiFloat8`（`HiF8`） | `32768` | `2^-22` | 变长尾数；`[1/8, 16)` 区间保持 3 位尾数 | 兼顾中段 3 位尾数密度与宽动态尾部，总码点数仍守恒 |

- **变体区分**：有符号 `INT8` 底层编码为 `-128..127`，对称算子常裁至 `-127..127`；FP8 存在 IEEE/OCP `E4M3FN` 与部分硬件早期的 `E4M3FNUZ`（偏置、负零与最大值不同），接入硬件内核前必须核实具体变体。
- **`HiFloat8` 分段尾数精确定义**（令 $e = \lfloor \log_2 |z| \rfloor$）：
  - $|e| \le 3$（即 `[1/8, 16)`）：3 位显式尾数（正区间与 `E4M3FN` 同为 56 个码点，并非比 `E4M3FN` 更密）；
  - $4 \le |e| \le 7$：2 位显式尾数；$8 \le |e| \le 15$：1 位显式尾数；更小幅值直至 $2^{-22}$：0 位显式尾数。
  - 舍入与溢出约定：官方 `HiFloat8` 参考采用 `ties-away` 并在 $|z| \ge 40960$ 置 `Inf`（常见 `FP8` 多为 `ties-to-even`），研究代码做有限饱和限幅时须显式声明与硬件内核的边界差异。
  - 一手来源：Luo 等 [*Ascend HiFloat8 Format for Deep Learning*](https://arxiv.org/abs/2409.16626) 及官方参考仓 [`HiFloat8@7799d8b`](https://github.com/global-computing-consortium/HiFloat8/tree/7799d8b656fe5235ea555c38bce669d5caff60d6)（`hif8_npu/toF8.py`、`hif8_quant_op.h`）。

## 2. 分布直觉的适用边界（近零、伪稀疏与非高斯性）

- 训练后不同层/投影/通道的权重常见偏斜、重尾或多峰分布；把所有通道混画在一张直方图里会掩盖单通道极端值。
- `SiLU`/`GELU` 激活集中在零附近并不等价于精确零值结构化稀疏，且大量近零值在累加、乘大权重、进入 MoE router 或影响极小 logits margin 时仍会累积出可观测误差。
- 评估误差一律回到反量化还原域 $\Delta \cdot R(z)$：按低幅值、主体、峰值分区统计**信号平方能量、误差平方能量与下游层输出误差**，不单看码点密度或元素占比。

## 3. 保留维度 vs 统计归约轴对照表

设线性变换 $Y = X W^\top$，输入激活 $X[B, T, I]$，权重存储布局为 PyTorch 标准 $W[O, I]$：

| 目标张量与定标粒度 | 保留索引（各有独立 scale） | 统计归约维度（求极值/方差的轴） | `scale` 张量形状 |
| --- | --- | --- | --- |
| `A per-token` | `b, t` | `I`（`dim=-1`） | `[B, T, 1]` |
| `A per-channel`（每序列独立） | `b, i` | 序列内有效 `T` | `[B, 1, I]` |
| `A per-tensor`（每序列独立 / 整批共享） | `b` / 无 | `T, I` / `B, T, I` | `[B, 1, 1]` / 标量 |
| `W per-output-channel` | `o` | `I`（即 `W[O, I]` 的 `dim=1`） | `[O, 1]` |
| `W per-input-channel` | `i` | `O`（即 `W[O, I]` 的 `dim=0`） | `[1, I]` |
| `A token-group G` | `b, t, g` | 组内 `G` 个连续 `I` 元素 | `[B, T, ceil(I/G), 1]` |
| `W row-group G` | `o, g` | 组内 `G` 个连续 `I` 元素 | `[O, ceil(I/G), 1]` |
| `KV token/head` | `b, h, t` | `D`（`head_dim`） | `[B, H, T, 1]` |

```python
# PyTorch Linear (W shape: [O, I]) 标准内积维归约：
a_scale_max = X.abs().amax(dim=-1, keepdim=True)  # A per-token -> [B, T, 1]
w_scale_max = W.abs().amax(dim=-1, keepdim=True)  # W per-output-channel -> [O, 1]
```

当分组长度 `G` 不整除 `I` 时，末尾残余组仅统计真实元素；即使底层 kernel 打包要求补零对齐，统计极值、均值与标准差时也必须把补零位置屏蔽在外。

## 4. 一维分组、二维分块与微缩放格式（`group` vs `block` vs `OCP MX` vs `NVFP4`）

“分组量化”在不同文献与推理引擎中指代截然不同的内存与尺度结构，严禁混称：

| 配方名称 | 元素码本 | 共享尺度（Scale）格式 | 真实定标块大小与硬件约束 |
| --- | --- | --- | --- |
| `row-group128` / `token-group128` | `INT8` / `FP8` / `HiFloat8` | 常为 `FP16` / `BF16` / `FP32` | 每行连续 128 个元素共享 1 个浮点尺度 |
| `W block 128×128`（如 DeepSeek/Qwen FP8） | `E4M3FN` | 每二维块 1 个浮点尺度 | **16,384 个权重**共享 1 个尺度（常配 `A token-group128`） |
| `MXFP8`（OCP Microscaling） | `E4M3` 或 `E5M2` | `E8M0`（2 的整数次幂共享指数） | 沿归约维每 **32** 个元素一组（约 `8.25 bit/val`） |
| `MXFP4`（OCP Microscaling） | `E2M1` | `E8M0` | 沿归约维每 **32** 个元素一组（约 `4.25 bit/val`） |
| `NVFP4`（NVIDIA Blackwell） | `E2M1`（`±{0,0.5,1,1.5,2,3,4,6}`） | 每 16 值 `E4M3` 局部尺度 + 张量级 `FP32` 全局尺度 | **16** 元素微块双级定标（约 `4.5 bit/val` + 全局标量） |

- 把 `group_size=32` 传给普通浮点 scale 伪量化并不等价于 `MXFP8`（缺少 `E8M0` 2 幂指数舍入以及矩阵转置/张量并行切分时的 K 轴对齐约束）。
- 核查生产模型配置时必须分别确认 `W`、`A`、`KV` 与豁免层（如 MoE router、线性注意力状态或 `lm_head`），不可由 `W/A` 格式臆断 `KV` 采用了相同分组。一手参考：[NVIDIA NVFP4 技术解析](https://developer.nvidia.com/blog/introducing-nvfp4-for-efficient-and-accurate-low-precision-inference/)。
