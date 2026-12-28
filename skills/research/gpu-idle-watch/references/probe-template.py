#!/usr/bin/env python3
"""Project gpu-watch probe template (stateless single-shot query).

Rules:
- Run once, print one JSON object to stdout, and exit.
- Never add polling loops (while True/sleep) or session message injection here;
  the host gpu_watch plugin binds sessions, schedules ticks, deduplicates cards,
  and injects [plugin-message] wakeups automatically.
- Local queries prefer pynvml (nvidia-ml-py) when installed and fall back to
  nvidia-smi CSV with safe N/A handling for MIG and virtualized GPUs.
"""
import json
import math
import os
import subprocess
import sys

try:
    import pynvml  # provided by nvidia-ml-py
except ImportError:
    pynvml = None

HOSTS = ["local"]  # Replace with project targets, e.g. ["node-a", "node-b"]
PROJECT_DIR = os.environ.get("GPU_WATCH_PROJECT_DIR") or os.getcwd()
ALLOW_SHARED = os.environ.get("GPU_WATCH_ALLOW_SHARED", "").strip().lower() in ("1", "true", "yes")
RAW_MAX_USED = os.environ.get("GPU_WATCH_MAX_USED_MIB", "").strip()
RAW_MAX_UTIL = os.environ.get("GPU_WATCH_MAX_UTIL_PCT", "").strip()
MAX_USED_MIB = float(RAW_MAX_USED) if RAW_MAX_USED else (None if ALLOW_SHARED else 1024.0)
MAX_UTIL_PCT = float(RAW_MAX_UTIL) if RAW_MAX_UTIL else (None if ALLOW_SHARED else 5.0)
MIN_FREE_MIB = float(os.environ.get("GPU_WATCH_MIN_FREE_MIB", "0"))
MIN_IDLE_CARDS = int(os.environ.get("GPU_WATCH_MIN_IDLE_CARDS", "1"))
RAW_INDICES = os.environ.get("GPU_WATCH_GPU_INDICES", "").strip()
GPU_INDICES = {int(x) for x in RAW_INDICES.split(",") if x.strip()} if RAW_INDICES else None
BACKEND = os.environ.get("GPU_WATCH_BACKEND", "auto").strip().lower()

NVIDIA_CMD = (
    "nvidia-smi --query-gpu=index,uuid,memory.used,memory.free,utilization.gpu "
    "--format=csv,noheader,nounits && printf '\\n--apps--\\n' && "
    "nvidia-smi --query-compute-apps=gpu_uuid --format=csv,noheader,nounits"
)
NA_TOKENS = {"", "N/A", "[N/A]", "NOT SUPPORTED", "[NOT SUPPORTED]", "UNKNOWN", "[UNKNOWN]"}


def parse_opt_float(raw):
    text = str(raw).strip()
    if text.upper() in NA_TOKENS:
        return None
    try:
        val = float(text)
    except ValueError:
        return None
    return val if math.isfinite(val) else None


def run_cmd(argv, timeout=12):
    res = subprocess.run(argv, cwd=PROJECT_DIR, capture_output=True, text=True, timeout=timeout)
    if res.returncode != 0:
        err = (res.stderr or res.stdout or f"exit {res.returncode}").strip().splitlines()[0]
        raise RuntimeError(err)
    return res.stdout


def run_host(host, cmd, timeout=12):
    if host == "local":
        return run_cmd(["bash", "-c", cmd], timeout=timeout)
    return run_cmd(["ssh", "-o", "BatchMode=yes", "-o", "ConnectTimeout=8", "--", host, cmd], timeout=timeout)


def query_local_nvml():
    pynvml.nvmlInit()
    try:
        rows, busy = [], set()
        for idx in range(pynvml.nvmlDeviceGetCount()):
            handle = pynvml.nvmlDeviceGetHandleByIndex(idx)
            raw_uuid = pynvml.nvmlDeviceGetUUID(handle)
            uuid = raw_uuid.decode("utf-8", errors="replace") if isinstance(raw_uuid, bytes) else str(raw_uuid)
            try:
                mem = pynvml.nvmlDeviceGetMemoryInfo(handle)
                used = float(mem.used) / (1024.0 * 1024.0)
                free = float(mem.free) / (1024.0 * 1024.0)
            except pynvml.NVMLError:
                used, free = None, None
            try:
                util = float(pynvml.nvmlDeviceGetUtilizationRates(handle).gpu)
            except pynvml.NVMLError:
                util = None
            try:
                procs = pynvml.nvmlDeviceGetComputeRunningProcesses(handle)
            except pynvml.NVMLError:
                procs = []
            if procs:
                busy.add(uuid)
            rows.append((idx, uuid, used, free, util))
        return rows, busy
    finally:
        try:
            pynvml.nvmlShutdown()
        except Exception:
            pass


