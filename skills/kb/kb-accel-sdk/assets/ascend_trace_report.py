#!/usr/bin/env python3
"""Inspect device events in an exported torch_npu profiler SQLite trace."""

import argparse
import itertools
import json
import sqlite3
from collections import defaultdict
from contextlib import closing
from dataclasses import dataclass
from heapq import nlargest
from pathlib import Path

from ascend_trace_timing import (
    GAP_LIMITS_NS,
    QueueLinks,
    alignment_clock,
    calibrate_markers,
    common_idle,
    duration,
    gap_bins,
    gaps,
    merge,
    named_scopes,
    overlap,
    phase_report,
    proven_launches,
    read_host,
    recorded_calls,
    split_gaps,
)

ACTIVITY = {"MEMCPY": "copy", "MEMCPY_ASYNC": "copy", "EVENT_WAIT": "event_wait",
            "Notify Wait": "notify_wait", "AI_CORE": "ai_core_envelope"}
PHASES = {"input": "input", "forward": "forward", "backward": "backward",
          "recompute": "recompute", "optimizer": "optimizer"}


@dataclass(frozen=True, slots=True)
class Task:
    id: int
    start: int
    end: int
    stream: int
    kind: str
    connection: int | None
    name: str | None
    shapes: str | None
    dtypes: str | None
    blocks: int | None
    mix_blocks: int | None

    def clip(self, lo, hi):
        return max(lo, self.start), min(hi, self.end)


def open_trace(path):
    with path.open("rb") as file:
        header = file.read(20)
    if header[:16] != b"SQLite format 3\x00":
        raise ValueError(f"{path}: expected a SQLite trace database")
    # Immutable reads skip recovery; SQLite header versions 1/1 denote rollback journal mode.
    sidecars = (path.with_name(path.name + suffix) for suffix in ("-wal", "-shm", "-journal"))
    if header[18:20] != b"\x01\x01" or any(sidecar.exists() for sidecar in sidecars):
        raise ValueError(f"{path}: WAL mode or SQLite sidecars are unsupported; use a closed rollback-mode SQLite snapshot")
    return closing(sqlite3.connect(path.as_uri() + "?mode=ro&immutable=1", uri=True))


def inventory(db, tables, list_scopes, scope_match):
    if not {"TASK", "STRING_IDS"} <= tables:
        raise ValueError("Expected ASCEND_PROFILER_OUTPUT/ascend_pytorch_profiler*.db with TASK and STRING_IDS")
    pairs = db.execute("""SELECT DISTINCT globalPid,deviceId FROM TASK t
        JOIN STRING_IDS s ON s.id=t.taskType
        WHERE t.startNs<t.endNs AND t.streamId IS NOT NULL AND substr(s.value,1,7)='KERNEL_'
        ORDER BY 1,2""")
    ranks = (db.execute("SELECT DISTINCT rankId,deviceId FROM RANK_DEVICE_MAP").fetchall()
             if "RANK_DEVICE_MAP" in tables else [])
    identities = []
    for pid, device in pairs:
        matches = [rank for rank, card in ranks if card == device]
        identities.append({"pid": pid, "device": device, "rank": matches[0] if len(matches) == 1 else None})
    steps = (db.execute("SELECT id,startNs,endNs FROM STEP_TIME ORDER BY id").fetchall()
             if "STEP_TIME" in tables else [])
    sessions = (db.execute("SELECT startTimeNs,endTimeNs FROM SESSION_TIME_INFO").fetchall()
                if "SESSION_TIME_INFO" in tables else [])
    out = {"identities": identities, "step_time": steps, "session_ns": sessions[0] if len(sessions) == 1 else None}
    if list_scopes and "PYTORCH_API" in tables:
        out["scope_examples"] = db.execute("""SELECT n.value,COUNT(*) FROM PYTORCH_API p
            JOIN STRING_IDS n ON n.id=p.name WHERE p.type=50001 AND instr(lower(n.value),lower(:match))>0
            AND (:match<>'' OR (instr(n.value,'::')=0 AND n.value NOT LIKE '%Enqueue%' AND n.value NOT LIKE '%Dequeue%'))
            GROUP BY 1 ORDER BY CASE
                WHEN lower(n.value) GLOB '*.forward' OR lower(n.value) GLOB '*.backward'
                  OR lower(n.value) GLOB '*.recompute' OR lower(n.value) GLOB '*.optimizer'
                  OR lower(n.value) GLOB '*.adamw' OR lower(n.value) GLOB '*.preprocessor'
                  OR lower(n.value) IN ('input','forward','backward','recompute','optimizer') THEN 0
                WHEN n.value LIKE 'ProfilerStep#%' THEN 1 ELSE 2 END, 2 DESC, 1 LIMIT 24""",
                                        {"match": scope_match}).fetchall()
    return out


