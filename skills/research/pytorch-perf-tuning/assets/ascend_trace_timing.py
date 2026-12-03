"""Interval and host-side evidence for the Ascend SQLite report."""

from bisect import bisect_left, bisect_right
from collections import Counter, defaultdict
from dataclasses import dataclass
from functools import cache, cached_property
from heapq import nlargest
from itertools import accumulate, combinations, pairwise
from math import ceil, floor, isfinite

GAP_LIMITS_NS = (100_000, 1_000_000, 10_000_000, 100_000_000)
GAP_LABELS = ("<=100us", "100us-1ms", "1-10ms", "10-100ms", ">100ms")


def merge(intervals):
    merged = []
    for start, end in sorted(intervals):
        if merged and start <= merged[-1][1]:
            merged[-1][1] = max(end, merged[-1][1])
        else:
            merged.append([start, end])
    return merged


def duration(intervals):
    return sum(end - start for start, end in intervals)


def clip(intervals, window):
    lo, hi = window
    return [(max(a, lo), min(b, hi)) for a, b in intervals if a < hi and lo < b]


def gaps(merged, window):
    lo, hi = window
    return [(a, b) for a, b in zip([lo, *(y for _, y in merged)], [*(x for x, _ in merged), hi]) if a < b]


def gap_bins(spans):
    bins = {label: {"count": 0, "ns": 0} for label in GAP_LABELS}
    for a, b in spans:
        bucket = bins[GAP_LABELS[bisect_left(GAP_LIMITS_NS, b - a)]]
        bucket["count"] += 1
        bucket["ns"] += b - a
    return bins


def overlap(left, right):
    i = j = total = 0
    while i < len(left) and j < len(right):
        a, b = left[i]
        x, y = right[j]
        total += max(0, min(b, y) - max(a, x))
        if b <= y:
            i += 1
        else:
            j += 1
    return total


def overlap_scope(scope, spans):
    lo, hi = scope
    index = bisect_right(spans, lo, key=lambda span: span[1])
    total = 0
    while index < len(spans) and spans[index][0] < hi:
        a, b = spans[index]
        total += min(b, hi) - max(a, lo)
        index += 1
    return total


@dataclass(frozen=True)
class Clock:
    origin: int
    vertices: list

    @cached_property
    def bounds(self):
        origin, vertices = self.origin, self.vertices

        @cache
        def at(device_ns):
            delta = (device_ns - origin) / 1e9
            offsets = [offset + drift * delta for offset, drift in vertices]
            return device_ns + floor(min(offsets)), device_ns + ceil(max(offsets))

        return at

    def host_window(self, device_window):
        a, b = device_window
        return self.bounds(a)[1], self.bounds(b)[0]

    def duration_upper(self, device_length):
        return device_length + ceil(max(drift for _, drift in self.vertices) * (device_length / 1e9))

    def map_intervals(self, spans):
        inside, outside = [], []
        for a, b in spans:
            a_lo, a_hi = self.bounds(a)
            b_lo, b_hi = self.bounds(b)
            if a_hi < b_lo:
                inside.append((a_hi, b_lo))
            outside.append((a_lo, b_hi))
        return merge(inside), merge(outside)


def common_idle(windows, activity):
    window = max(lo for lo, _ in windows), min(hi for _, hi in windows)
    if window[0] >= window[1]:
        return {"status": "no_guaranteed_shared_window"}
    known_busy, possible_busy = (merge(span for pair in activity for span in clip(pair[i], window)) for i in (0, 1))
    certain, possible = gaps(possible_busy, window), gaps(known_busy, window)
    return {"status": "calibrated_bounds", "host_window_ns": window,
                "no_recorded_effective_task_bounds_ns": [duration(certain), duration(possible)],
                "gap_bins_certain": gap_bins(certain), "gap_bins_possible": gap_bins(possible),
                "longest_certain_ns": max((b - a for a, b in certain), default=0),
                "longest_possible_ns": max((b - a for a, b in possible), default=0)}


def alignment_clock(row, identity):
    if (row["pid"], row["card"]) != (identity["pid"], identity["device"]):
        raise ValueError("Alignment PID/device does not match the trace")
    vertices, origin = row["vertices"], row["origin_ns"]
    if (type(origin) is not int or not vertices or any(len(v) != 2 or not all(isfinite(x) for x in v)
                                                     or v[1] <= -1e9 for v in vertices)):
        raise ValueError("Invalid alignment origin or vertices")
    return Clock(origin, vertices)


