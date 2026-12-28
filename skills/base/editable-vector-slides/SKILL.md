---
name: editable-vector-slides
description: 将自包含的 SVG 科研流程图、架构图转换为保留真实文字的矢量 PDF 以及原生可编辑的 PowerPoint PPTX。Use when asked to convert existing SVG/PDF figures to editable PDF/PPTX, preserve editable text and vector shapes, or avoid screenshot-only slides. 新建流程图/幻灯片优先直接用 drawio / ppt-master 生成原生对象。
compatibility: Python 3 with lxml, python-pptx, Pillow, fontTools; rsvg-convert / Inkscape or Chrome/Chromium, LibreOffice, MuPDF mutool and Poppler pdfimages/pdftoppm.
---

# Editable Vector Slides

把已有的静态矢量图（SVG）重建为幻灯片里**原生可编辑的文本框与 DrawingML 几何路径（`<a:custGeom>`）**，拒绝整张位图贴片。

**源头防手搓准则**：如果流程图或架构图由你从零新建，直接调用 **`drawio`** 或 **`ppt-master`** 原生生成可编辑形状；仅当用户提供了外部导出的现成 SVG 需要转入 PDF / PowerPoint 编辑时，才运行本逆向重建管线。

## 1. 按交付目标选最短路径

| 目标产物 | 选用模式 | 核心处理链与边界 |
| --- | --- | --- |
| **仅需矢量 PDF（含可检索真文字）** | `--format pdf` | 优先走 `rsvg-convert -f pdf`（`librsvg`）无损直转，缺省回退无头 Chrome 打印，经 `mutool` 校验文字流与物理尺寸 |
| **原生可编辑 PPTX + 矢量 PDF** | `--format both`（默认） | 若原 SVG 含 `<rect>`/`<circle>` 或 `<use>` 克隆，先经 **`inkscape`**（保留 `<text>`；纯无字图形可用 **`usvg`**）展开为标准路径，再合成 LibreOffice 文本框与原生 DrawingML 曲线 |
| **仅做无损展示，无需逐节点改图** | 直接嵌入 SVG | PowerPoint 原生支持插入 `.svg`（可手动右键“转换为形状”），无需跑重建脚本 |

## 2. 环境准备与执行

脚本路径统一从实际加载的 `SKILL.md` 解析，输出目录必须为**尚未存在的新路径**（防止覆盖用户原稿）：

```bash
SKILL_DIR="$(dirname "$(readlink -f ~/.agents/skills/editable-vector-slides/SKILL.md)")"

# 1. 首次检查/安装 Python 依赖（python-pptx, Pillow, fonttools, lxml）并运行 check.py 冒烟自检
bash "$SKILL_DIR/scripts/install.sh"

# 2. 若外部 SVG 含基本图元或克隆（且装有 inkscape；纯无字图形可用 usvg），加 --normalize 展开
python3 "$SKILL_DIR/scripts/convert.py" /absolute/input.svg \
  --format both --output-dir /absolute/new-output-dir
```

（在受限容器内 Chrome 沙箱不可用时，仅对受信任 SVG 显式追加 `--no-sandbox`。）

## 3. 几何重建管线边界与已知取舍

`scripts/native.py` 直接消费单页扁平路径 SVG（明确 `width`/`height`、原点 `0 0` `viewBox`、`M/L/H/V/C/S/Z` 单轮廓 `<path>`、`userSpaceOnUse` 线性渐变与单路径高斯模糊阴影）。对于 Illustrator / Figma / Matplotlib / Draw.io 导出的常规复杂 SVG：

- **前置归一化（Wrap 成熟矢量引擎）**：开启 `--normalize` 时，`convert.py` 优先调用 **`inkscape`** 仅将几何图元（`rect`/`circle`/`ellipse`/`line`/`polyline`/`polygon`）转路径并解开克隆以完整保留 `<text>`，并在归一化后强校验原始文本字符集零丢失；**`usvg`** 会将 `<text>` 转曲为不可编辑轮廓，仅用于纯无字几何 SVG（含 `<text>` 且无 `inkscape` 时脚本直接报错阻断，绝不静默丢字）。复杂组级 `transform` 或圆弧仍建议在源编辑器展开。
- **图层遮挡（Z-Order）限制**：重建管线先提取 PDF 全部可编辑文本框，再将其统一置于矢量几何层上方；**依赖图形遮盖部分文字的设计需人工复调层级**。
- **阴影与渐变保真**：高斯模糊阴影从 PDF `RGB + SMask` 蒙版无损合成透明 PNG 并叠加组 `opacity`；渐变保留色标与角度，极端偏移端点以预览图为准。

## 4. 视觉与结构双验收（Done when）

每次转换输出 `input.pdf`、`input.pptx`、`reference.png`（原图渲染）、`preview.png`（PPTX 二次重渲染）与 `report.json`（路径数、文本框数、去空白字符多重集一致性校验），单完脚本后必须用 `read` 人工比对两张 PNG：

- [ ] `check.py` 回归或本次 `report.json` 确认单页尺寸吻合、字符多重集零丢失，且包含原生矢量路径与可编辑文本框（非整页单张位图）。
- [ ] 已目视比对 `reference.png` 与 `preview.png` 的换行、上下标、箭头端点、阴影透明度与文字遮挡关系，并如实披露未在原生 Microsoft PowerPoint 实机打开验证的边界。