def choose_window(info, steps, window):
    source = "explicit_device_ns"
    if steps is not None:
        first, last = steps
        rows = [(i, a, b) for i, a, b in info["step_time"] if first <= i <= last]
        if (not rows or len(rows) != last - first + 1
                or any(i != first + j or a >= b for j, (i, a, b) in enumerate(rows))
                or any(a > x or b > y for (_, a, b), (_, x, y) in itertools.pairwise(rows))):
            raise ValueError("Requested STEP_TIME ids do not form a complete range; inspect --list")
        window, source = (rows[0][1], rows[-1][2]), "STEP_TIME_navigation"
    lo, hi = window
    session = info["session_ns"]
    if lo >= hi or (session is not None and not session[0] <= lo < hi <= session[1]):
        raise ValueError("Expected an increasing device-ns window inside the recorded session")
    return lo, hi, source


def read_tasks(db, tables, pid, device, lo, hi, stream):
    fields = "NULL,NULL,NULL,NULL,NULL"
    joins = ""
    if "COMPUTE_TASK_INFO" in tables:
        fields = "n.value,h.value,d.value,c.blockNum,c.mixBlockNum"
        joins = """LEFT JOIN COMPUTE_TASK_INFO c ON c.globalTaskId=t.globalTaskId AND substr(s.value,1,7)='KERNEL_'
            LEFT JOIN STRING_IDS n ON n.id=c.name LEFT JOIN STRING_IDS h ON h.id=c.inputShapes
            LEFT JOIN STRING_IDS d ON d.id=c.inputDataTypes"""
    rows = db.execute(f"""SELECT DISTINCT t.globalTaskId,t.startNs,t.endNs,t.streamId,
        COALESCE(s.value,'unknown'),t.connectionId,{fields}
        FROM TASK t LEFT JOIN STRING_IDS s ON s.id=t.taskType {joins}
        WHERE t.globalPid=? AND t.deviceId=? AND t.startNs<? AND t.endNs>? AND t.startNs<t.endNs
        AND t.streamId IS NOT NULL AND (? IS NULL OR t.streamId=?) ORDER BY t.startNs,t.endNs,t.globalTaskId""",
                      (pid, device, hi, lo, stream, stream))
    tasks = {}
    for row in rows:
        task = Task(*row)
        if task.id in tasks:
            raise ValueError(f"Conflicting metadata for globalTaskId {task.id}")
        tasks[task.id] = task
    return tasks.values()