def fit_vertices(witnesses, origin):
    # Witness bounds: CANN launch entry <= device start; device end <= same-stream sync return.
    lower = [((a - origin) / 1e9, launch - a) for a, _, launch, _ in witnesses]
    upper = [((b - origin) / 1e9, sync - b) for _, b, _, sync in witnesses]
    vertices = set()
    for (x, p), (y, q) in combinations(lower + upper, 2):
        if x == y:
            continue
        drift = (p - q) / (x - y)
        offset = p - x * drift
        if (all(offset + t * drift >= bound - 1e-3 for t, bound in lower)
                and all(offset + t * drift <= bound + 1e-3 for t, bound in upper)):
            vertices.add((offset, drift))
    if not vertices or any(drift <= -1e9 for _, drift in vertices):
        raise ValueError("No increasing clock map satisfies the causal witnesses")
    return sorted(vertices)


def calibrate_markers(db, tables, identity, prefix):
    if not {"PYTORCH_API", "CANN_API"} <= tables:
        raise ValueError("Clock markers need both PYTORCH_API and CANN_API")
    pid, card = identity["pid"], identity["device"]
    labels = [f"{prefix}.{part}.{i}" for part in ("start", "middle", "end") for i in range(5)]
    scopes = named_scopes(db, pid, labels)
    if [name for _, _, _, name in scopes] != labels or len({tid for _, _, tid, _ in scopes}) != 1 or any(
            b > x for (_, b, _, _), (x, _, _, _) in pairwise(scopes)):
        raise ValueError("Expected distinct ordered start/middle/end clock scopes on one host thread")
    candidates = defaultdict(list)
    for stream, a, b, conn in db.execute("""WITH kernels AS (
        SELECT DISTINCT t.streamId,t.startNs,t.endNs,t.connectionId,t.globalTaskId
        FROM TASK t JOIN STRING_IDS n ON n.id=t.taskType WHERE t.globalPid=? AND t.deviceId=?
        AND t.streamId IS NOT NULL AND substr(n.value,1,7)='KERNEL_' AND t.endNs>t.startNs)
        SELECT streamId,startNs,endNs,connectionId FROM kernels WHERE streamId IN (
            SELECT streamId FROM kernels GROUP BY streamId HAVING COUNT(*)=?) ORDER BY startNs""", (pid, card, len(labels))):
        candidates[stream].append((a, b, conn))
    returns = []
    for a, b, tid, _ in scopes:
        sync, = db.execute("""SELECT MAX(c.endNs) FROM CANN_API c JOIN STRING_IDS n ON n.id=c.name
            WHERE c.globalTid=? AND c.startNs>=? AND c.endNs<=? AND n.value GLOB 'aclrtSynchronizeStream*'""",
                           (tid, a, b)).fetchone()
        if sync is None:
            raise ValueError("Clock marker is missing a same-thread stream synchronization")
        returns.append(sync)
    valid = []
    for stream, markers in candidates.items():
        if (len(markers) != len(labels) or len({conn for _, _, conn in markers}) != len(labels)
                or any(conn is None or conn < 0 for _, _, conn in markers)
                or any(b > a for (_, b, _), (a, _, _) in pairwise(markers))):
            continue
        witnesses = []
        for (start, end, conn), (a, _, _, _), sync in zip(markers, scopes, returns):
            launch = db.execute("""SELECT DISTINCT c.startNs FROM CANN_API c JOIN STRING_IDS n ON n.id=c.name
                WHERE c.connectionId=? AND c.globalTid>=? AND c.globalTid<? AND n.value='launch'""",
                                (conn, pid << 32, (pid + 1) << 32)).fetchall()
            if len(launch) != 1 or not a <= launch[0][0] <= sync:
                break
            witnesses.append((start, end, launch[0][0], sync))
        if len(witnesses) == len(labels):
            valid.append((stream, witnesses))
    if len(valid) != 1:
        raise ValueError("Expected one dedicated marker stream with uniquely linked causal launches")
    (stream, witnesses), = valid
    origin = witnesses[0][0]
    fit = [witness for i, witness in enumerate(witnesses) if i % 5 in (0, 2, 4)]
    vertices = fit_vertices(fit, origin)
    fit_vertices(witnesses, origin)  # Check independent holdouts without tightening the reported bounds.
    clock = Clock(origin, vertices)
    heldout = [w for i, w in enumerate(witnesses) if i % 5 in (1, 3)]
    widths = [hi - lo for w in heldout for lo, hi in map(clock.bounds, w[:2])]
    return {"pid": pid, "card": card, "origin_ns": origin, "vertices": vertices, "marker_stream_id": stream,
                "device_window_ns": [witnesses[4][1], witnesses[10][0]], "fit_count": len(fit), "heldout_count": len(heldout),
                "max_heldout_map_width_ns": max(widths), "witnesses": [
                    {"name": name, "device_start": a, "device_end": b, "host_start": launch, "host_end": sync}
                    for name, (a, b, launch, sync) in zip(labels, witnesses)]}


