---
deck_id: nju-academic-blue
kind: deck
category: scenario
summary: 南京大学蓝色模版，以通栏蓝色页眉、章节页签与校园影像统一11种可编辑页型。
keywords: [南京大学, 南大, 蓝色模版, 学术汇报, 答辩]
primary_color: "#515983"
canvas_format: ppt169
canvas_width: 1280
canvas_height: 720
canvas_viewbox: "0 0 1280 720"
source_canvas_width: 1280
source_canvas_height: 720
source_viewbox: "0 0 1280 720"
replication_mode: fidelity
native_structure_mode: structured
page_count: 11
placeholders:
  01_cover: ["{{PAGE_TITLE}}", "{{TITLE}}", "{{SUBTITLE}}", "{{AUTHOR}}", "{{DATE}}"]
  02_points3: ["{{PAGE_TITLE}}", "{{SECTION_NUM}}", "{{POINT_1_NO}}", "{{POINT_1_TITLE}}", "{{POINT_1_LINE_1}}", "{{POINT_1_LINE_2}}", "{{POINT_1_LINE_3}}", "{{POINT_2_NO}}", "{{POINT_2_TITLE}}", "{{POINT_2_LINE_1}}", "{{POINT_2_LINE_2}}", "{{POINT_2_LINE_3}}", "{{POINT_3_NO}}", "{{POINT_3_TITLE}}", "{{POINT_3_LINE_1}}", "{{POINT_3_LINE_2}}", "{{POINT_3_LINE_3}}", "{{TAKEAWAY_LABEL}}", "{{TAKEAWAY}}", "{{PAGE_NUM}}"]
  03_toc: ["{{PAGE_TITLE}}", "{{SECTION_NUM}}", "{{TOC_ITEM_1_NO}}", "{{TOC_ITEM_1_TITLE}}", "{{TOC_ITEM_1_DESC}}", "{{TOC_ITEM_2_NO}}", "{{TOC_ITEM_2_TITLE}}", "{{TOC_ITEM_2_DESC}}", "{{TOC_ITEM_3_NO}}", "{{TOC_ITEM_3_TITLE}}", "{{TOC_ITEM_3_DESC}}", "{{TOC_ITEM_4_NO}}", "{{TOC_ITEM_4_TITLE}}", "{{TOC_ITEM_4_DESC}}", "{{TOC_ITEM_5_NO}}", "{{TOC_ITEM_5_TITLE}}", "{{TOC_ITEM_5_DESC}}", "{{PAGE_NUM}}"]
  04_chapter: ["{{PAGE_TITLE}}", "{{CHAPTER_NUM}}", "{{CHAPTER_TITLE}}", "{{CHAPTER_DESC}}", "{{PAGE_NUM}}"]
  05_pillars4: ["{{PAGE_TITLE}}", "{{SECTION_NUM}}", "{{PILLAR_1_NO}}", "{{PILLAR_1_TITLE}}", "{{PILLAR_1_BODY_1}}", "{{PILLAR_1_BODY_2}}", "{{PILLAR_2_NO}}", "{{PILLAR_2_TITLE}}", "{{PILLAR_2_BODY_1}}", "{{PILLAR_2_BODY_2}}", "{{PILLAR_3_NO}}", "{{PILLAR_3_TITLE}}", "{{PILLAR_3_BODY_1}}", "{{PILLAR_3_BODY_2}}", "{{PILLAR_4_NO}}", "{{PILLAR_4_TITLE}}", "{{PILLAR_4_BODY_1}}", "{{PILLAR_4_BODY_2}}", "{{TAKEAWAY_LABEL}}", "{{TAKEAWAY}}", "{{PAGE_NUM}}"]
  06_two_col: ["{{PAGE_TITLE}}", "{{SECTION_NUM}}", "{{BULLET_1_TITLE}}", "{{BULLET_1_DESC}}", "{{BULLET_2_TITLE}}", "{{BULLET_2_DESC}}", "{{BULLET_3_TITLE}}", "{{BULLET_3_DESC}}", "{{FIGURE_TITLE}}", "{{FIGURE_DESC}}", "{{FIG_CAPTION}}", "{{TAKEAWAY_LABEL}}", "{{TAKEAWAY}}", "{{PAGE_NUM}}"]
  07_timeline: ["{{PAGE_TITLE}}", "{{SECTION_NUM}}", "{{NODE_1_DATE}}", "{{NODE_1_TITLE}}", "{{NODE_1_BODY_1}}", "{{NODE_1_BODY_2}}", "{{NODE_2_DATE}}", "{{NODE_2_TITLE}}", "{{NODE_2_BODY_1}}", "{{NODE_2_BODY_2}}", "{{NODE_3_DATE}}", "{{NODE_3_TITLE}}", "{{NODE_3_BODY_1}}", "{{NODE_3_BODY_2}}", "{{NODE_4_DATE}}", "{{NODE_4_TITLE}}", "{{NODE_4_BODY_1}}", "{{NODE_4_BODY_2}}", "{{TAKEAWAY_LABEL}}", "{{TAKEAWAY}}", "{{PAGE_NUM}}"]
  08_chart_column: ["{{PAGE_TITLE}}", "{{SECTION_NUM}}", "{{SOURCE}}", "{{TAKEAWAY_LABEL}}", "{{TAKEAWAY}}", "{{PAGE_NUM}}"]
  09_chart_combo: ["{{PAGE_TITLE}}", "{{SECTION_NUM}}", "{{AXIS_Y}}", "{{AXIS_Y2}}", "{{SOURCE}}", "{{TAKEAWAY_LABEL}}", "{{TAKEAWAY}}", "{{PAGE_NUM}}"]
  10_table: ["{{PAGE_TITLE}}", "{{SECTION_NUM}}", "{{SOURCE}}", "{{TAKEAWAY_LABEL}}", "{{TAKEAWAY}}", "{{PAGE_NUM}}"]
  11_ending: ["{{PAGE_TITLE}}", "{{THANK_YOU}}", "{{ENDING_SUBTITLE}}", "{{CONTACT_INFO}}", "{{PAGE_NUM}}"]
