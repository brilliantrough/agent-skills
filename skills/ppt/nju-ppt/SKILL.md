---
name: nju-ppt
description: "用南京大学银杏金或蓝色模版制作 HTML 网页演示或原生可编辑 PPTX。Use when the user asks for 南京大学模板、南大蓝色模板、南大银杏金 or explicitly selects nju-ppt. Confirm template and output format independently; if no NJU variant is specified, use 银杏金. Non-NJU HTML uses external Dashi; HTML and PPTX use different engines."
---

# Nanjing University Fixed-Style Presentations

Deliver content-compressed academic presentations on the **Nanjing University fixed visual system** (`银杏金` default or `蓝色模版`) by routing cleanly to two dedicated upstream engines: **HTML via an isolated `dashi-ppt` runtime adapter** and **editable PPTX via `ppt-master`**.

## 0. Independent 2×2 Routing Gate (Confirm Before Generating)

**Template brand** (NJU vs. non-NJU) and **Output format** (HTML vs. PPTX) are two independent axes—confirm whichever axis is missing in a single prompt before running any runtime check:

| Template Choice \ Output Format | **HTML (Web Deck)** | **PPTX (Native Editable PowerPoint)** | **Format Unspecified** (e.g., bare "做个 PPT") |
| --- | --- | --- | --- |
| **Explicit NJU Template** (`银杏金` default; `南大蓝色模板` → `blue`) | Follow [`references/html-runtime.md`](references/html-runtime.md) exclusively (skip Python/`ppt-master` checks) | Follow **Steps 1–4** below | Ask once: **"输出 HTML 网页演示还是原生 PPTX？"** and wait |
| **Explicit Non-NJU Template** | Delegate directly to external `dashi-ppt` with its built-in themes | Delegate directly to external `ppt-master` without NJU branding | Follow the chosen external skill's format prompt |
| **Template Unspecified** (e.g., topic mentions NJU or user only said "HTML") | Ask once: **"是否使用南大固定模板？"** and wait | Ask once: **"是否使用南大固定模板？"** and wait | Ask both axes together in one round and wait |

**Steps 1–4 below apply solely to NJU PPTX.** All HTML environment setup, `deck.json` rendering, and QA live in [`references/html-runtime.md`](references/html-runtime.md).

## 1. Resolve the PPTX Runtime

Resolve `NJU_SKILL_DIR` from this loaded `SKILL.md` path and probe the isolated environment via [`references/runtime.md`](references/runtime.md) (pass `--template blue` when the blue variant is chosen; use `--install` only with dependency-setup authorization):

- Read `python`, `ppt_master_root`, and `template_root` (`assets/nju-academic-ginkgo` or `assets/nju-academic-blue`—always pass the full root, never its inner `templates/` subfolder) from `scripts/prepare.py` JSON stdout.
- If `ppt-master` is absent, instruct the user to enable the installer's `ppt` group rather than substituting another generator or mutating upstream `ppt-master` global directories.

## 2. Ingest Source & Author Validated Brief

1. Read complete `.md` / `.txt` inputs (convert DOCX/PDF via `ppt-master`'s `source_to_md.py`), let the engine initialize a fresh project directory with archived source, and target **12–15 slides** (hard cap 18) for academic defense decks unless otherwise specified.
2. Map slides solely onto the 11 canonical prototypes defined in [`references/style-contract.md`](references/style-contract.md) (`cover`, `toc`, `chapter`, `points3`, `pillars4`, `two_col`, `timeline`, `chart_column`, `chart_combo`, `table`, `ending`), preserving selected template emblems and anniversary marks.
3. Author `<project>/brief.md` per [`references/content-brief.md`](references/content-brief.md) and pass deterministic validation before invoking generation (ask the user only when statistical charts lack real source numbers—never fabricate metrics):
   ```bash
   <python> <NJU_SKILL_DIR>/scripts/check_brief.py <project>/brief.md
   ```

## 3. Delegate Generation to `ppt-master`

Load `ppt-master` (Default route), respect its confirmation gate, apply the workspace via `apply_template.py`, and pass exact bindings:

```text
template selection: explicit exact root = <template_root>
content: <project>/brief.md + archived full source
style contract: <NJU_SKILL_DIR>/references/style-contract.md (selected variant section)
```

- Export with `--native-charts-and-tables`, replacing every placeholder number/label in carrier JSONs (use qualitative tables or process flows when quantitative series are absent).
- Keep the pale-blue takeaway card, accent bar, and takeaway text as **separate unlocked slide-local shapes** so presenters can reposition or edit each independently.

## 4. Visual & Native-Editability QA (Done when)

Audit against [`references/qa-checklist.md`](references/qa-checklist.md) (artwork attribution terms in [`ASSETS-NOTICE.md`](ASSETS-NOTICE.md)):

- [ ] `check_brief.py` passed with exit 0, zero unreplaced placeholder copy remains, and speaker notes preserve critical conditions cut from slide bullets.
- [ ] Charts, tables, and takeaway callouts are native editable DrawingML objects without text overflow (if `Microsoft YaHei` is absent locally, disclose the fallback CJK font used for line-break measurement and any untested PowerPoint desktop rendering).
