# 条件化质量规则配方

以下六类配方按项目真实痛点按需选用，套件不下发一刀切默认禁令。每条落地规则在项目配置或规范中写清：**防止的故障 → 适用范围 → 正向写法 → 机器检查方式 → 合法豁免边界**。工具选型见 [static-checks.md](static-checks.md)。

## 1. 注释与临时补丁

**防止的故障**：注释把脆弱绕路（如硬编码 `sleep`、吞异常、绕过公共接口）合理化，诱导后续 Agent 照抄扩散。

**正向结构**：先修状态同步或事件契约（如用 `await view.ready` 替代 `setTimeout(..., 100)`），再删掉自我辩护与复述代码的废注释。注释只承载代码无法自述的外部协议限制、物理单位、论文/算法出处与开源许可证。项目采用 pstack 时按 [pstack.md](pstack.md) 的 `no-comments` 双文件补丁执行（`steady-do` Fast-Path 单会话内直接按同一标准清理，不额外拉 Comment Sicko 子代理）。

### 毒害性诊断守卫与投机防御（唯一完整判据源：默认删除，保留举证）

本节是全套件对投机防御、一次性自证脚手架与**热路径非语义诊断守卫（Hot-Path Synchronous Assertions）**的唯一完整判据源，供 `unslop-changes` 与 `consolidator` 单点引用：

- **默认删除对象**：
  1. **内部重复防御**：外部输入已在信任边界按 **Parse, Don't Validate** 解析为可信类型后，内部调用链上重复的判空、类型断言、无真实消费者的兼容回退与不可达分支；
  2. **一次性伪安全自证产物**：Agent 临时生成的 `hash`／字节 diff／`manifest`／`inventory`／自检脚手架（正式包管理 lockfile 与发布构建清单属项目资产，不在此列）；
  3. **热路径非语义同步守卫**：训练/推理/高频循环内每步执行的 `isnan`／`isinf`／`isfinite`、触发 Host-Device 同步阻塞的 `.item()` 体检、只抛错不恢复的运行时 `assert`（既打断 Graph Capture / `torch.compile`，又诱导后续优化 Agent 因现状锚定而不敢消融）。
- **先查消费者再动手（Chesterton's Fence）**：用途不明时先追踪返回值消费者或构造最小区别性反例，确认其不参与正常控制流后再清理。
- **唯一合法保留依据**：有明确源码或契约证据证明其承担① **正常路径数学/控制流语义**（如异步 AMP `GradScaler` 检测梯度溢出以动态跳步并缩放 scale）；② **外部不可信输入、权限与路径穿越边界**；③ **不可逆数据防损、完整性校验或真实故障恢复**；④ **无障碍、硬件校准、许可证或带明确升级触发条件的 `shortcut: <限制>, <何时升级>`**。“本来就有”“防万一”“报错更早”不构成保留依据。
- **抽检降频与人类裁决**：确需保留传染性数值故障监控（如长训梯度发散）时，迁至离线回归、debug 开关或每 $N$ 步／日志／checkpoint 边界异步抽检；凡移除、降频或开关化原有守卫，交付时单列《守卫改动与风险清单》（位置、实测收益、可能延迟暴露的异常）交人类最终裁决。

## 2. 依赖方向与模块边界

**防止的故障**：核心域反向依赖 UI / CLI / 宿主适配层、跨进程非法深导入（如 Electron `renderer` 直接导入 `electron-main/db`）、循环依赖，或公共 `core/` 反向依赖某个实验目录 `experiments/*`。

**正向结构**：按 **Dependency Rule** 与 **Functional Core, Imperative Shell** 规定单向依赖（如 `adapters -> core`，`experiments/* -> core`），并通过 **`tach` / `import-linter`（Python）** 或 **`dependency-cruiser` / `eslint-plugin-boundaries`（JS/TS）** 固化为可执行的 **Architectural Fitness Functions**。

## 3. API 形状与状态建模

**防止的故障**：布尔开关组合爆炸（如 `save(path, true, false)`）、**Primitive Obsession**、隐藏初始化顺序或配置键拼错静默回退。

**正向结构**：遵循 **Make Illegal States Unrepresentable** 与 **Deep Modules**——用辨识联合类型（Discriminated Unions）/ 枚举替代多布尔标志，在边界用 Schema（`Pydantic` / `Zod`）严格拒绝未知字段，资源获取与释放绑定唯一生命周期 owner（Context Manager / ` Disposable`）。

## 4. 同源重复与单一事实源（SSOT）

**防止的故障**：同一业务规则在多宿主或多脚本中手写多份副本并逐渐漂移。

**正向结构**：先区分“真正共同演化的同源契约”与“碰巧公式相似的独立实验探索”（用 `jscpd` 找克隆线索，靠语义判同源）。同源逻辑下沉到共享核心或单一生成源，各端 Adapter 只保留薄传输映射，并用同一组契约用例验证各端行为一致。

## 5. 异步生命周期与显式错误传播

**防止的故障**：异常吞没（**Exception Swallowing**：`except Exception: pass; return True`）、悬空 Timer / 未处理 Promise、把用户主动取消（Cancellation）当普通故障盲目重试。

**正向结构**：启用 Linter 拦截裸捕获与悬空异步（如 Ruff `E722`/`BLE001`、TypeScript `@typescript-eslint/no-floating-promises`）；明确区分失败传播、取消退出与有界幂等重试，结合故障注入验证释放路径。

## 6. 工作区整洁与交付资产闭包

**防止的故障**：根目录散落 `debug_v2.py`、`report_final_new.md` 等孤儿脚本，或入口脚本引用了未纳入版本控制追踪的本地私有文件导致他人检出即崩。

**正向结构**：利用 **`knip` / `vulture` / `deptry`** 定期识别无引用死代码与孤儿依赖；临时探针用完即删；对发布/安装入口引用的正式资产建立闭包检查（在干净 Git 索引树中核验正式 stage 0 追踪状态），同时严格保护用户未提交工作、原始实验数据与私密配置。