@dataclass(frozen=True, slots=True)
class Call:
    start: int
    end: int
    tid: int
    connection: int | None
    name: str

    @property
    def operator(self):
        return self.name.partition("@")[2]


def is_launch(name):
    return name == "launch" or name.startswith(("aclrtLaunch", "Launch_"))


def read_host(db, tables, pid):
    tids = pid << 32, (pid + 1) << 32
    runtime = ([Call(*row) for row in db.execute("""
        SELECT DISTINCT c.startNs,c.endNs,c.globalTid,c.connectionId,n.value
        FROM CANN_API c JOIN STRING_IDS n ON n.id=c.name WHERE c.globalTid>=? AND c.globalTid<? AND c.endNs>=c.startNs
        """, tids)] if "CANN_API" in tables else None)
    queue = ([Call(*row) for row in db.execute("""
        SELECT DISTINCT CAST(p.startNs AS INTEGER),CAST(p.endNs AS INTEGER),p.globalTid,c.connectionId,n.value
        FROM PYTORCH_API p JOIN STRING_IDS n ON n.id=p.name JOIN CONNECTION_IDS c ON c.id=p.connectionId
        WHERE p.globalTid>=? AND p.globalTid<? AND (n.value LIKE '%Enqueue%' OR n.value LIKE '%Dequeue%')
        AND CAST(p.endNs AS INTEGER)>=CAST(p.startNs AS INTEGER)
        """, tids)] if {"PYTORCH_API", "CONNECTION_IDS"} <= tables else None)
    return runtime, queue


def named_scopes(db, pid, phases):
    return db.execute(f"""SELECT DISTINCT CAST(p.startNs AS INTEGER),CAST(p.endNs AS INTEGER),p.globalTid,n.value
        FROM PYTORCH_API p JOIN STRING_IDS n ON n.id=p.name
        WHERE p.globalTid>=? AND p.globalTid<? AND n.value IN ({','.join('?' for _ in phases)})
        AND CAST(p.endNs AS INTEGER)>CAST(p.startNs AS INTEGER) ORDER BY 1,2,3""",
                      (pid << 32, (pid + 1) << 32, *phases)).fetchall()


def recorded_calls(runtime, queue, window):
    groups = {}
    if runtime is not None:
        groups.update(synchronize=[c for c in runtime if c.name.startswith(("aclrtSynchronize", "aclmdlSynchronize"))],
                      memcpy=[c for c in runtime if c.name.startswith("aclrtMemcpy")],
                      launch=[c for c in runtime if is_launch(c.name)])
    if queue is not None:
        groups.update(enqueue=[c for c in queue if "Enqueue" in c.name], dequeue=[c for c in queue if "Dequeue" in c.name])
    lo, hi = window
    stats, by_tid = {}, {}
    for name, calls in groups.items():
        # One PyTorch API row can own several connection IDs.
        observed = {(c.start, c.end, c.tid, c.name) for c in calls if c.start < hi and (lo < c.end or lo == c.start)}
        spans = merge(clip(((a, b) for a, b, _, _ in observed if a < b), window))
        stats[name] = {"count": len(observed), "union_ns": duration(spans),
                           "longest_call_ns": max((min(b, hi) - max(a, lo) for a, b, _, _ in observed), default=0),
                           "by_name": dict(Counter(n for _, _, _, n in observed))}
        if name in ("synchronize", "memcpy"):
            threads = defaultdict(list)
            # Gap bounds can extend outside the guaranteed window used for the host totals.
            for call in calls:
                if call.start < call.end:
                    threads[call.tid].append((call.start, call.end))
            by_tid[name] = {tid: merge(spans) for tid, spans in threads.items()}
    return stats, by_tid