def sdma_payload(db, tables, pid, device, lo, hi):
    if "COMMUNICATION_TASK_INFO" not in tables:
        return None
    links = "ENUM_HCCL_LINK_TYPE" in tables
    link = "l.name" if links else "NULL"
    join = "LEFT JOIN ENUM_HCCL_LINK_TYPE l ON l.id=c.linkType" if links else ""
    rows = db.execute(f"""SELECT DISTINCT t.globalTaskId,c.size,c.srcRank,c.dstRank,{link}
        FROM TASK t JOIN STRING_IDS s ON s.id=t.taskType
        JOIN COMMUNICATION_TASK_INFO c ON c.globalTaskId=t.globalTaskId {join}
        WHERE t.globalPid=? AND t.deviceId=? AND t.startNs<? AND t.endNs>?
        AND t.startNs<t.endNs AND s.value='SDMA' AND c.size>0""", (pid, device, hi, lo))
    payload = defaultdict(list)
    for task, size, src, dst, link_name in rows:
        if link_name == "ON_CHIP":
            route = "ON_CHIP"
        elif src is not None and dst is not None and 0 <= src < 2**32 - 1 and 0 <= dst < 2**32 - 1 and src != dst:
            route = f"{link_name or 'unknown_link'} inter-rank"
        else:
            route = "unknown_route"
        payload[task].append((size, route))
    result = {}
    for task, items in payload.items():
        sizes = {size for size, _ in items}
        routes = {route for _, route in items}
        result[task] = (next(iter(sizes)) if len(sizes) == 1 else None,
                        next(iter(routes)) if len(routes) == 1 else "unknown_route")
    return result


def gap_report(kernels, merged, lo, hi, short_ns, top):
    heads, tails = defaultdict(list), defaultdict(list)
    for task in kernels:
        heads[task.start].append(task)
        tails[task.end].append(task)
    spans = gaps(merged, (lo, hi))
    both_short = {"count": 0, "ns": 0}
    both_short_le_1ms = {"count": 0, "ns": 0}
    for a, b in spans:
        length = b - a
        if (lo < a < b < hi and tails.get(a) and heads.get(b)
                and all(task.end - task.start <= short_ns for task in tails[a] + heads[b])):
            both_short["count"] += 1
            both_short["ns"] += length
            if length <= GAP_LIMITS_NS[1]:
                both_short_le_1ms["count"] += 1
                both_short_le_1ms["ns"] += length
    longest = nlargest(max(top, 1), spans, key=lambda span: span[1] - span[0])
    return {"no_kernel_ns": duration(spans), "gap_bins": gap_bins(spans), "both_short": both_short,
                "both_short_le_1ms": both_short_le_1ms,
                "longest_gap_ns": duration(longest[:1]),
                "top_gaps": [{"start_ns": a, "end_ns": b, "edge": a == lo or b == hi,
                               "next_kernels": [{"task_id": t.id, "connection_id": t.connection, "name": t.name}
                                             for t in heads.get(b, ())] if b < hi else []}
                          for a, b in longest[:top]]}


def stream_report(tasks, payload, lo, hi, short_ns, top):
    kernels, by_activity, by_route = [], defaultdict(list), defaultdict(list)
    for task in tasks:
        if task.kind.startswith("KERNEL_"):
            kernels.append(task)
        elif task.kind == "SDMA":
            match = payload.get(task.id) if payload is not None else None
            group = "sdma_with_bytes" if match else "sdma_unverified"
            by_activity[group].append(task.clip(lo, hi))
            if match:
                size, route = match
                by_route[route].append((task, size))
        else:
            by_activity[ACTIVITY.get(task.kind, task.kind)].append(task.clip(lo, hi))
    merged = merge(task.clip(lo, hi) for task in kernels)
    started = [task for task in kernels if task.start >= lo]
    active = duration(merged)
    sdma_by_route = {}
    for route, transfers in by_route.items():
        full = sum(size for task, size in transfers if size is not None and lo <= task.start and task.end <= hi)
        sdma_by_route[route] = {"records": len(transfers), "full_task_bytes": full,
                                    "edge_task_bytes": sum(size for _, size in transfers if size is not None) - full,
                                    "unknown_bytes_records": sum(size is None for _, size in transfers),
                                    "union_ns": duration(merge(task.clip(lo, hi) for task, _ in transfers))}
    activities = {name: merge(spans) for name, spans in by_activity.items()}
    stats = dict(kernel_union_ns=active, kernel_coverage=active / (hi - lo), kernel_count=len(started),
                 short_kernel_count=sum(task.end - task.start <= short_ns for task in started),
                 kernel_duration_bins=gap_bins((task.start, task.end) for task in started),
                 activity_union_ns={name: duration(spans) for name, spans in activities.items()},
                 activity_records={name: len(spans) for name, spans in by_activity.items()},
                 activity_longest_interval_ns={name: max(end - start for start, end in spans) for name, spans in by_activity.items()},
                 sdma_by_route=sdma_by_route if payload is not None else None,
                 **gap_report(kernels, merged, lo, hi, short_ns, top))
    return kernels, merged, activities, stats


