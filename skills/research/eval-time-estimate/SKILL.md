---
name: eval-time-estimate
description: "全量基准评测耗时预估：基于评测器原生先导开关分层试跑（Stratified Pilot Profiling）与算力下界互证，分报暖态吞吐与冷启动开销。Use when estimating full benchmark runtime or ETA from a short pilot run."
---

# Benchmark Runtime Estimation

全量基准评测耗时预估是**在生产评测 CLI 上的分层先导剖析（Stratified Pilot Profiling）与硬件算力下界交叉核验**。只缩减完整作业抽样规模、不篡改计算语义或另写带私有拆批／GC 的旁路脚本，将**摊销冷启动／JIT 图捕获开销（Amortized Cold-Start Overhead）**、**暖态稳态耗时（Warm Steady-State）**与**动态形状缓存未命中缺口（Dynamic Shape Cache Miss）**分层建账，并以 `FlopCounterMode` / **Roofline** 理论下界拦截异常缓存命中与静默回退。

加速路径选型依赖 [`pytorch-perf-tuning`](../pytorch-perf-tuning/SKILL.md)（已有适用证据直接复用，不借估时重开算子研发）。抽样与外推公式见 [measurement-and-extrapolation.md](references/measurement-and-extrapolation.md)，常见失效与算例见 [pitfalls-and-example.md](references/pitfalls-and-example.md)。本流程仅执行有界短测，不自动启动全量评测。

## Phase 1: 锁定生产评测入口与算力理论下界

- **直跑生产评测器原生先导开关**：优先使用评测框架自带的子集限流参数——如 **`lm-evaluation-harness --limit N`**、**`lighteval`** 样本上限、**`vLLM benchmarks`** 或 **`genai-perf`**——在同一生产 CLI 入口测量，不另写夹带私有拆批或手动清缓存的平行探针脚本。
- **Roofline / FLOPs 下界互证**：对代表性单批次用 **`torch.utils.flop_counter.FlopCounterMode`**（或参数量×有效 token 加上 KV Cache 读写字节）估算设备硬件 **Roofline** 理论耗时下界。若实测耗时逼近零或反常低于物理下界，立即排查是否误命中了跳过模型前向的旧响应／评分缓存。
- **界定冷暖场景范围**：明确本次排期针对“已暖机进程内评估”、“已有量化／编译工件启动新进程”还是“真正首次冷启动（含校准与编译）”；未实测的阶段单列缺口，不默认记为零。

- [ ] 已锁定与未来全量完全一致的生产 CLI 入口、模型配置与目标冷暖场景。
- [ ] 已隔离会跳过模型计算的响应结果缓存，并通过单批吞吐／Roofline 下界核实前向真实执行。

## Phase 2: 完整作业规划与分层先导抽样

按评测器真实调度粒度规划全量作业数 $J_h$，再抽取小规模完整批次（详见 [measurement-and-extrapolation.md](references/measurement-and-extrapolation.md)）：

- **对齐真实调度单位**：将原始题目数、上下文去重后的似然请求数与模型实际 `forward` / `generate` 批次严格分清；自回归生成必须按**完整 Batch** 抽测（单批墙钟由批内最长提示、批内最大实际解码步数、EOS 分布与 padding 共同决定，不可用单题平均生成长度乘批次数替代）。
- **分层覆盖主体与边界（Stratified Pilot Sampling）**：可在 CPU 上先构建完整分词请求与分桶计划，按任务计算形态（似然打分 vs 自回归生成）及提示长度分位数分层抽取少量完整作业 $m_h$，并单独核验高风险最长上下文与非整除**尾批（Remainder / Tail Batch）**是否触发图回退或重编译；不截断长提示、不改小 `max_new_tokens`。

- [ ] 各分层全量完整作业数 $J_h$、抽样作业数 $m_h$ 与分层权重清晰可查。
- [ ] 抽样完整保留原协议长度分布、few-shot 构造、生成步数上限与尾批形态。

