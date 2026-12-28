# 可视化时间线交付：归一化与 Perfetto 查看流程

**仅在用户明确提出“想看 timeline / 导出 Perfetto / 给我可视化 trace 文件”时触发本交付流程。** Agent 日常性能诊断直接通过 `Perfetto Trace Processor`、`HTA`、`nsys stats` 或 `msprof_analyze` 程序化完成，无需每次都导出人工查看包。

## 1. 选定匹配的原始 Trace 产物

- 优先复用当前目标版本已采集的短窗口原始 Trace，核实模型／算子版本、输入形状／`batch_size`、物理卡号与阶段范围（如 Prefill + 4 步 Decode，或稳态 2 个训练更新步），不仅凭文件修改时间盲取最新文件。
- 常见原始文件路径：NVIDIA / 通用 PyTorch 为 `export_chrome_trace` 产出的 `.json`（或 `.json.gz`）；昇腾 `torch_npu.profiler` 为 `ASCEND_PROFILER_OUTPUT/trace_view.json`；原生 `msprof` 为 `mindstudio_profiler_output/msprof_*.json`。
- 若尚无对应窗口 Trace，在授权范围内对已暖机的代表性短片段补采一次（默认关闭重型 `with_stack` 与全量 `profile_memory`），不为导出可视化启动全量长跑。

## 2. 昇腾时间戳与 Flow ID 兼容归一化

标准 Chrome Trace 或原生 Perfetto 文件可直接交付。部分昇腾 profiler 导出的 JSON 存在字符串型绝对大时间戳（float64 精度丢失导致微秒事件粘连）及超大整数 Flow ID 渲染失灵问题，可调用 `kb-accel-sdk` 组归档的零依赖归一化脚本 `assets/normalize_ascend_trace.py` 转换：

```bash
KB_ACCEL_DIR="${KB_ACCEL_DIR:-$HOME/.agents/skills/kb-accel-sdk}"
python3 "$KB_ACCEL_DIR/assets/normalize_ascend_trace.py" \
  "$SOURCE_TRACE" "$RUN_DIR/model-decode4-candidate.perfetto.json"
```

- **精确时间平移**：在 `Decimal` 高精度域统一计算相对最小非元数据起点的偏移 `t' = t - t0`（单位微秒 `us`），单文件内所有卡与主机线程共用同一时间原点，并将原绝对起点保存在 `ascendTimestampOriginUs` 字段。
- **Flow 拓扑保真**：按 `(cat, scope, id)` 将跨轨道关联重映射为连续小整数 ID，不篡改事件时长、不伪造缺失端点、不覆盖原始输入文件（输出路径已存在时自动报错拒绝覆盖）。
- **交付前校验**：确认输出事件总数、核心设备流轨道与微秒时间跨度正常，再用语义清晰的文件名（含模型、批次、阶段与候选版本）连同打开方式一并交给用户：下载文件后访问 `https://ui.perfetto.dev/` 点击 **Open trace file** 即可离线浏览，无需额外部署可视化服务端。

## 3. 短窗口补采最小代码模板

### 昇腾 `torch_npu.profiler` 短窗口采集

将模型加载、输入构造与暖机放在采集块外，仅包裹 `2–4` 个稳态步：

```python
import torch
import torch_npu

torch.npu.synchronize()
with torch_npu.profiler.profile(
    activities=[torch_npu.profiler.ProfilerActivity.CPU, torch_npu.profiler.ProfilerActivity.NPU],
    on_trace_ready=torch_npu.profiler.tensorboard_trace_handler(run_dir),
    record_shapes=False,
    profile_memory=False,
    with_stack=False,
    experimental_config=torch_npu.profiler._ExperimentalConfig(
        profiler_level=torch_npu.profiler.ProfilerLevel.Level0,
        aic_metrics=torch_npu.profiler.AiCMetrics.AiCoreNone,
        export_type=torch_npu.profiler.ExportType.Text,
    ),
):
    for step in range(4):
        with torch.profiler.record_function(f"step_{step}"):
            run_step()
    torch.npu.synchronize()
```

### 免改源码的应用级 `msprof` 采集

针对短驱动脚本（`short_driver.py`），可在已激活 CANN 环境下直接采集 ACL 与 Runtime 轨道：

```bash
msprof --output="$RUN_DIR/profile" --task-time=l1 --ascendcl=on --runtime-api=on python3 short_driver.py
```

参考规范：[Ascend PyTorch Trace 精度修复 PR #156](https://github.com/Ascend/pytorch/pull/156)、[Perfetto Trace 格式文档](https://perfetto.dev/docs/getting-started/other-formats)。