def hotspots(kernels, lo, hi, match, top):
    if top == 0:
        return []
    groups = defaultdict(list)
    for task in kernels:
        if match and not any(match in (value or "").casefold() for value in (task.name, task.shapes)):
            continue
        label = (task.stream, task.name, task.kind, task.shapes, task.dtypes, task.blocks, task.mix_blocks)
        groups[label].append(task)
    rows = []
    for (stream, name, kind, shapes, dtypes, blocks, mix), tasks in groups.items():
        rows.append({"stream": stream, "name": name, "kind": kind, "input_shapes": shapes, "input_dtypes": dtypes,
                         "blocks": blocks, "mix_blocks": mix, "kernel_count": sum(task.start >= lo for task in tasks),
                         "union_ns": duration(merge(task.clip(lo, hi) for task in tasks))})
    return nlargest(top, rows, key=lambda row: row["union_ns"])


def allreduce_envelopes(db, tables, device, window):
    if "COMMUNICATION_OP" not in tables:
        return None
    lo, hi = window
    return db.execute("""SELECT DISTINCT c.opId,c.startNs,c.endNs FROM COMMUNICATION_OP c
        JOIN STRING_IDS n ON n.id=c.opName WHERE c.deviceId=? AND n.value LIKE '%allreduce%'
        AND c.startNs<? AND c.endNs>? AND c.startNs<c.endNs ORDER BY c.startNs""", (device, hi, lo)).fetchall()


def host_view(db, tables, pid, window, clock, host_window, steps, stream_kernels, main, main_union, collectives, args):
    if host_window is None:
        return {"status": "host_window_unavailable_use_steps_or_aligned"}
    if host_window[0] >= host_window[1]:
        return {"status": "no_guaranteed_host_window"}
    runtime, queue = read_host(db, tables, pid)
    calls, by_tid = recorded_calls(runtime, queue, host_window)
    scopes = named_scopes(db, pid, dict.fromkeys(args.phase.values())) if "PYTORCH_API" in tables else None
    kernels = stream_kernels.get(main, [])
    device_gaps, main_overlap, reductions, attribution = [], None, None, None
    launches = None
    if clock is not None:
        if collectives is not None:
            reductions = [clock.map_intervals([(a, b)])[1] for _, a, b in collectives]
        if kernels:
            device_gaps = gaps(main_union, window)
            interior = [(a, b) for a, b in device_gaps if window[0] < a and b < window[1]]
            main_overlap = {
                "main_kernels": clock.map_intervals(main_union),
                "main_no_kernel": clock.map_intervals(device_gaps),
                "short_gaps": clock.map_intervals((a, b) for a, b in interior if b - a <= GAP_LIMITS_NS[1]),
                "long_gaps": clock.map_intervals((a, b) for a, b in interior if b - a > GAP_LIMITS_NS[-1]),
                "window_edge_gaps": clock.map_intervals((a, b) for a, b in device_gaps if a == window[0] or b == window[1]),
            }
        if runtime is not None:
            links = QueueLinks(runtime, queue or [])
            launches = {stream: proven_launches(entries, links, clock, window[0], args.short_kernel_us * 1000)
                        for stream, entries in stream_kernels.items() if entries}
            if main is not None and queue is not None:
                attribution = split_gaps(device_gaps, kernels, links, clock, window, by_tid.get("synchronize", {}), args.top)
    return {"status": "independently_aligned" if clock is not None else "host_step_window_only",
                "window_ns": host_window, "recorded_calls": calls, "runtime_api_available": runtime is not None,
                "queue_markers_available": queue is not None, "runtime_launches_by_stream": launches,
                "phases": phase_report(scopes, args.phase, host_window, steps, main_overlap, reductions, by_tid),
                "main_stream_attribution": attribution}


