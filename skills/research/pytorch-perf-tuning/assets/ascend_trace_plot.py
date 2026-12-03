#!/usr/bin/env python3
"""Draw a rank/stream comparison from one or more Ascend trace reports."""

import argparse
import json
from html import escape
from math import ceil, log10
from pathlib import Path

from ascend_trace_timing import GAP_LABELS

KERNEL = "#246886"
EMPTY = "#dce5ea"
GAP_COLORS = ("#8cc5c9", "#4392af", "#5b67a2", "#c57a38", "#a64535")
LEFT, WIDTH, LABEL_X = 232, 624, 878


def text(x, y, value, size=13, color="#293e4d", weight=400, anchor="start"):
    return (f'<text x="{x}" y="{y}" fill="{color}" font-size="{size}" font-weight="{weight}" '
            f'text-anchor="{anchor}">{escape(str(value))}</text>')


def rect(x, y, width, height, color):
    return f'<rect x="{x:.3f}" y="{y:.3f}" width="{width:.3f}" height="{height}" fill="{color}"/>'


def ms(ns):
    return "—" if ns is None else f"{ns / 1e6:,.1f}"


def label(point):
    case, rank, _ = point
    display = case if len(case) <= 18 else case[:17] + "…"
    identity = f"R{rank['rank']} / D{rank['device']}" if rank["rank"] is not None else f"D{rank['device']}"
    return f"{display} · {identity} · S{rank['main_stream']}"


def bars(title, y, points, data, legend):
    segments = [data(point) for point in points]
    totals = [sum(vals) for vals in segments]
    maximum = max(totals, default=0) / 1e6 or 1.0
    magnitude = 10 ** int(log10(maximum / 4) // 1)
    tick = ceil(maximum / (4 * magnitude)) * magnitude
    right = 4 * tick
    coverage = len(legend) == 2
    output = [text(28, y, title, 17, weight=700),
              text(LABEL_X, y, "Window · coverage" if coverage else "Total no-kernel", 12, weight=600)]
    for i in range(5):
        x = LEFT + WIDTH * i / 4
        output.append(rect(x, y + 18, 1, len(points) * 27 + 8, "#e2ebef"))
        number = f"{i * tick:,.0f}" if tick >= 1 else f"{i * tick:.4g}"
        output.append(text(x, y + len(points) * 27 + 44, number, 12, anchor="middle"))
    for i, (point, vals, total) in enumerate(zip(points, segments, totals)):
        row_y = y + 23 + 27 * i
        output.append(text(28, row_y + 13, label(point)))
        left = LEFT
        for ns, (_, color) in zip(vals, legend):
            length = WIDTH * ns / (right * 1e6)
            if ns:
                output.append(rect(left, row_y, length, 17, color))
            left += length
        kernel = point[2]
        suffix = f" · {kernel['kernel_coverage']:.2%}" if coverage else ""
        output.append(text(LABEL_X, row_y + 13, f"{ms(total)} ms{suffix}"))
    legend_y = y + len(points) * 27 + 74
    for i, (description, color) in enumerate(legend):
        x = LEFT + i * 132
        output.extend([rect(x, legend_y - 11, 13, 11, color), text(x + 19, legend_y, description, 12)])
    return output, legend_y + 44


def host_intervals(point):
    _, rank, _ = point
    host = rank["host"]
    phases = host.get("phases") or {}
    return [phases.get(name, {}).get("host_union_ns") for name in ("forward", "backward")] + [
        host.get("recorded_calls", {}).get("synchronize", {}).get("union_ns"),
        host.get("recorded_calls", {}).get("memcpy", {}).get("union_ns"),
    ]


def figure(title, points, aligned):
    parts = [text(28, 38, title, 23, weight=700),
             text(28, 62, "Each row is one rank’s stream with largest kernel union. Timings are within the reported trace windows.")]
    panel, y = bars("Kernel execution and no-kernel time (ms)", 109, points,
                    lambda p: (p[2]["kernel_union_ns"], p[2]["no_kernel_ns"]), [("Kernel union", KERNEL), ("No kernel", EMPTY)])
    parts.extend(panel)
    panel, y = bars("No-kernel time by gap length (ms)", y, points,
                    lambda p: [p[2]["gap_bins"][name]["ns"] for name in GAP_LABELS], list(zip(GAP_LABELS, GAP_COLORS)))
    parts.extend(panel)
    if any(value is not None for point in points for value in host_intervals(point)):
        parts.extend([text(28, y, "Recorded host intervals (ms)", 17, weight=700),
                      text(28, y + 21, "Phase scopes and API calls may overlap. A recorded call is not measured CPU execution; — means unavailable.")])
        y += 54
        columns = (362, 512, 688, 840)
        for x, name in zip(columns, ("Forward scope", "Backward scope", "Runtime sync", "Runtime memcpy")):
            parts.append(text(x, y, name, 13, weight=600))
        for point in points:
            y += 25
            parts.append(text(28, y, label(point)))
            for x, value in zip(columns, host_intervals(point)):
                parts.append(text(x, y, ms(value)))
        y += 34
    if aligned:
        parts.append(text(28, y, "Common time without recorded effective tasks, bounds (ms)", 17, weight=700))
        for case, (lo, hi) in aligned:
            y += 24
            parts.append(text(28, y, f"{case}: {ms(lo)}–{ms(hi)} ms"))
        y += 30
    return (f'<svg xmlns="http://www.w3.org/2000/svg" width="1056" height="{y}" viewBox="0 0 1056 {y}" '
            f'role="img" aria-label="{escape(title, quote=True)}"><title>{escape(title)}</title>'
            f'{rect(0, 0, 1056, y, "#fff")}<g font-family="system-ui, sans-serif">' + "\n".join(parts) + "</g></svg>\n")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("reports", type=Path, nargs="+")
    parser.add_argument("--label", action="append", default=[], help="repeat in the same order as the reports")
    parser.add_argument("--title", default="Training trace comparison")
    parser.add_argument("--output", "-o", required=True, type=Path, help="write a new SVG file")
    args = parser.parse_args()
    if args.label and len(args.label) != len(args.reports):
        parser.error("Provide one label per report or omit --label")
    labels = args.label or [path.stem for path in args.reports]
    try:
        points, aligned = [], []
        for path, case in zip(args.reports, labels):
            report = json.loads(path.read_text())
            bounds = (report.get("common") or {}).get("no_recorded_effective_task_bounds_ns")
            if bounds is not None:
                aligned.append((case, bounds))
            for rank in report["ranks"]:
                main_stream = rank["main_stream"]
                if main_stream is not None:
                    points.append((case, rank, rank["streams"][str(main_stream)]))
        if not points:
            raise ValueError("No kernel-bearing streams in the input reports")
        svg = figure(args.title, points, aligned)
        with args.output.open("x", encoding="utf-8") as file:
            file.write(svg)
    except (KeyError, TypeError, ValueError, OSError) as error:
        parser.exit(2, f"{parser.prog}: {error}\n")


if __name__ == "__main__":
    main()