---

# 南京大学蓝色模版

版式参照 `南京大学v1.pptx`。原稿为 16:9、22 页课程演示，同一空白版式承载逐页绘制的形状与图片。此处 11 个 SVG 是可独立维护的页型原件，共用 `nju_blue` 白底母版。

## 颜色与页签

正文左上保留圆形衬底、渐变页签和独立折角，横带从 `#515983` 渐变到 `#5C7DB8`，右端接原校名标识。八种正文页可在 `SECTION_NUM` 填两位章节序号，例如 `01`。目录或未归入章节的页可留空，右下 `PAGE_NUM` 仍用于页码。

内容标题和表头用 `#314771`，正文用 `#19263A`，辅助字用 `#45566D`，浅色面用 `#F4F6FA` 或 `#EBF0F8`。七种结论页在画布 y=620 处用浅蓝底矩形 `takeaway-field`、蓝色窄条 `takeaway-accent` 和独立文字，均可在幻灯片中单独编辑。目录页省去结论带。

## 页型

| 文件 | 构图 |
| --- | --- |
| `01_cover.svg` | 左侧大标题、右侧校园照片、底部蓝色信息横带与校园线稿，参照原稿第 1 页 |
| `02_points3.svg` | 三张等宽步骤卡，参照第 17 页 |
| `03_toc.svg` | 五行目录，列出序号、标题和简述 |
| `04_chapter.svg` | 上下校园照片、中间靛蓝带，序号与标题之间保留竖线，参照第 3 页 |
| `05_pillars4.svg` | 2×2 四块并列主题，参照第 20 页 |
| `06_two_col.svg` | 左侧三段带竖线标记的正文，右侧图框与图注，参照第 4 页 |
| `07_timeline.svg` | 四行按顺序排列的时间、事件和说明，参照第 19 页 |
| `08_chart_column.svg` | 通栏原生柱状图与来源 |
| `09_chart_combo.svg` | 通栏原生组合图，保留左右轴单位与来源 |
| `10_table.svg` | 深蓝表头、交替浅色行的原生表格，参照第 18 页 |
| `11_ending.svg` | 上下原稿照片及中间蓝色渐变横带，参照第 22 页 |

图表、表格在 PPTX 中导出为原生对象。交付时用真实数据替换原型中的示例数据。

## 素材

结束页保留原稿 `image24.png` 和 `image25.png`。封面右图裁自 `image25.png` 的校园建筑，PPTX 中是可替换的独立图片，HTML 中为固定模板图。原稿医学插图和正文未随模板包含。素材来源与分发范围见上级目录的 `ASSETS-NOTICE.md`。