def build_report(db, tables, info, args, aligned):
    clock_row = aligned["clock"] if aligned else None
    pid = clock_row["pid"] if clock_row is not None else args.pid
    device = clock_row["card"] if clock_row is not None else args.device
    matches = [row for row in info["identities"] if
               (pid is None or row["pid"] == pid) and (device is None or row["device"] == device)]
    if len(matches) != 1:
        raise ValueError("Select one kernel-producing PID/device with --list, --pid and --device")
    identity, = matches
    if args.clock_markers is not None:
        clock_row = calibrate_markers(db, tables, identity, args.clock_markers)
    window = clock_row["device_window_ns"] if clock_row is not None else args.window_ns
    lo, hi, source = choose_window(info, args.steps, window)
    window = (lo, hi)
    exclusions = set(args.exclude_stream)
    clock, host_window = None, None
    if clock_row is not None:
        if aligned and aligned.get("rank") is not None and aligned["rank"] != identity["rank"]:
            raise ValueError("Alignment rank does not match the trace")
        clock = alignment_clock(clock_row, identity)
        if clock_row.get("marker_stream_id") is not None:
            exclusions.add(clock_row["marker_stream_id"])
        host_window = clock.host_window(window)
        source = "calibrated_markers" if args.clock_markers is not None else "independently_aligned"
    elif args.steps is not None:
        host_window = window
    args_db = (identity["pid"], identity["device"], lo, hi)
    tasks = defaultdict(list)
    for task in read_tasks(db, tables, *args_db, args.stream):
        if task.stream not in exclusions:
            tasks[task.stream].append(task)
    if not tasks:
        raise ValueError("No device tasks for this PID/device, window and stream selection")
    payload = sdma_payload(db, tables, *args_db)
    streams, unions, activities, stream_kernels = {}, {}, {}, {}
    for stream, entries in sorted(tasks.items()):
        stream_kernels[stream], unions[stream], activities[stream], streams[stream] = stream_report(
            entries, payload, lo, hi, args.short_kernel_us * 1000, args.top)
    main = max((s for s in streams if unions[s]), key=lambda s: streams[s]["kernel_union_ns"], default=None)
    main_union = unions.get(main, [])
    observed_activity = {group: merge(span for activity in activities.values() for span in activity.get(group, ()))
                         for group in ("copy", "sdma_with_bytes", "notify_wait", "event_wait", "ai_core_envelope")}
    effective = merge([*(span for intervals in unions.values() for span in intervals), *observed_activity["copy"],
                       *observed_activity["sdma_with_bytes"]])
    rank_idle = gaps(effective, window)
    collective = (allreduce_envelopes(db, tables, identity["device"], window) if args.stream is None and
                  sum(other["device"] == identity["device"] for other in info["identities"]) == 1 else None)
    host = host_view(db, tables, identity["pid"], window, clock, host_window, info["step_time"],
                     stream_kernels, main, main_union, collective, args)
    main_overlap = {}
    if main is not None:
        for group, spans in observed_activity.items():
            if group == "sdma_with_bytes" and payload is None:
                continue
            during_kernel = overlap(main_union, spans)
            main_overlap[group] = {"kernel_ns": during_kernel, "no_kernel_ns": duration(spans) - during_kernel}
    report = dict(**identity, window_ns=window, window_source=source, excluded_streams=sorted(exclusions),
                  short_kernel_ns=args.short_kernel_us * 1000, sdma_byte_metadata=payload is not None,
                  streams=streams, main_stream=main, stream_filter=args.stream,
                  hotspots=hotspots((t for entries in stream_kernels.values() for t in entries), lo, hi,
                                    args.match.casefold(), args.top),
                  main_overlap_ns=main_overlap,
                  device_no_recorded_effective_task={"ns": duration(rank_idle), "gap_bins": gap_bins(rank_idle)},
                  observed_allreduce_envelopes=len(collective) if collective is not None else None, host=host, clock=clock_row)
    return report, host_window, clock.map_intervals(effective) if clock is not None else None