class QueueLinks:
    def __init__(self, runtime, queue):
        self.runtime = defaultdict(set)
        self.enqueue = defaultdict(set)
        workers = defaultdict(set)
        for call in runtime:
            self.runtime[call.connection].add(call)
        for call in queue:
            if "Enqueue" in call.name:
                self.enqueue[call.connection].add(call)
        for call in queue + runtime:
            if "Dequeue" in call.name:
                workers[call.tid].add(call)
        self.workers = {tid: sorted(rows, key=lambda c: (c.start, c.end, c.name)) for tid, rows in workers.items()}
        self.worker_starts = {tid: [call.start for call in rows] for tid, rows in self.workers.items()}
        self.worker_max_ends = {tid: list(accumulate((call.end for call in rows), max)) for tid, rows in self.workers.items()}

    def link(self, conn):
        if conn is None or conn < 0:
            return "missing_connection", None
        candidates = self.runtime.get(conn, ())
        if len(candidates) > 1:
            return "ambiguous_runtime", None
        api = next(iter(candidates), None)
        launch = api if api is not None and is_launch(api.name) else None
        queue = set(self.enqueue.get(conn, ()))
        worker = None
        if api is not None:
            index = bisect_right(self.worker_starts.get(api.tid, ()), api.start) - 1
            while index >= 0 and self.worker_max_ends[api.tid][index] >= api.end:
                call = self.workers[api.tid][index]
                if call.end >= api.end:
                    matched = {c for c in self.enqueue.get(call.connection, ()) if not call.operator or c.operator == call.operator}
                    if matched:
                        queue.update(matched)
                        if worker is None:
                            worker = call
                        elif call.connection != worker.connection:
                            return "ambiguous_dequeue", None
                index -= 1
        if len(queue) != 1:
            return ("ambiguous_enqueue" if queue else "missing_enqueue"), None
        enqueue, = queue
        later = [c.start for c in (worker, launch) if c is not None]
        if any(t < enqueue.start for t in later):
            return "inconsistent_host_order", None
        return "linked", (enqueue, min([enqueue.end, *later]), worker, launch)


def proven_launches(kernels, links, clock, lo, short_ns):
    all_launches, short_launches = set(), set()
    for task in kernels:
        if task.start < lo or task.connection is None or task.connection < 0:
            continue
        candidates = links.runtime.get(task.connection, ())
        if len(candidates) != 1:
            continue
        launch, = candidates
        if not is_launch(launch.name) or launch.start > clock.bounds(task.start)[0]:
            continue
        all_launches.add(launch)
        if task.end - task.start <= short_ns:
            short_launches.add(launch)
    return {"all_lower_bound": len(all_launches), "short_lower_bound": len(short_launches)}