## Phase 3: 跨批显存稳态与渐进碎片排查

在同一进程、显式绑定的空闲设备（`*_VISIBLE_DEVICES`）上连续运行多批代表性重负载，验证长程可完成性（故障对照见 [pitfalls-and-example.md](references/pitfalls-and-example.md)）：

- **拦截跨批渐进堆增长（Progressive Heap Growth & Fragmentation）**：在批次边界同步后记录 `allocated`、`reserved` 与峰值显存。暖机与新形状首次建缓存会带来一次性增长；若**相同形状批次反复执行时 `allocated` 仍单调爬升**，立即排查计算图引用滞留、Hook 泄漏或缓存无限膨胀，绝不靠每批重启进程掩盖泄漏，也不用 `OOM` 崩溃前的几个快批次外推全量可用。
- **内存回收措施同构约束**：`gc.collect()` / `empty_cache()` 仅在定位分配器碎片时做有界验证（`empty_cache()` 不会释放存活引用）；若最终方案依赖周期性回收，该回收操作必须同步合入正式生产评测入口并将耗时计入墙钟。

- [ ] 同一进程内连续多批执行无未解释的 `allocated` 持续增长或 `OOM`，尾批与加速分支命中已核实。

## Phase 4: 冷暖分离计时与分层加权外推

在同一进程经真实生成／评分路径完成至少 1 轮预热后，对同一分层样本块连续计时 $R \ge 2$ 轮，保留各轮原始墙钟 $t_{h,r}$（边界处等待全部参与设备同步，不插 Profiler、不逐 token 同步）：

$$\widehat{T}_{\mathrm{score}} = \sum_{h} \frac{J_h}{m_h} \left( \frac{1}{R} \sum_{r=1}^{R} t_{h,r} \right).$$

- **冷启动开销互斥建账**：将权重加载 $L$、离线工件准备 $P$、数据构建 $D$、**摊销冷启动／JIT 图捕获开销（Amortized Cold-Start Overhead $W$）**与暖态评分 $\widehat{T}_{\mathrm{score}}$ 互不重叠地相加（预热墙钟内已包含的 `capture` 子字段不再二次累加）。
- **单列动态形状缺口**：全量中未遇见的序列形状会触发 **Dynamic Shape Cache Miss**；未实测部分显式记为 `+ U_new`，不默认填 `0`，也不为估时预编译全量形状。
- **敏感性包络交付**：先报点估计与冷暖场景分解，再注明双轮计时波动范围及对生成长度、长尾提示比例与资源争用的敏感性；重要排期结论按需经 [`save-mem`](../../base/save-mem/SKILL.md) 更新项目记录，未获全量授权前到此停止。

- [ ] 连续计时轮次间耗时与显存平稳，冷启动开销、加载准备与暖态评分无漏项、无重复累加。
- [ ] 已交付精确绑定生产 CLI 的总耗时点估计、分阶段明细与未覆盖成本 `U_new` 清单。

## Rejected framings

- **另写夹带私有拆批或手动清缓存的探针脚本，再把测出时间承诺给裸跑公共 CLI 的同事**：探针与生产入口分叉会让全量直接遭遇 `OOM` 或回退慢路径；必须在同一生产评测入口上用原生限流开关实测。
- **缩短 `max_new_tokens`、裁切长上下文，或拿单题平均生成长度乘批次数估算生成时间**：自回归批次受批内最慢结束（最长生成步）样本木桶效应支配，缩减协议长度会严重低估真实墙钟与显存峰值。
- **看到前几个批次很快便在 `OOM` 或泄漏未排查前外推全量，或把全量未见形状的 JIT 编译成本记为零**：渐进显存增长会导致中途崩溃，动态形状未命中会持续支付冷编译税；两者都必须先隔离或单列 `U_new`。
- **把同样本两轮计时的极差称作“抽样统计置信区间”**：同样本重复只反映系统计时抖动，子集抽样误差与长尾生成长度波动须单列敏感性说明。