def format_bounds(bounds):
    if bounds is None:
        return "unavailable"
    return "–".join(f"{value / 1e6:.3f}" for value in bounds) + " ms"


def render_host(host, top):
    print(f"Host view: {host['status']}")
    for name, row in host.get("recorded_calls", {}).items():
        print(f"  {name}: {row['count']:,} records / {row['union_ns']/1e6:.3f} ms union across threads / "
              f"{row['longest_call_ns']/1e6:.3f} ms longest call")
    for name, phase in (host.get("phases") or {}).items():
        if phase["status"] != "observed":
            print(f"  {name} ({phase['marker']}): scope not observed")
            continue
        calls = phase["calls"]
        print(f"  {name} ({phase['marker']}): {len(calls):,} scopes / {phase['host_union_ns']/1e6:.3f} ms host union")
        if phase["device_overlap_bounds_ns"] is not None:
            print("    overlap with main stream: " + ", ".join(
                f"{kind} {format_bounds(bounds)}" for kind, bounds in phase["device_overlap_bounds_ns"].items()))
        for call in calls[:top]:
            start, end = call["host_ns"]
            reductions = call["overlapping_allreduce_envelopes_upper_bound"]
            gaps_in_scope = (call["device_overlap_bounds_ns"] or {}).get("short_gaps")
            print(f"    step={call['step_id']} scope={call['scope_index_in_step']} tid={call['tid']} {(end-start)/1e6:.3f} ms; "
                  f"short gap overlap {format_bounds(gaps_in_scope)}; possible AllReduce envelopes "
                  f"{reductions if reductions is not None else 'unavailable'}")
            if call["same_thread_api_overlap_ns"]:
                print("      same-thread API overlap: " + ", ".join(
                    f"{key} {value/1e6:.3f} ms" for key, value in call["same_thread_api_overlap_ns"].items()))
        if len(calls) > top:
            print("    remaining scopes available in --json")
    launches = host.get("runtime_launches_by_stream")
    if launches is None:
        print("  Calibrated runtime launch association unavailable.")
    else:
        print("  Uniquely linked runtime launches by stream (total/short lower bounds): " + ", ".join(
            f"s{sid} {row['all_lower_bound']:,}/{row['short_lower_bound']:,}" for sid, row in launches.items()))
    attribution = host.get("main_stream_attribution")
    if attribution is None:
        print("  Calibrated main-stream enqueue gap split unavailable.")
        return
    for label, row in attribution.get("gap_splits", {}).items():
        print(f"  {label}: linked {row['attributed_gaps']:,}/{row['gaps']:,} gaps, "
              f"{row['attributed_device_ns']/1e6:.3f}/{row['device_ns']/1e6:.3f} ms device time; "
              f"unattributed {row['unattributed_device_ns']/1e6:.3f} ms; "
              f"{row['launch_linked_gaps']:,} linked through runtime launch")
        if row["bounds_host_ns"]:
            print("    host bounds: " + ", ".join(f"{kind} {format_bounds(bounds)}"
                                                    for kind, bounds in row["bounds_host_ns"].items()))
    for example in attribution.get("longest_examples", ()):
        start, end = example["device_gap_ns"]
        print(f"  gap {(end-start)/1e6:.3f} ms: {example['status']}, same-enqueue-thread sync overlap "
              f"{format_bounds(example.get('same_tid_sync_overlap_ns'))}")