def split_gaps(gap_intervals, kernels, links, clock, window, sync, top):
    heads = defaultdict(set)
    for task in kernels:
        heads[task.start].add(task.connection)
    totals = {key: {"gaps": 0, "attributed_gaps": 0, "launch_linked_gaps": 0, "device_ns": 0, "attributed_device_ns": 0, "bounds_host_ns": {}}
              for key in ("all", "<=1ms", ">100ms")}
    reasons, examples = Counter(), []
    top_gaps = set(nlargest(top, gap_intervals, key=lambda span: span[1] - span[0]))
    for a, b in gap_intervals:
        length = b - a
        bins = [totals["all"]]
        edge = a == window[0] or b == window[1]
        if not edge and length <= GAP_LIMITS_NS[1]:
            bins.append(totals["<=1ms"])
        elif not edge and length > GAP_LIMITS_NS[-1]:
            bins.append(totals[">100ms"])
        for row in bins:
            row["gaps"] += 1
            row["device_ns"] += length
        connections = heads.get(b, ())
        if edge:
            status, chain = "window_edge", None
        elif len(connections) != 1:
            status, chain = "non_unique_next_kernel_connection", None
        else:
            status, chain = links.link(next(iter(connections)))
        bounds, phases = {}, {}
        if chain is not None:
            call, submitted, worker, launch = chain
            a_lo, a_hi = clock.bounds(a)
            b_lo, b_hi = clock.bounds(b)
            if max(c.start for c in (call, worker, launch) if c is not None) > b_lo:
                status = "device_order_unverified"
            else:
                bounds = {
                    "before_enqueue": [max(0, min(b_lo, call.start) - a_hi), max(0, min(b_hi, submitted) - a_lo)],
                    "after_enqueue": [max(0, b_lo - max(a_hi, submitted)), max(0, b_hi - max(a_lo, call.start))],
                }
                if launch is not None:
                    bounds["after_launch"] = [max(0, b_lo - max(a_hi, launch.end)), max(0, b_hi - max(a_lo, launch.start))]
                upper = clock.duration_upper(length)
                bounds = {key: [low, min(high, upper)] for key, (low, high) in bounds.items()}
                for row in bins:
                    row["attributed_gaps"] += 1
                    row["launch_linked_gaps"] += launch is not None
                    row["attributed_device_ns"] += length
                    for key, (low, high) in bounds.items():
                        dst = row["bounds_host_ns"].setdefault(key, [0, 0])
                        dst[0] += low
                        dst[1] += high
                if (a, b) in top_gaps:
                    phases = {"enqueue_tid": call.tid, "enqueue_ns": [call.start, call.end],
                                  "dequeue_ns": [worker.start, worker.end] if worker else None,
                                  "launch_ns": [launch.start, launch.end] if launch else None,
                                  "same_tid_sync_overlap_ns": [sum(overlap_scope(span, sync.get(call.tid, ())) for span in spans)
                                                            for spans in clock.map_intervals([(a, b)])]}
        reasons[status] += 1
        if (a, b) in top_gaps:
            examples.append(dict(device_gap_ns=[a, b], status=status, bounds_host_ns=bounds, **phases))
    for row in totals.values():
        row["unattributed_device_ns"] = row["device_ns"] - row["attributed_device_ns"]
    return {"gap_splits": totals, "statuses": dict(reasons), "longest_examples": sorted(
        examples, key=lambda row: row["device_gap_ns"][0] - row["device_gap_ns"][1])}


def phase_report(scopes, phase_names, host_window, step_times, mapped, allreduces, by_tid):
    if scopes is None:
        return None
    rows = {}
    lo, hi = host_window
    for phase, name in phase_names.items():
        hits = [(a, b, tid) for a, b, tid, label in scopes if label == name and a < hi and lo < b]
        if not hits:
            rows[phase] = {"marker": name, "status": "no_observed_scope"}
            continue
        spans = merge(clip(((a, b) for a, b, _ in hits), host_window))
        calls, counts_by_step = [], Counter()
        for a, b, tid in hits:
            inside = (max(a, lo), min(b, hi))
            matching = [step for step, x, y in step_times if x <= a < b <= y]
            step_id, scope_index = None, None
            if len(matching) == 1:
                step_id, = matching
                counts_by_step[step_id] += 1
                scope_index = counts_by_step[step_id]
            collective = (sum(overlap_scope(inside, possible) > 0 for possible in allreduces)
                          if allreduces is not None else None)
            calls.append({"host_ns": inside, "tid": tid, "step_id": step_id, "scope_index_in_step": scope_index,
                              "clipped": (a, b) != inside, "overlapping_allreduce_envelopes_upper_bound": collective,
                              "same_thread_api_overlap_ns": {key: overlap_scope(inside, threads.get(tid, ()))
                                                          for key, threads in by_tid.items()},
                              "device_overlap_bounds_ns": {k: [overlap_scope(inside, bound) for bound in pair]
                                                        for k, pair in mapped.items()} if mapped is not None else None})
        rows[phase] = {"marker": name, "status": "observed", "calls": calls, "host_union_ns": duration(spans),
                           "device_overlap_bounds_ns": {k: [overlap(spans, bound) for bound in pair]
                                                     for k, pair in mapped.items()} if mapped is not None else None}
    return rows
