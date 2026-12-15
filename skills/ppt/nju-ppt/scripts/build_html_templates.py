"""Regenerate HTML geometry and backgrounds from the bundled, trusted SVG templates."""

import argparse
import json
import re
import xml.etree.ElementTree as ET
from pathlib import Path


ROOT = Path(__file__).resolve().parents[1]
SVG = "{http://www.w3.org/2000/svg}"
ET.register_namespace("", SVG[1:-1])


def build(template="ginkgo"):
    root_name = "nju-academic-blue" if template == "blue" else "nju-academic-ginkgo"
    theme_key = "nju_blue" if template == "blue" else "nju"
    asset_prefix = "assets/nju-blue/" if template == "blue" else "assets/nju/"
    template_root = ROOT / "assets" / root_name
    out = ROOT / "assets/html/blue" if template == "blue" else ROOT / "assets/html"
    out.mkdir(parents=True, exist_ok=True)
    pages = []
    for path in sorted((template_root / "templates").glob("*.svg")):
        tree = ET.parse(path)
        root = tree.getroot()
        fields = []
        slots = {}
        palette = {}
        for group in list(root):
            if "data-pptx-placeholder" not in group.attrib:
                continue
            bounds = [float(x) for x in group.attrib["data-pptx-bounds"].split()]
            slot_name = group.attrib["data-pptx-placeholder"]
            if slot_name in ("chart", "table", "object"):
                slots[{"object": "figure"}.get(slot_name, slot_name)] = bounds
            if slot_name in ("chart", "table"):
                data = json.loads(group.find(f".//{SVG}metadata").text)
                style = data["style"]
                if slot_name == "chart":
                    label = group.find(f".//{SVG}text")
                    palette.update(
                        chart=style["colors"], line=style["grid_color"], text=style["text_color"],
                        secondaryText=label.attrib["fill"], fontSize=style["font_size"],
                    )
                elif slot_name == "table":
                    palette.update(
                        tableHeader=style["header_fill"], tableText=style["header_text"],
                        line=data["columns"][0]["borders"]["top"]["color"],
                        text=style["body_text"], bodyFill=style["body_fill"],
                        bandFill=(style.get("band_fill") or data["rows"][0][0].get("fill")) if style.get("band_row") else None,
                        fontSize=style["font_size"], headerFontSize=style["header_font_size"],
                    )
            for text in group.iter(SVG + "text"):
                x = float(text.attrib["x"])
                y = float(text.attrib["y"])
                size = float(text.attrib.get("font-size", 20))
                parts = [(text.text or "", x, y)]
                for span in text:
                    x = float(span.attrib.get("x", x))
                    y = float(span.attrib.get("y", y)) + float(span.attrib.get("dy", 0))
                    parts.append((span.text or "", x, y))
                for value, x, y in parts:
                    match = re.fullmatch(r"\{\{([A-Z0-9_]+)\}\}", value)
                    if match:
                        fields.append({
                            "key": match[1], "x": bounds[0], "y": y - size * .86,
                            "width": bounds[2], "height": size * 1.3,
                            "size": size, "color": text.attrib.get("fill", "#404040"),
                            "weight": text.attrib.get("font-weight", "normal"),
                            "align": {"end": "right", "middle": "center"}.get(text.attrib.get("text-anchor"), "left"),
                        })
            root.remove(group)
        for use in list(root.iter(SVG + "use")):
            icon = use.attrib.pop("data-icon", None)
            if icon:
                use.tag = SVG + "image"
                use.set("href", "../icons/" + icon + ".svg")
        for image in root.iter(SVG + "image"):
            image.set("href", asset_prefix + image.attrib["href"].removeprefix("../"))
        name = path.stem.split("_", 1)[1]
        pages.append({
            "name": name, "themeKey": theme_key, "themePack": theme_key,
            "backgroundSvg": ET.tostring(root, encoding="unicode"),
            "fields": fields, "slots": slots,
            "palette": palette,
        })
    assert len(pages) == 11 and all(p["fields"] for p in pages)
    column = next(page["palette"]["chart"] for page in pages if page["name"] == "chart_column")
    combo = next(page["palette"]["chart"] for page in pages if page["name"] == "chart_combo")
    if len(column) == 2:
        column.append(combo[1])
    (out / "templates.json").write_text(json.dumps(pages, ensure_ascii=False, indent=2) + "\n", encoding="utf-8", newline="\n")
    print(f"Built {len(pages)} {template} HTML page definitions from bundled SVGs")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--template", choices=("ginkgo", "blue"), default="ginkgo")
    build(parser.parse_args().template)