def render(report, top):
    print(f"{report['trace']}  rank={report['rank']} PID={report['pid']} device={report['device']}")
    lo, hi = report["window_ns"]
    print(f"Device window [{lo}, {hi}) ns ({report['window_source']}), duration {(hi-lo)/1e6:.3f} ms; "
          f"short kernel <= {report['short_kernel_ns']/1e3:g} us; excluded streams {report['excluded_streams']}")
    for stream, row in report["streams"].items():
        role = " (largest kernel union)" if stream == report["main_stream"] else ""
        print(f"stream {stream}{role}: kernels {row['kernel_count']:,} / short {row['short_kernel_count']:,}; "
              f"union {row['kernel_union_ns']/1e6:.3f} ms ({row['kernel_coverage']:.2%}); "
              f"no kernel {row['no_kernel_ns']/1e6:.3f} ms; longest {row['longest_gap_ns']/1e6:.3f} ms")
        if row["kernel_count"]:
            print("  kernel duration bins (count): " + ", ".join(f"{k} {v['count']:,}" for k, v in row["kernel_duration_bins"].items()))
        print("  gaps (count/ms): " + ", ".join(f"{k} {v['count']}/{v['ns']/1e6:.3f}" for k, v in row['gap_bins'].items()))
        short, tiny = row["both_short"], row["both_short_le_1ms"]
        print(f"  gaps bounded by short kernels: {short['count']:,}/{short['ns']/1e6:.3f} ms; "
              f"of those <=1ms: {tiny['count']:,}/{tiny['ns']/1e6:.3f} ms")
        if row["activity_union_ns"]:
            print("  other device intervals (records / union ms / longest ms): " + ", ".join(
                f"{k} {row['activity_records'][k]:,}/{v/1e6:.3f}/{row['activity_longest_interval_ns'][k]/1e6:.3f}"
                for k, v in sorted(row["activity_union_ns"].items())))
        for route, data in sorted((row["sdma_by_route"] or {}).items()):
            print(f"  SDMA {route}: union {data['union_ns']/1e6:.3f} ms, {data['records']} records, {data['full_task_bytes']} bytes inside, "
                  f"{data['edge_task_bytes']} bytes on clipped tasks, {data['unknown_bytes_records']} with unknown bytes")
        for gap in row["top_gaps"]:
            a, b = gap["start_ns"], gap["end_ns"]
            next_ids = [k["connection_id"] for k in gap["next_kernels"]]
            print(f"  gap {(b-a)/1e6:.3f} ms at [{a}, {b}) ns; edge={gap['edge']}; next connection IDs {next_ids}")
    if report["hotspots"]:
        print("Kernel hotspots (by per-group union, not additive):")
    for row in report["hotspots"]:
        print(f"  s{row['stream']} {row['union_ns']/1e6:.3f} ms x{row['kernel_count']:,} "
              f"{row['name'] or row['kind']} [{row['kind']}] shapes={row['input_shapes']} "
              f"dtypes={row['input_dtypes']} blocks/mix={row['blocks']}/{row['mix_blocks']}")
    if not report["sdma_byte_metadata"]:
        print("SDMA payload metadata unavailable.")
    idle = report["device_no_recorded_effective_task"]
    print(f"Device time without recorded effective work in selected streams: {idle['ns']/1e6:.3f} ms; "
          f"recorded AllReduce envelopes: {report['observed_allreduce_envelopes']}")
    if report["main_overlap_ns"]:
        print("Overlap within the main stream (kernel / no kernel, ms): " + ", ".join(
            f"{name} {row['kernel_ns']/1e6:.3f}/{row['no_kernel_ns']/1e6:.3f}" for name, row in report["main_overlap_ns"].items()))
    render_host(report["host"], top)