def query_nvidia_smi(host):
    raw = run_host(host, NVIDIA_CMD)
    gpu_part, sep, app_part = raw.partition("\n--apps--\n")
    if not sep:
        raise RuntimeError("incomplete nvidia-smi output")
    busy = {
        line.strip()
        for line in app_part.splitlines()
        if line.strip() and line.strip().upper() not in NA_TOKENS
    }
    rows = []
    for line in filter(None, (x.strip() for x in gpu_part.splitlines())):
        parts = [p.strip() for p in line.split(",")]
        if len(parts) < 5:
            raise RuntimeError(f"malformed nvidia-smi row: {line}")
        idx_s, uuid, used_s, free_s, util_s = parts[:5]
        if idx_s.upper() in NA_TOKENS:
            continue
        rows.append((
            int(idx_s),
            uuid,
            parse_opt_float(used_s),
            parse_opt_float(free_s),
            parse_opt_float(util_s),
        ))
    return rows, busy


def evaluate_cards(host, rows, busy):
    monitored, idle = [], []
    for idx, uuid, used, free, util in rows:
        if GPU_INDICES is not None and idx not in GPU_INDICES:
            continue
        monitored.append(idx)
        used_ok = (
            True if MAX_USED_MIB is None
            else (used < MAX_USED_MIB if used is not None else not bool(RAW_MAX_USED))
        )
        util_ok = (
            True if MAX_UTIL_PCT is None
            else (util <= MAX_UTIL_PCT if util is not None else (not ALLOW_SHARED))
        )
        free_ok = (free is not None and free >= MIN_FREE_MIB) if MIN_FREE_MIB > 0 else True
        if used_ok and util_ok and free_ok and (ALLOW_SHARED or uuid not in busy):
            # Keep card id stable across polls (prefer hardware UUID) so dedupe works properly.
            free_txt = f"{free / 1024:.1f} GiB" if free is not None else "N/A"
            extra = ""
            if ALLOW_SHARED and uuid in busy:
                used_txt = f"{used / 1024:.1f} GiB" if used is not None else "N/A"
                util_txt = f"{util:.0f}%" if util is not None else "N/A"
                extra = f"，已用 {used_txt}，利用率 {util_txt}"
            idle.append({"id": f"{host}:{uuid}", "label": f"{host} GPU {idx}（空闲 {free_txt}{extra}）"})
    if GPU_INDICES is not None and not monitored:
        raise RuntimeError(f"no GPUs matched GPU_WATCH_GPU_INDICES={sorted(GPU_INDICES)}")
    if MIN_IDLE_CARDS > 1 and len(idle) < MIN_IDLE_CARDS:
        return [], f"{host} {len(idle)}/{len(monitored)}空（需≥{MIN_IDLE_CARDS}）"
    return idle, f"{host} {len(idle)}/{len(monitored)}空"


def probe_host(host):
    # Replace this function for Ascend NPU, PPU, Slurm, MUSA, or custom project readiness checks.
    if ALLOW_SHARED and MIN_FREE_MIB <= 0 and MAX_USED_MIB is None and MAX_UTIL_PCT is None:
        raise RuntimeError(
            "GPU_WATCH_ALLOW_SHARED=1 requires at least one of GPU_WATCH_MIN_FREE_MIB, GPU_WATCH_MAX_USED_MIB, or GPU_WATCH_MAX_UTIL_PCT"
        )
    use_nvml = host == "local" and pynvml is not None and BACKEND != "smi"
    rows = None
    if use_nvml:
        try:
            rows, busy = query_local_nvml()
        except Exception:
            if BACKEND == "nvml":
                raise
            rows = None
    if rows is None:
        rows, busy = query_nvidia_smi(host)
    return evaluate_cards(host, rows, busy)


def main():
    scopes, failed, summaries, errors = {}, [], [], []
    for host in HOSTS:
        try:
            cards, summary = probe_host(host)
            scopes[host] = cards
            summaries.append(summary)
        except Exception as exc:
            failed.append(host)
            summaries.append(f"{host} 异常")
            errors.append(f"{host}: {exc}")
    if not scopes:
        print("; ".join(errors) or "all hosts failed", file=sys.stderr)
        return 1
    idle = [card for cards in scopes.values() for card in cards]
    print(json.dumps({
        "summary": " · ".join(summaries),
        "idle": idle,
        "scopes": scopes,
        "failedScopes": failed,
        "errors": errors,
    }, ensure_ascii=False))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
