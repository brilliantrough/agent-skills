# 量过的参照：T3 Code

量于 2026-12-03。对象是 T3 Code 0.1.11 Linux 客户端的构建产物 `client/assets/main-C7LLcwbG.css`（543,927 字节，sha256 前缀 `cc65803433fae33c`）。做法是用正则读构建后的 CSS：`@font-face`、`:root` 自定义属性、各类字面值的直方图。没有在运行中的界面里读计算样式，所以下面是「定义了什么」，不是某个组件「最终渲染成什么」。数值供对照，不是验收阈值。

Orca 在测试机上只有服务端进程，没有界面资源，未量。

## 字体

- `--font-sans: -apple-system, BlinkMacSystemFont, "Inter Variable", "Segoe UI", system-ui, sans-serif`。Inter Variable 自托管，7 个 woff2 分包（cyrillic-ext、cyrillic、greek-ext、greek、vietnamese、latin-ext、latin）。
- `--font-mono: ui-monospace, "SF Mono", SFMono-Regular, Menlo, Consolas, "Liberation Mono", monospace`，没有自托管等宽字体。
- 字重 token：400、500、600、700；CSS 字面值里 600 出现 4 次，400 和 700 各 1 次。

## 字号（`--text-*`）

| token | 字号 | 行高 |
| --- | --- | --- |
| 2xs | 11px | 未定义 |
| xs | 12px | 1.33 |
| sm | 14px | 1.43 |
| base | 16px | 1.5 |
| lg | 18px | 1.56 |
| xl | 20px | 1.4 |
| 2xl | 24px | 1.33 |
| 3xl | 30px | 1.2 |
| 4xl | 36px | 1.11 |

CSS 字面值里 `var(--text-xs)` 8 次、`var(--text-sm)` 6 次、`.6875rem` 3 次、`.625rem`（10px）2 次、`11px` 与 `13px` 各 2 次。多数字号来自标记里的工具类，不在 CSS 字面值里，这个直方图只覆盖一部分。

## 圆角

`--radius: .5rem`（8px），`--control-radius: .5rem`。阶梯：xs 2px、sm 4px（`--radius` − 4）、md 6px（− 2）、lg 8px、xl 12px（+ 4）、2xl 16px（+ 8）。字面值里 `9999px`（胶囊）5 次、`.25rem` 5 次、`3px` 3 次。

## 颜色

浅色用 zinc 阶，深色用中性的白色透明度叠加。十六进制是由 oklch 换算的近似值。

| 角色 | 浅色 | 深色 |
| --- | --- | --- |
| 画布 `--background` | zinc-25 ≈ `#fcfcfc` | `#000` |
| 卡片 `--card` | 白 | `#111` |
| 主文字 `--foreground` | zinc-900 ≈ `#18181b` | neutral-100 |
| 次要文字 `--muted-foreground` | zinc-500 ≈ `#71717b` | neutral-400 |
| 底色 `--secondary`、`--muted` | zinc-50 | 白 3%（`#ffffff08`） |
| 悬停底 `--accent` | zinc-100 ≈ `#f4f4f5` | 白 4%（`#ffffff0a`） |
| 分隔线 `--border` | zinc-200 ≈ `#e4e4e7` | 白 8%（`#ffffff14`） |
| 控件边 `--input` | zinc-300 ≈ `#d4d4d8` | 白 11%（`#ffffff1c`） |
| 主按钮 `--primary` | oklch(48.8% .217 264) ≈ `#1b4ed8`，字白 | oklch(57.1% .21 264) ≈ `#346bf1` |
| 焦点 `--ring` | 等于 `--primary` | 等于 `--primary`；命名主题改用 `--app-theme-focus` |
| 成功、警告 | emerald-500、amber-500 | 同名 token |

两点值得对照：

- 分隔线比控件边淡一档，两套主题都是（浅色 zinc-200 对 zinc-300，深色白 8% 对 11%）。
- 最常用的边框色是 `--contrast-border`（`border` 类声明里 42 处；其余出现是工具类里的底色、轮廓色和文字色），它把 `--border` 按一个「外观对比度」变量再调一次，用户可以整体加减线条强度。

主题切换：浅深两套靠祖先元素的 `.dark` 类（30 处 `:root:is(.dark,.dark *)` 规则），命名主题靠 `data-theme-id` 属性（字面出现 139 处，Chromium 解析出的属性选择器 120 条）；没有用 `prefers-color-scheme`。

## 动效

`--ease-out: cubic-bezier(0, 0, .2, 1)`，`--ease-in-out: cubic-bezier(.4, 0, .2, 1)`。按每条 `transition` 与 `transition-duration` 声明取第一个时长：`.15s` 4 次（简写 2、`transition-duration` 2）、`.12s` 3 次（简写 2、`transition-duration` 1）、`.1s` 3 次（都在 `transition-duration`），`.14s`、`.18s`、`.2s`、`.25s`、`.3s`、`.5s`、`.6s` 各 1 次；另有 `--default-transition-duration: .15s` 的定义。多数过渡写在标记里，未统计。

## 没有量的

控件高度、间距阶梯、阴影、具体组件的计算样式，以及 Orca。