def sources(args):
    if args.aligned is not None:
        rows = json.loads(args.aligned.read_text())["ranks"]
        if not rows:
            raise ValueError("Expected at least one rank in the alignment file")
        return [(args.aligned.resolve().parent / (row.get("database") or row["trace"]), row) for row in rows]
    return [(path, None) for path in args.trace]


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("trace", type=Path, nargs="*", help="one exported database per rank of the same run")
    window = parser.add_mutually_exclusive_group(required=True)
    window.add_argument("--list", action="store_true", help="list kernel-producing PID/device pairs and STEP_TIME ids")
    window.add_argument("--steps", nargs=2, type=int, metavar=("FIRST_ID", "LAST_ID"), help="inclusive profiler step ids for a quick look")
    window.add_argument("--window-ns", nargs=2, type=int, metavar=("START", "END"), help="verified device time, not host time")
    window.add_argument("--aligned", type=Path, help="JSON with databases and independently calibrated same-host clock bounds")
    window.add_argument("--clock-markers", metavar="PREFIX", help="fit from dedicated same-host start/middle/end witness scopes")
    parser.add_argument("--pid", type=int)
    parser.add_argument("--device", type=int)
    parser.add_argument("--stream", type=int)
    parser.add_argument("--exclude-stream", action="append", type=int, default=[], help="exclude a known marker/auxiliary stream")
    parser.add_argument("--short-kernel-us", type=int, default=100)
    parser.add_argument("--match", default="", help="scope-name substring with --list; otherwise filter only kernel hotspots")
    parser.add_argument("--phase", action="append", default=[], metavar="STAGE=SCOPE", help="map a phase to an exact host scope name")
    parser.add_argument("--top", type=int, default=5, help="number of gap examples, displayed phase calls and hotspot rows")
    parser.add_argument("--json", action="store_true", help="print exact integer-nanosecond JSON")
    args = parser.parse_args()
    if args.top < 0 or args.short_kernel_us <= 0:
        parser.error("--top must be nonnegative and --short-kernel-us positive")
    if bool(args.aligned) == bool(args.trace):
        parser.error("Provide trace databases or --aligned, not both")
    if (args.window_ns is not None or args.pid is not None or args.device is not None) and len(args.trace) != 1:
        parser.error("Use one database with --window-ns or identity filters; use --aligned for per-rank windows")
    phases = dict(PHASES)
    for spec in args.phase:
        name, _, scope = spec.partition("=")
        if not name or not scope:
            parser.error("Expected --phase STAGE=SCOPE")
        phases[name] = scope
    args.phase = phases
    results, windows, activity = [], [], []
    try:
        inputs = sources(args)
        if len({path.resolve() for path, _ in inputs}) != len(inputs):
            raise ValueError("A database was supplied more than once")
        for path, aligned in inputs:
            path = path.resolve()
            with open_trace(path) as db:
                tables = {name for name, in db.execute("SELECT name FROM sqlite_master WHERE type='table'")}
                info = inventory(db, tables, args.list, args.match)
                if args.list:
                    row = info
                else:
                    row, host_window, spans = build_report(db, tables, info, args, aligned)
                    windows.append(host_window)
                    activity.append(spans)
            results.append(dict(trace=str(path), **row))
        if len(results) > 1 and not args.list:
            ranks = [row["rank"] for row in results if row["rank"] is not None]
            if len(set(ranks)) != len(ranks) or len({row["device"] for row in results}) != len(results):
                raise ValueError("The multi-card summary expects distinct ranks and devices from one run")
    except (KeyError, TypeError, ValueError, OSError, sqlite3.Error) as error:
        parser.exit(2, f"{parser.prog}: {error}\n")
    if args.list:
        print(json.dumps(results[0] if len(results) == 1 else {"traces": results}, indent=2, ensure_ascii=False))
        return
    common = None
    if len(results) > 1:
        if args.stream is not None or args.exclude_stream:
            common = {"status": "streams_filtered"}
        elif args.aligned is None and args.clock_markers is None:
            common = {"status": "independent_clock_alignment_missing"}
        else:
            common = common_idle(windows, activity)
    if args.json:
        print(json.dumps({"ranks": results, "common": common, "hotspot_filter": args.match}, indent=2, ensure_ascii=False))
    else:
        for row in results:
            render(row, args.top)
            if args.match and not row["hotspots"] and args.top:
                print(f"No named/shaped kernel matched {args.match!r}; stream totals still cover all selected tasks.")
        if common is not None:
            print(f"Multi-card common window: {common['status']}; no recorded effective work "
                  f"{format_bounds(common.get('no_recorded_effective_task_bounds_ns'))}")


if __name__ == "__main__":
    main()
