# image-gen — 画图工具

把知识、对比、流程画成图：`image_gen(prompt, reference?, size?, quality?, background?, model?)`。

**prompt 用英文写，包括图上文字**：gpt-image 模型对英文的理解明显好过中文。

六端复用 `core.mjs`：

| 宿主 | 入口 | 图片如何回到模型 |
| --- | --- | --- |
| Pi | `pi/extensions/image-gen.ts`（`pi` 字段自动加载） | `content: [{type:"image"}]`，纯文本模型自动不附 |
| DSH | 同一 Pi 扩展，经 `pi2dsh` | 原生 DSH content/attachments |
| OpenCode v2 | `opencode/v2/image-gen.js` | `content: [{type:"file", uri:"data:..."}]` |
| Codex、Claude Code、agy | 选装 [agent-runtime](../modules/agent-runtime/README.md)，由 `stdio.mjs` 注册 | MCP 返回文件路径与 `image` 内容块，预览由客户端决定 |

## 配置

`~/.local/share/agent-skills/image-gen.json`（`0600`，`IMAGE_GEN_CONFIG` 可改路径）：

```json
{
  "base_url": "https://api.pezayo.com/v1",
  "api_key": "...",
  "model": "gpt-image-2.5-flare",
  "edit_model": "gpt-image-2.5-sunburst",
  "output_dir": "images",
  "size": "1024x1024",
  "quality": "medium"
}
```

仅在文件不存在时，自动从 `~/.pi/agent/models.json` 挑第一个 `api` 以 `openai` 开头、且凭据不是 `<占位符>` 的 provider 写入；挑不到就报错并留下空模板。已有文件若缺字段或仍含占位符，工具会提示补齐，不会覆盖本机配置。

`pi-setup.sh`／`opencode-setup.sh` 会把缺的字段补上（已有 `base_url`／`api_key` 一律保留，文件 `0600`）；拿不到 key 就不建文件——画图是可选能力，不阻塞安装。无人值守可用 `PI_IMAGE_GEN_API_KEY` 预填。

- `output_dir` 相对项目 cwd，默认 `images/`
- `size` 可任意到 `3840x2160`；`quality` 支持 `auto`／`low`／`medium`／`high`／`xhigh`／`max`
- `background: "transparent"` 用于图标、贴图
- `model` 与 `edit_model`：文生图默认 `gpt-image-2.5-flare`，给了参考图（走 `/images/edits`）默认 `gpt-image-2.5-sunburst`；单次调用可用参数 `model` 覆盖

## 画质与成本

网关当前提供 5 个图像模型（`/v1/models` 实测）：`gpt-image-1.5`、`gpt-image-2`、`gpt-image-2.5-flare`、`gpt-image-2.5-sunburst`、`gpt-image-dummy`。

两个 2.5 模型的分工来自 OpenAI 官方说明（[Introducing ChatGPT Images 2.5](https://openai.com/index/introducing-chatgpt-images-2-5)）：

| 模型 | 官方定位 | 本工具默认用于 |
| --- | --- | --- |
| `gpt-image-2.5-flare` | 默认档，质量与速度兼顾，比 gpt-image-2 延迟低 50% | 文生图（`/images/generations`） |
| `gpt-image-2.5-sunburst` | 多一层精度，"tighter control across edits"，生成更慢 | 图生图与精修（`/images/edits`） |

| 档位 | 用途 | 代价 |
| --- | --- | --- |
| `low` | 草稿、只用来确认构图/配色 | 最快最便宜 |
| `medium`（默认） | 文档、说明图、流程图的成品 | 日常够用 |
| `high` 及以上 | 封面、海报、大尺寸出图 | 明显更慢更贵 |
| `auto` | 交给渠道决定 | 透传参数；是否被接受取决于渠道，本地未逐个验证 |

按张计费，单价与 `size × quality` 正相关；具体价格看网关账单，这里不给数字。生成的图每张几百 KB，会进会话历史——同一次对话里不要连续画很多张。

## 接口

| 场景 | 请求 | 返回 |
| --- | --- | --- |
| 文生图 | `POST {base_url}/images/generations`（JSON） | `data[0].b64_json` + `size`/`quality`/`output_format` |
| 图生图／编辑 | `POST {base_url}/images/edits`（multipart，字段 `image[]`） | 同上 |

网关必须给这个 key 开图像渠道，否则返回 `503 model_not_found ... 无可用渠道`。

## 已知边界

- OpenCode v2 想在聊天里看到图，需打开 `session.image_preview`（默认关）
- 生成的图每张几百 KB，会进会话历史；同一次对话里不要连续画很多张
- v1 OpenCode 入口没有这个工具
