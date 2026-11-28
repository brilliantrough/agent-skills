#!/usr/bin/env python3
"""Zero-dependency experimental surrogate calibration CLI.

Supports three calibration workflows:
  impl    - Implementation decoupling & TOST equivalence (Branch A)
  proxy   - Evaluation proxy fidelity, CRN & Green/Gray thresholds (Branch B)
  horizon - Training horizon / model scale curve-crossing audit (Branch C)
"""
from __future__ import annotations

import argparse
import csv
import itertools
import json
import math
import pathlib
import statistics
import sys
from typing import Any


def die(msg: str, code: int = 2) -> None:
    print(f"ERROR: {msg}", file=sys.stderr)
    raise SystemExit(code)


def parse_finite_float(raw: Any, field: str, row_idx: int) -> float:
    if raw is None or (isinstance(raw, str) and not raw.strip()):
        die(f"row {row_idx}: missing numeric value for '{field}'")
    if isinstance(raw, bool):
        die(f"row {row_idx}: boolean is not numeric for '{field}'")
    try:
        val = float(raw)
    except (TypeError, ValueError) as exc:
        die(f"row {row_idx}: invalid number {raw!r} for '{field}': {exc}")
    if not math.isfinite(val):
        die(f"row {row_idx}: non-finite value {raw!r} for '{field}'")
    return val


def opt_str(row: dict[str, Any], col: str) -> str:
    raw = row.get(col)
    return "" if raw is None else str(raw).strip()


def load_rows(path_str: str, required_cols: tuple[str, ...]) -> list[dict[str, Any]]:
    path = pathlib.Path(path_str)
    if not path.is_file():
        die(f"input file not found: {path_str}")
    text = path.read_text(encoding="utf-8")
    if not text.strip():
        die(f"input file is empty: {path_str}")

    rows: list[dict[str, Any]]
    is_json = path.suffix.lower() == ".json" or text.lstrip().startswith("[")
    if is_json:
        try:
            data = json.loads(text)
        except json.JSONDecodeError as exc:
            die(f"invalid JSON in {path_str}: {exc}")
        if not isinstance(data, list) or not data:
            die(f"JSON input must be a non-empty list of objects: {path_str}")
        rows = []
        for idx, item in enumerate(data, 1):
            if not isinstance(item, dict):
                die(f"JSON row {idx} is not an object")
            rows.append({str(k).strip(): v for k, v in item.items()})
    else:
        reader = csv.DictReader(text.splitlines())
        if not reader.fieldnames:
            die(f"CSV missing header row: {path_str}")
        fieldnames = [f.strip() if f is not None else "" for f in reader.fieldnames]
        reader.fieldnames = fieldnames
        rows = []
        for row in reader:
            if all((v is None or not str(v).strip()) for v in row.values()):
                continue
            cleaned: dict[str, Any] = {}
            for k, v in row.items():
                if k is None:
                    die(f"CSV row has extra unnamed columns: {row}")
                cleaned[k] = v.strip() if isinstance(v, str) else v
            rows.append(cleaned)
        if not rows:
            die(f"CSV has no data rows: {path_str}")

    for idx, row in enumerate(rows, 1):
        for col in required_cols:
            if col not in row or row[col] is None or (isinstance(row[col], str) and not row[col].strip()):
                die(f"row {idx}: missing required column '{col}'")
    return rows


# ---------------------------------------------------------------------------
# Exact Student-t quantile & rank correlation helpers (stdlib only)
# ---------------------------------------------------------------------------

def _betacf(a: float, b: float, x: float) -> float:
    """Modified Lentz continued fraction for regularized incomplete beta."""
    maxit = 200
    eps = 3.0e-14
    fpmin = 1.0e-300
    qab = a + b
    qap = a + 1.0
    qam = a - 1.0
    c = 1.0
    d = 1.0 - qab * x / qap
    if abs(d) < fpmin:
        d = fpmin
    d = 1.0 / d
    h = d
    for m in range(1, maxit + 1):
        m2 = 2 * m
        aa = m * (b - m) * x / ((qam + m2) * (a + m2))
        d = 1.0 + aa * d
        if abs(d) < fpmin:
            d = fpmin
        c = 1.0 + aa / c
        if abs(c) < fpmin:
            c = fpmin
        d = 1.0 / d
        h *= d * c
        aa = -(a + m) * (qab + m) * x / ((a + m2) * (qap + m2))
        d = 1.0 + aa * d
        if abs(d) < fpmin:
            d = fpmin
        c = 1.0 + aa / c
        if abs(c) < fpmin:
            c = fpmin
        d = 1.0 / d
        delta = d * c
        h *= delta
        if abs(delta - 1.0) < eps:
            break
    return h


def betainc(a: float, b: float, x: float) -> float:
    """Regularized incomplete beta function I_x(a, b)."""
    if x <= 0.0:
        return 0.0
    if x >= 1.0:
        return 1.0
    if x > (a + 1.0) / (a + b + 2.0):
        return 1.0 - betainc(b, a, 1.0 - x)
    log_bt = (
        math.lgamma(a + b)
        - math.lgamma(a)
        - math.lgamma(b)
        + a * math.log(x)
        + b * math.log1p(-x)
    )
    bt = math.exp(log_bt)
    return bt * _betacf(a, b, x) / a


def t_upper_tail(t_val: float, df: float) -> float:
    """P(T > t_val) for Student-t with df degrees of freedom (t_val >= 0)."""
    if t_val <= 0.0:
        return 0.5
    if df > 1.0e6:
        return 1.0 - statistics.NormalDist().cdf(t_val)
    x = df / (df + t_val * t_val)
    return 0.5 * betainc(0.5 * df, 0.5, x)


def t_crit(df: float, p_one_tail: float) -> float:
    """Critical value t such that P(T > t) = p_one_tail for 0 < p < 0.5."""
    if df <= 0.0:
        die(f"degrees of freedom must be positive, got {df}")
    if not (0.0 < p_one_tail < 0.5):
        die(f"p_one_tail must be in (0, 0.5), got {p_one_tail}")
    if df > 1.0e6:
        return statistics.NormalDist().inv_cdf(1.0 - p_one_tail)
    lo = 0.0
    hi = 2.0
    while t_upper_tail(hi, df) > p_one_tail:
        hi *= 2.0
        if hi > 1.0e9:
            break
    for _ in range(90):
        mid = 0.5 * (lo + hi)
        if t_upper_tail(mid, df) > p_one_tail:
            lo = mid
        else:
            hi = mid
    return 0.5 * (lo + hi)


def kendall_tau_b(xs: list[float], ys: list[float]) -> float | None:
    """Kendall's tau-b rank correlation with tie correction."""
    n = len(xs)
    if n < 2:
        return None
    concordant = 0
    discordant = 0
    for i in range(n):
        for j in range(i + 1, n):
            dx = xs[i] - xs[j]
            dy = ys[i] - ys[j]
            prod = dx * dy
            if prod > 0.0:
                concordant += 1
            elif prod < 0.0:
                discordant += 1

    def tie_pairs(vals: list[float]) -> int:
        counts: dict[float, int] = {}
        for v in vals:
            counts[v] = counts.get(v, 0) + 1
        return sum(c * (c - 1) // 2 for c in counts.values() if c > 1)

    n0 = n * (n - 1) // 2
    n1 = tie_pairs(xs)
    n2 = tie_pairs(ys)
    denom_sq = (n0 - n1) * (n0 - n2)
    if denom_sq <= 0:
        return None
    return (concordant - discordant) / math.sqrt(denom_sq)


def _avg_ranks(vals: list[float]) -> list[float]:
    n = len(vals)
    order = sorted(range(n), key=lambda idx: vals[idx])
    ranks = [0.0] * n
    i = 0
    while i < n:
        j = i
        while j + 1 < n and vals[order[j + 1]] == vals[order[i]]:
            j += 1
        avg_r = 0.5 * (i + j) + 1.0
        for k in range(i, j + 1):
            ranks[order[k]] = avg_r
        i = j + 1
    return ranks


def spearman_rho(xs: list[float], ys: list[float]) -> float | None:
    """Spearman rank correlation with average-rank tie handling."""
    n = len(xs)
    if n < 2:
        return None
    rx = _avg_ranks(xs)
    ry = _avg_ranks(ys)
    mx = statistics.mean(rx)
    my = statistics.mean(ry)
    sxx = sum((a - mx) ** 2 for a in rx)
    syy = sum((b - my) ** 2 for b in ry)
    if sxx <= 0.0 or syy <= 0.0:
        return None
    sxy = sum((a - mx) * (b - my) for a, b in zip(rx, ry))
    return sxy / math.sqrt(sxx * syy)


def top_k_names(scores: dict[str, float], k: int, direction: str) -> set[str]:
    reverse = direction == "higher"
    ordered = sorted(scores.items(), key=lambda kv: (-kv[1] if reverse else kv[1], kv[0]))
    return {name for name, _ in ordered[:k]}


def fmt_num(val: float | None, digits: int = 4) -> str:
    if val is None:
        return "N/A"
    return f"{val:.{digits}f}"


# ---------------------------------------------------------------------------
# Subcommand: impl (Branch A - Implementation Decoupling & Method Robustness)
# ---------------------------------------------------------------------------

def run_impl(args: argparse.Namespace) -> dict[str, Any]:
    if not (0.0 < args.alpha < 0.5):
        die(f"--alpha must be in (0, 0.5), got {args.alpha}")
    if args.tol is not None and (not math.isfinite(args.tol) or args.tol <= 0.0):
        die(f"--tol must be a positive finite number, got {args.tol}")

    rows = load_rows(args.input, ("config", "impl", "seed", "value"))
    data: dict[str, dict[str, dict[str, float]]] = {}
    all_impls: set[str] = set()
    for idx, row in enumerate(rows, 1):
        cfg = str(row["config"]).strip()
        impl = str(row["impl"]).strip()
        seed = str(row["seed"]).strip()
        val = parse_finite_float(row["value"], "value", idx)
        all_impls.add(impl)
        if impl not in (args.ref, args.fast):
            continue
        by_seed = data.setdefault(cfg, {}).setdefault(impl, {})
        if seed in by_seed:
            die(f"row {idx}: duplicate (config={cfg!r}, impl={impl!r}, seed={seed!r})")
        by_seed[seed] = val

    if not any(args.ref in impl_map for impl_map in data.values()):
        die(f"no rows found for reference impl {args.ref!r} (seen: {sorted(all_impls)})")
    if not any(args.fast in impl_map for impl_map in data.values()):
        die(f"no rows found for fast impl {args.fast!r} (seen: {sorted(all_impls)})")

    warnings: list[str] = []
    # Pooled intrinsic seed noise sigma_seed across reference implementation configs.
    ref_ss = 0.0
    ref_df = 0
    for cfg, impl_map in sorted(data.items()):
        r_vals = list(impl_map.get(args.ref, {}).values())
        if len(r_vals) >= 2:
            ref_ss += (len(r_vals) - 1) * statistics.variance(r_vals)
            ref_df += len(r_vals) - 1
    sigma_seed_ref = math.sqrt(ref_ss / ref_df) if ref_df > 0 else None

    shared_configs: list[str] = []
    for cfg in sorted(data):
        impl_map = data[cfg]
        if args.ref in impl_map and args.fast in impl_map:
            shared_configs.append(cfg)
        else:
            missing = args.fast if args.ref in impl_map else args.ref
            warnings.append(f"config {cfg!r} missing impl {missing!r}; excluded from paired comparison")

    if not shared_configs:
        die(f"no config has both {args.ref!r} and {args.fast!r}")

    per_config: list[dict[str, Any]] = []
    stats_by_cfg: dict[str, dict[str, Any]] = {}
    tost_pct = int(round(100 * (1.0 - 2.0 * args.alpha)))
    ci_pct = int(round(100 * (1.0 - args.alpha)))

    for cfg in shared_configs:
        r_map = data[cfg][args.ref]
        f_map = data[cfg][args.fast]
        r_vals = list(r_map.values())
        f_vals = list(f_map.values())
        common_seeds = sorted(set(r_map) & set(f_map))

        if len(common_seeds) >= 2:
            if len(common_seeds) < len(r_vals) or len(common_seeds) < len(f_vals):
                warnings.append(
                    f"config {cfg!r}: paired on {len(common_seeds)} shared seeds "
                    f"(dropped unmatched seeds: ref={len(r_vals)}, fast={len(f_vals)})"
                )
            r_cmp = [r_map[s] for s in common_seeds]
            f_cmp = [f_map[s] for s in common_seeds]
            r_mean = statistics.mean(r_cmp)
            f_mean = statistics.mean(f_cmp)
            r_std = statistics.stdev(r_cmp)
            f_std = statistics.stdev(f_cmp)
            diffs = [f - r for r, f in zip(r_cmp, f_cmp)]
            delta = statistics.mean(diffs)
            se = statistics.stdev(diffs) / math.sqrt(len(diffs))
            df = float(len(diffs) - 1)
            mode = "paired"
        else:
            r_mean = statistics.mean(r_vals)
            f_mean = statistics.mean(f_vals)
            r_std = statistics.stdev(r_vals) if len(r_vals) >= 2 else None
            f_std = statistics.stdev(f_vals) if len(f_vals) >= 2 else None
            if len(r_vals) >= 2 and len(f_vals) >= 2:
                delta = f_mean - r_mean
                vr = statistics.variance(r_vals) / len(r_vals)
                vf = statistics.variance(f_vals) / len(f_vals)
                se = math.sqrt(vr + vf)
                if se == 0.0:
                    df = float(len(r_vals) + len(f_vals) - 2)
                else:
                    df = ((vr + vf) ** 2) / ((vr ** 2) / (len(r_vals) - 1) + (vf ** 2) / (len(f_vals) - 1))
                mode = "unpaired"
            else:
                entry = {
                    "config": cfg,
                    "n_ref": len(r_vals),
                    "n_fast": len(f_vals),
                    "n_paired": len(common_seeds),
                    "ref_mean": r_mean,
                    "ref_std": r_std,
                    "fast_mean": f_mean,
                    "fast_std": f_std,
                    "mode": "insufficient",
                    "delta": f_mean - r_mean,
                    "se": None,
                    "df": None,
                    "tost_ci": None,
                    "ci_95": None,
                    "min_cert_tol": None,
                    "non_inferior_lower": None,
                    "non_inferior": None,
                    "equivalent": None,
                    "shift_direction": "none",
                    "delta_over_seed_sigma": None,
                    "verdict": "INSUFFICIENT_REPLICATES",
                }
                per_config.append(entry)
                stats_by_cfg[cfg] = entry
                continue

        entry: dict[str, Any] = {
            "config": cfg,
            "n_ref": len(r_vals),
            "n_fast": len(f_vals),
            "n_paired": len(common_seeds),
            "ref_mean": r_mean,
            "ref_std": r_std,
            "fast_mean": f_mean,
            "fast_std": f_std,
        }

        t_tost = t_crit(df, args.alpha)
        t_two = t_crit(df, 0.5 * args.alpha)
        tost_ci = [delta - t_tost * se, delta + t_tost * se]
        ci_95 = [delta - t_two * se, delta + t_two * se]
        min_cert_tol = max(abs(tost_ci[0]), abs(tost_ci[1]))
        ratio = (abs(delta) / sigma_seed_ref) if (sigma_seed_ref is not None and sigma_seed_ref > 0.0) else None
        sign = 1.0 if args.direction == "higher" else -1.0
        non_inferior_lower = sign * delta - t_tost * se
        excludes_zero = ci_95[0] > 0.0 or ci_95[1] < 0.0
        shift_direction = ("degrading" if sign * delta < 0.0 else "improving") if excludes_zero else "none"
        non_inferior: bool | None = None
        equivalent: bool | None = None

        if args.tol is None:
            verdict = "NO_TOL_REPORTED"
        else:
            inside_tol = tost_ci[0] >= -args.tol and tost_ci[1] <= args.tol
            non_inferior = non_inferior_lower >= -args.tol
            equivalent = inside_tol
            if args.claim == "non-inferiority":
                if non_inferior:
                    verdict = "NON_INFERIOR_IN_TOL"
                elif excludes_zero:
                    verdict = "SYSTEMATIC_SHIFT"
                else:
                    verdict = "UNDERPOWERED_NEED_SEEDS"
            else:
                if inside_tol:
                    verdict = "EQUIVALENT_IN_TOL"
                elif excludes_zero:
                    verdict = "SYSTEMATIC_SHIFT"
                elif non_inferior:
                    verdict = "NON_INFERIOR_ONLY"
                else:
                    verdict = "UNDERPOWERED_NEED_SEEDS"

        entry.update({
            "mode": mode,
            "delta": delta,
            "se": se,
            "df": df,
            "tost_ci": tost_ci,
            "ci_95": ci_95,
            "min_cert_tol": min_cert_tol,
            "non_inferior_lower": non_inferior_lower,
            "non_inferior": non_inferior,
            "equivalent": equivalent,
            "shift_direction": shift_direction,
            "delta_over_seed_sigma": ratio,
            "verdict": verdict,
        })
        per_config.append(entry)
        stats_by_cfg[cfg] = entry

    interactions: list[dict[str, Any]] = []
    any_interaction_alert = False
    for cfg_a, cfg_b in itertools.combinations(shared_configs, 2):
        sa, sb = stats_by_cfg[cfg_a], stats_by_cfg[cfg_b]
        if sa["ref_mean"] == sb["ref_mean"]:
            pref_ref = "TIE"
        elif args.direction == "higher":
            pref_ref = cfg_a if sa["ref_mean"] > sb["ref_mean"] else cfg_b
        else:
            pref_ref = cfg_a if sa["ref_mean"] < sb["ref_mean"] else cfg_b

        if sa["fast_mean"] == sb["fast_mean"]:
            pref_fast = "TIE"
        elif args.direction == "higher":
            pref_fast = cfg_a if sa["fast_mean"] > sb["fast_mean"] else cfg_b
        else:
            pref_fast = cfg_a if sa["fast_mean"] < sb["fast_mean"] else cfg_b

        flipped = pref_ref != "TIE" and pref_fast != "TIE" and pref_ref != pref_fast
        inter_val = sa["delta"] - sb["delta"]
        inter_se: float | None = None
        inter_df: float | None = None
        inter_ci_95: list[float] | None = None
        sig_non_zero = False
        exceeds_tol = False

        if sa["se"] is not None and sb["se"] is not None and sa["df"] is not None and sb["df"] is not None:
            inter_se = math.sqrt(sa["se"] ** 2 + sb["se"] ** 2)
            if inter_se == 0.0:
                inter_df = min(sa["df"], sb["df"])
            else:
                num = (sa["se"] ** 2 + sb["se"] ** 2) ** 2
                den = (sa["se"] ** 4) / sa["df"] + (sb["se"] ** 4) / sb["df"]
                inter_df = num / den
            t_two = t_crit(inter_df, 0.5 * args.alpha)
            inter_ci_95 = [inter_val - t_two * inter_se, inter_val + t_two * inter_se]
            sig_non_zero = inter_ci_95[0] > 0.0 or inter_ci_95[1] < 0.0
            if args.tol is not None:
                exceeds_tol = max(abs(inter_ci_95[0]), abs(inter_ci_95[1])) > args.tol

        alert = flipped or (sig_non_zero and (args.tol is None or exceeds_tol))
        if alert:
            any_interaction_alert = True

        interactions.append({
            "config_a": cfg_a,
            "config_b": cfg_b,
            "interaction": inter_val,
            "se": inter_se,
            "df": inter_df,
            "ci_95": inter_ci_95,
            "pref_ref": pref_ref,
            "pref_fast": pref_fast,
            "flipped": flipped,
            "alert": alert,
        })

    verdicts = {c["verdict"] for c in per_config}
    if "INSUFFICIENT_REPLICATES" in verdicts:
        overall = "INSUFFICIENT_REPLICATES"
    elif any_interaction_alert:
        overall = "INTERACTION_OR_FLIP"
    elif "SYSTEMATIC_SHIFT" in verdicts:
        overall = "SYSTEMATIC_SHIFT"
    elif "UNDERPOWERED_NEED_SEEDS" in verdicts:
        overall = "UNDERPOWERED_NEED_SEEDS"
    elif "NON_INFERIOR_ONLY" in verdicts:
        overall = "NON_INFERIOR_ONLY"
    elif "NO_TOL_REPORTED" in verdicts:
        overall = "NO_TOL_REPORTED"
    elif args.claim == "non-inferiority":
        overall = "NON_INFERIOR_IN_TOL"
    else:
        overall = "EQUIVALENT_IN_TOL"

    guidance = {
        "EQUIVALENT_IN_TOL": "TOST equivalence within tol holds and no 2x2 flip/interaction exceeded tolerance; fast impl is cleared for this scope (do not mix impls inside the same comparison table).",
        "NON_INFERIOR_IN_TOL": "One-sided non-inferiority within tol holds and no 2x2 flip/interaction occurred; cleared under non-inferiority claim (equivalence is not implied unless two-sided TOST holds).",
        "NON_INFERIOR_ONLY": "One-sided non-inferiority holds (lower bound >= -tol), yet the upper CI exceeds +tol; equivalence is unproven (rerun with --claim non-inferiority if only non-inferiority is required, or add seeds).",
        "INTERACTION_OR_FLIP": "2x2 ranking flipped or differential impl bias is non-negligible; DO NOT substitute fast impl. Separate impl bug (single-step bias/mask/dtype) vs method fragility (perturbation stress test on ref).",
        "SYSTEMATIC_SHIFT": "CI excludes 0 and exceeds tol; check single-step signed mean error first, then run a perturbation stress test on ref to separate impl bug from method fragility.",
        "UNDERPOWERED_NEED_SEEDS": "95% CI spans 0 yet bound exceeds tol (p > 0.05 is NOT equivalence/non-inferiority!); add seeds before certifying.",
        "NO_TOL_REPORTED": "Pass --tol <delta> to formally certify TOST equivalence or non-inferiority; see min_cert_tol and non_inferior_lower for bounds supported by current seeds.",
        "INSUFFICIENT_REPLICATES": "Need >= 2 seeds per impl (or >= 2 paired seeds) to estimate sampling uncertainty.",
    }[overall]

    return {
        "mode": "impl",
        "claim": args.claim,
        "ref": args.ref,
        "fast": args.fast,
        "direction": args.direction,
        "alpha": args.alpha,
        "tost_ci_pct": tost_pct,
        "ci_pct": ci_pct,
        "tol": args.tol,
        "sigma_seed_ref": sigma_seed_ref,
        "per_config": per_config,
        "interactions": interactions,
        "overall_verdict": overall,
        "guidance": guidance,
        "warnings": warnings,
    }


def print_impl_report(res: dict[str, Any]) -> None:
    print(f"=== Implementation Decoupling Calibration ({res['ref']} vs {res['fast']}, claim={res['claim']}) ===")
    print(f"overall_verdict : {res['overall_verdict']}")
    print(f"sigma_seed_ref  : {fmt_num(res['sigma_seed_ref'])}")
    print(f"tol             : {fmt_num(res['tol'])}  (TOST {res['tost_ci_pct']}% CI, two-sided {res['ci_pct']}% CI)")
    print()
    print("Per-config breakdown:")
    for c in res["per_config"]:
        tost = f"[{fmt_num(c['tost_ci'][0])}, {fmt_num(c['tost_ci'][1])}]" if c["tost_ci"] else "N/A"
        ci95 = f"[{fmt_num(c['ci_95'][0])}, {fmt_num(c['ci_95'][1])}]" if c["ci_95"] else "N/A"
        print(
            f"  - {c['config']}: verdict={c['verdict']} mode={c['mode']} "
            f"n=({c['n_ref']},{c['n_fast']},paired={c['n_paired']}) "
            f"ref={fmt_num(c['ref_mean'])} fast={fmt_num(c['fast_mean'])} "
            f"delta={fmt_num(c['delta'])} se={fmt_num(c['se'])} "
            f"tost_ci={tost} ci95={ci95} min_cert_tol={fmt_num(c['min_cert_tol'])} "
            f"non_inf_lo={fmt_num(c['non_inferior_lower'])} shift={c['shift_direction']} "
            f"|delta|/sigma_seed={fmt_num(c['delta_over_seed_sigma'], 2)}"
        )
    if res["interactions"]:
        print()
        print("2x2 Interaction & Winner Consistency:")
        for inter in res["interactions"]:
            ici = f"[{fmt_num(inter['ci_95'][0])}, {fmt_num(inter['ci_95'][1])}]" if inter["ci_95"] else "N/A"
            print(
                f"  - {inter['config_a']} vs {inter['config_b']}: "
                f"I={fmt_num(inter['interaction'])} ci95={ici} "
                f"pref_ref={inter['pref_ref']} pref_fast={inter['pref_fast']} "
                f"flipped={inter['flipped']} alert={inter['alert']}"
            )
    if res["warnings"]:
        print()
        print("Warnings:")
        for w in res["warnings"]:
            print(f"  ! {w}")
    print()
    print(f"Next action: {res['guidance']}")


# ---------------------------------------------------------------------------
# Subcommand: proxy (Branch B - Evaluation Proxy Calibration)
# ---------------------------------------------------------------------------

def run_proxy(args: argparse.Namespace) -> dict[str, Any]:
    if args.top_k < 1:
        die(f"--top-k must be >= 1, got {args.top_k}")
    if args.target_delta is not None and (not math.isfinite(args.target_delta) or args.target_delta <= 0.0):
        die(f"--target-delta must be positive, got {args.target_delta}")
    if args.pool_size is not None and (not math.isfinite(args.pool_size) or args.pool_size <= 0.0):
        die(f"--pool-size must be positive, got {args.pool_size}")
    if args.k_explore <= 0.0 or args.k_prune <= 0.0:
        die("--k-explore and --k-prune must be positive")

    rows = load_rows(args.input, ("model", "gold", "proxy"))
    has_n_col = any(opt_str(r, "N") != "" for r in rows)
    has_rep_col = any(opt_str(r, "replicate") != "" for r in rows)
    has_tier_col = any(opt_str(r, "tier") != "" for r in rows)

    if args.pool_size is not None and not has_n_col:
        die("--pool-size requires an 'N' column in the input")
    if args.paired_replicates and not has_rep_col:
        die("--paired-replicates requires a 'replicate' column in the input")
    if args.tier is not None and not has_tier_col:
        die("--tier requires a 'tier' column in the input")

    grouped: dict[float | None, dict[str, list[tuple[str, float]]]] = {}
    gold_by_model: dict[str, float] = {}
    tier_by_model: dict[str, str] = {}

    for idx, row in enumerate(rows, 1):
        model = str(row["model"]).strip()
        gold_val = parse_finite_float(row["gold"], "gold", idx)
        proxy_val = parse_finite_float(row["proxy"], "proxy", idx)

        if model in gold_by_model:
            prev_g = gold_by_model[model]
            if abs(prev_g - gold_val) > 1e-12 * max(1.0, abs(prev_g), abs(gold_val)):
                die(f"row {idx}: conflicting gold value for model {model!r} ({prev_g} vs {gold_val})")
        else:
            gold_by_model[model] = gold_val

        if has_tier_col:
            tier_val = opt_str(row, "tier")
            if not tier_val:
                die(f"row {idx}: missing 'tier' value while tier column is present")
            if model in tier_by_model and tier_by_model[model] != tier_val:
                die(f"row {idx}: conflicting tier for model {model!r} ({tier_by_model[model]!r} vs {tier_val!r})")
            tier_by_model[model] = tier_val
            if args.tier is not None and tier_val != args.tier:
                continue

        n_key: float | None = None
        if has_n_col:
            n_val = parse_finite_float(row.get("N"), "N", idx)
            if n_val <= 0.0:
                die(f"row {idx}: N must be positive, got {n_val}")
            if args.pool_size is not None and n_val >= args.pool_size:
                die(f"row {idx}: N={n_val} must be strictly less than --pool-size={args.pool_size}")
            n_key = float(int(n_val)) if float(n_val).is_integer() else n_val

        rep_id = opt_str(row, "replicate")
        bucket = grouped.setdefault(n_key, {}).setdefault(model, [])
        if has_rep_col:
            if not rep_id:
                die(f"row {idx}: missing 'replicate' id while replicate column is present")
            if any(existing_rep == rep_id for existing_rep, _ in bucket):
                die(f"row {idx}: duplicate replicate {rep_id!r} for model {model!r}, N={n_key}")
        else:
            rep_id = str(len(bucket))
        bucket.append((rep_id, proxy_val))

    if not grouped:
        die(f"no rows matched --tier {args.tier!r}")
    active_models = {m for lvl_map in grouped.values() for m in lvl_map}
    if len(active_models) < 2:
        die("need at least 2 distinct anchor models")

    sorted_ns = sorted(grouped.keys(), key=lambda v: -1.0 if v is None else v)
    levels: list[dict[str, Any]] = []

    for n_key in sorted_ns:
        model_reps = grouped[n_key]
        models = sorted(model_reps)
        k_anchors = len(models)
        if k_anchors < 2:
            die(f"N={n_key}: need at least 2 models, got {k_anchors}")

        warnings: list[str] = []
        if k_anchors < 4:
            warnings.append(f"K={k_anchors} < 4 anchors; rank correlation and differential bias may be unstable")

        # Check outlier-dominated anchor set ("garbage vs converged" illusion).
        sorted_golds = sorted({gold_by_model[m] for m in models})
        total_span = sorted_golds[-1] - sorted_golds[0]
        if len(sorted_golds) >= 3 and total_span > 0.0:
            max_adj_gap = max(sorted_golds[i + 1] - sorted_golds[i] for i in range(len(sorted_golds) - 1))
            if max_adj_gap / total_span > 0.60:
                warnings.append(
                    f"outlier-dominated anchor spacing (max adjacent gold gap {max_adj_gap:.4g} "
                    f"is {100.0 * max_adj_gap / total_span:.1f}% of span {total_span:.4g}); "
                    "avoid garbage-vs-converged anchors inflating correlation"
                )

        mean_proxy = {m: statistics.mean(v for _, v in model_reps[m]) for m in models}
        bias_by_model = {m: mean_proxy[m] - gold_by_model[m] for m in models}
        mean_bias = statistics.mean(bias_by_model.values())
        diff_bias_max = max(bias_by_model.values()) - min(bias_by_model.values())

        fpc = 1.0
        if args.pool_size is not None and n_key is not None:
            fpc = 1.0 / math.sqrt(1.0 - n_key / args.pool_size)

        # Pooled within-model sampling std sigma_n.
        ss_within = 0.0
        df_within = 0
        rep_maps = {m: dict(model_reps[m]) for m in models}
        for m in models:
            vals = [v for _, v in model_reps[m]]
            if len(vals) >= 2:
                ss_within += (len(vals) - 1) * statistics.variance(vals)
                df_within += len(vals) - 1

        if df_within > 0:
            sigma_n = math.sqrt(ss_within / df_within) * fpc
        else:
            sigma_n = None
            warnings.append("single replicate (R=1); cannot separate sampling variance from differential bias")

        sigma_diff: float | None = None
        var_reduction: float | None = None
        paired_used = False
        if sigma_n is not None:
            unpaired_sigma_diff = math.sqrt(2.0) * sigma_n
            if args.paired_replicates:
                ss_pair = 0.0
                df_pair = 0
                for ma, mb in itertools.combinations(models, 2):
                    common = sorted(set(rep_maps[ma]) & set(rep_maps[mb]))
                    if len(common) >= 2:
                        p_diffs = [rep_maps[ma][r] - rep_maps[mb][r] for r in common]
                        ss_pair += (len(common) - 1) * statistics.variance(p_diffs)
                        df_pair += len(common) - 1
                if df_pair > 0:
                    paired_used = True
                    sigma_diff = math.sqrt(ss_pair / df_pair) * fpc
                    if sigma_diff > 0.0:
                        var_reduction = (unpaired_sigma_diff / sigma_diff) ** 2
                else:
                    warnings.append("--paired-replicates set, but < 2 shared replicate IDs across pairs; fell back to unpaired sqrt(2)*sigma_n")
                    sigma_diff = unpaired_sigma_diff
            else:
                sigma_diff = unpaired_sigma_diff

        g_list = [gold_by_model[m] for m in models]
        s_list = [mean_proxy[m] for m in models]
        tau_mean = kendall_tau_b(g_list, s_list)
        rho_mean = spearman_rho(g_list, s_list)

        gold_top = top_k_names({m: gold_by_model[m] for m in models}, args.top_k, args.direction)
        proxy_top = top_k_names(mean_proxy, args.top_k, args.direction)
        top_k_recall_mean = len(gold_top & proxy_top) / len(gold_top)

        # Effect-size scaling ratio (Delta_S / Delta_G) & 95% Minimum Detectable Effect
        scale_ratios: list[float] = []
        for ma, mb in itertools.combinations(models, 2):
            ga, gb = gold_by_model[ma], gold_by_model[mb]
            gap = abs(ga - gb)
            if gap == 0.0:
                continue
            if args.target_delta is not None:
                tol_d = 1e-12 * max(1.0, abs(ga), abs(gb), abs(args.target_delta))
                if gap + tol_d < args.target_delta:
                    continue
            dg = ga - gb
            ds = mean_proxy[ma] - mean_proxy[mb]
            scale_ratios.append(ds / dg)
        effect_scale_median = statistics.median(scale_ratios) if scale_ratios else None
        effect_scale_range = [min(scale_ratios), max(scale_ratios)] if scale_ratios else None
        translated_proxy_threshold = (
            args.target_delta * effect_scale_median
            if (args.target_delta is not None and effect_scale_median is not None and effect_scale_median > 0.0)
            else None
        )
        mde_95_proxy = (1.96 * sigma_diff) if sigma_diff is not None else None
        mde_95_gold = (
            mde_95_proxy / effect_scale_median
            if (mde_95_proxy is not None and effect_scale_median is not None and effect_scale_median > 0.0)
            else None
        )

        # Quality-tier stratification (FP16 vs screening tier vs poor models)
        per_tier: list[dict[str, Any]] | None = None
        if has_tier_col:
            tier_groups: dict[str, list[str]] = {}
            for m in models:
                tier_groups.setdefault(tier_by_model[m], []).append(m)
            if len(tier_groups) >= 2:
                per_tier = []
                tier_sigmas: list[tuple[str, float]] = []
                for t_name, t_models in sorted(tier_groups.items()):
                    t_biases = [bias_by_model[m] for m in t_models]
                    ss_t, df_t = 0.0, 0
                    for m in t_models:
                        vals = [v for _, v in model_reps[m]]
                        if len(vals) >= 2:
                            ss_t += (len(vals) - 1) * statistics.variance(vals)
                            df_t += len(vals) - 1
                    sig_t = (math.sqrt(ss_t / df_t) * fpc) if df_t > 0 else None
                    mde_t = (1.96 * math.sqrt(2.0) * sig_t) if sig_t is not None else None
                    if sig_t is not None and sig_t > 0.0:
                        tier_sigmas.append((t_name, sig_t))
                    per_tier.append({
                        "tier": t_name,
                        "k_models": len(t_models),
                        "mean_bias": statistics.mean(t_biases),
                        "diff_bias_max": max(t_biases) - min(t_biases),
                        "sigma_n": sig_t,
                        "mde_95_unpaired": mde_t,
                    })
                if len(tier_sigmas) >= 2:
                    min_sig = min(s for _, s in tier_sigmas)
                    max_tier, max_sig = max(tier_sigmas, key=lambda item: item[1])
                    if max_sig > 1.5 * min_sig:
                        warnings.append(
                            f"heteroscedastic quality tiers (sigma_n spans {min_sig:.4g}..{max_sig:.4g}); "
                            f"use --tier {max_tier} to avoid low-noise tiers diluting screening MDE"
                        )

        # Pairwise flip rate & 95% empirical detection rate helper
        def eval_pairs(min_gap: float | None = None, max_gap: float | None = None) -> dict[str, Any]:
            pair_list = []
            for ma, mb in itertools.combinations(models, 2):
                ga, gb = gold_by_model[ma], gold_by_model[mb]
                gap = abs(ga - gb)
                if gap == 0.0:
                    continue
                scale = max(1.0, abs(ga), abs(gb))
                if min_gap is not None and gap + 1e-12 * max(scale, abs(min_gap)) < min_gap:
                    continue
                if max_gap is not None and gap - 1e-12 * max(scale, abs(max_gap)) > max_gap:
                    continue
                pair_list.append((ma, mb))
            if not pair_list:
                return {
                    "n_pairs": 0,
                    "mean_flip_rate": None,
                    "draw_flip_rate": None,
                    "detect_rate_95_mean": None,
                    "detect_rate_95_draw": None,
                }

            mean_flips = 0
            draw_flips = 0
            draw_total = 0
            has_mde = sigma_diff is not None and sigma_diff > 0.0
            mde_cut = (1.96 * sigma_diff) if has_mde else 0.0
            mean_detects = 0
            draw_detects = 0

            for ma, mb in pair_list:
                dg = gold_by_model[ma] - gold_by_model[mb]
                ds = mean_proxy[ma] - mean_proxy[mb]
                if dg * ds < 0.0:
                    mean_flips += 1
                if has_mde and dg * ds > 0.0 and abs(ds) >= mde_cut:
                    mean_detects += 1
                if args.paired_replicates:
                    common = sorted(set(rep_maps[ma]) & set(rep_maps[mb]))
                    if common:
                        for r in common:
                            d_draw = rep_maps[ma][r] - rep_maps[mb][r]
                            if dg * d_draw < 0.0:
                                draw_flips += 1
                            if has_mde and dg * d_draw > 0.0 and abs(d_draw) >= mde_cut:
                                draw_detects += 1
                            draw_total += 1
                        continue
                for _, va in model_reps[ma]:
                    for _, vb in model_reps[mb]:
                        d_draw = va - vb
                        if dg * d_draw < 0.0:
                            draw_flips += 1
                        if has_mde and dg * d_draw > 0.0 and abs(d_draw) >= mde_cut:
                            draw_detects += 1
                        draw_total += 1
            return {
                "n_pairs": len(pair_list),
                "mean_flip_rate": mean_flips / len(pair_list),
                "draw_flip_rate": (draw_flips / draw_total) if draw_total > 0 else None,
                "detect_rate_95_mean": (mean_detects / len(pair_list)) if has_mde else None,
                "detect_rate_95_draw": (draw_detects / draw_total) if (has_mde and draw_total > 0) else None,
            }

        pairs_all = eval_pairs()
        pairs_target = eval_pairs(min_gap=args.target_delta) if args.target_delta is not None else None
        pairs_band = (
            eval_pairs(min_gap=args.target_delta, max_gap=2.0 * args.target_delta)
            if args.target_delta is not None
            else None
        )

        # Single-replicate rank correlation when explicit replicate IDs align across all models
        rep_taus: list[float] = []
        common_all_reps = sorted(set.intersection(*(set(rep_maps[m]) for m in models)))
        if has_rep_col and len(common_all_reps) >= 2:
            for r in common_all_reps:
                t = kendall_tau_b(g_list, [rep_maps[m][r] for m in models])
                if t is not None:
                    rep_taus.append(t)

        delta_explore = (args.k_explore * sigma_diff + diff_bias_max) if sigma_diff is not None else None
        delta_prune = (args.k_prune * sigma_diff + diff_bias_max) if sigma_diff is not None else None

        if args.target_delta is not None and delta_explore is not None and delta_explore > args.target_delta:
            warnings.append(
                f"resolution delta_explore={delta_explore:.4g} > target_delta={args.target_delta:.4g}; "
                "increase N or enable CRN pairing before trusting this proxy for target gap"
            )

        n_disp: int | float | None
        if n_key is None:
            n_disp = None
        elif n_key.is_integer():
            n_disp = int(n_key)
        else:
            n_disp = n_key

        levels.append({
            "N": n_disp,
            "tier_filter": args.tier,
            "k_anchors": k_anchors,
            "pool_size": args.pool_size,
            "fpc_factor": fpc,
            "mean_bias": mean_bias,
            "diff_bias_max": diff_bias_max,
            "sigma_n": sigma_n,
            "sigma_diff": sigma_diff,
            "paired_used": paired_used,
            "variance_reduction_ratio": var_reduction,
            "effect_scale_median": effect_scale_median,
            "effect_scale_range": effect_scale_range,
            "translated_proxy_threshold": translated_proxy_threshold,
            "mde_95_proxy": mde_95_proxy,
            "mde_95_gold": mde_95_gold,
            "per_tier": per_tier,
            "kendall_tau_mean": tau_mean,
            "spearman_rho_mean": rho_mean,
            "kendall_tau_per_rep_mean": statistics.mean(rep_taus) if rep_taus else None,
            "kendall_tau_per_rep_min": min(rep_taus) if rep_taus else None,
            "top_k": args.top_k,
            "top_k_recall_mean": top_k_recall_mean,
            "pairs_all": pairs_all,
            "pairs_target": pairs_target,
            "pairs_competitive_band": pairs_band,
            "delta_resolve_explore": delta_explore,
            "delta_resolve_prune": delta_prune,
            "per_model": [
                {
                    "model": m,
                    "tier": tier_by_model.get(m),
                    "gold": gold_by_model[m],
                    "proxy_mean": mean_proxy[m],
                    "bias": bias_by_model[m],
                    "replicates": len(model_reps[m]),
                }
                for m in models
            ],
            "warnings": warnings,
        })

    return {
        "mode": "proxy",
        "direction": args.direction,
        "tier_filter": args.tier,
        "target_delta": args.target_delta,
        "k_explore": args.k_explore,
        "k_prune": args.k_prune,
        "levels": levels,
    }


def print_proxy_report(res: dict[str, Any]) -> None:
    tier_note = f", tier={res['tier_filter']}" if res.get("tier_filter") else ""
    print(f"=== Evaluation Proxy Calibration (direction={res['direction']}{tier_note}) ===")
    for lvl in res["levels"]:
        n_str = str(lvl["N"]) if lvl["N"] is not None else "single"
        print(f"\n--- Level N={n_str} (anchors={lvl['k_anchors']}, fpc={lvl['fpc_factor']:.4f}, paired={lvl['paired_used']}) ---")
        print(
            f"  mean_bias={fmt_num(lvl['mean_bias'])}  diff_bias_max={fmt_num(lvl['diff_bias_max'])}  "
            f"sigma_n={fmt_num(lvl['sigma_n'])}  sigma_diff={fmt_num(lvl['sigma_diff'])}"
        )
        print(
            f"  effect_scale(dS/dG)={fmt_num(lvl['effect_scale_median'], 3)}  "
            f"translated_target={fmt_num(lvl['translated_proxy_threshold'])}  "
            f"mde95(proxy/gold)={fmt_num(lvl['mde_95_proxy'])}/{fmt_num(lvl['mde_95_gold'])}"
        )
        if lvl["variance_reduction_ratio"] is not None:
            print(f"  CRN variance reduction vs unpaired: {lvl['variance_reduction_ratio']:.2f}x")
        if lvl["per_tier"]:
            print("  Quality tiers:")
            for td in lvl["per_tier"]:
                print(
                    f"    - {td['tier']}: k={td['k_models']} mean_bias={fmt_num(td['mean_bias'])} "
                    f"diff_bias_max={fmt_num(td['diff_bias_max'])} sigma_n={fmt_num(td['sigma_n'])} "
                    f"mde95_unpaired={fmt_num(td['mde_95_unpaired'])}"
                )
        print(
            f"  tau_mean={fmt_num(lvl['kendall_tau_mean'])}  rho_mean={fmt_num(lvl['spearman_rho_mean'])}  "
            f"top_{lvl['top_k']}_recall={fmt_num(lvl['top_k_recall_mean'])}"
        )
        if lvl["kendall_tau_per_rep_mean"] is not None:
            print(
                f"  per_rep_tau: mean={fmt_num(lvl['kendall_tau_per_rep_mean'])} "
                f"min={fmt_num(lvl['kendall_tau_per_rep_min'])}"
            )
        pa = lvl["pairs_all"]
        print(
            f"  pairs(all, n={pa['n_pairs']}): "
            f"flip(mean/draw)={fmt_num(pa['mean_flip_rate'])}/{fmt_num(pa['draw_flip_rate'])}  "
            f"detect95(mean/draw)={fmt_num(pa['detect_rate_95_mean'])}/{fmt_num(pa['detect_rate_95_draw'])}"
        )
        if lvl["pairs_target"] is not None:
            pt = lvl["pairs_target"]
            print(
                f"  pairs(|dG|>={res['target_delta']}, n={pt['n_pairs']}): "
                f"flip(mean/draw)={fmt_num(pt['mean_flip_rate'])}/{fmt_num(pt['draw_flip_rate'])}  "
                f"detect95(mean/draw)={fmt_num(pt['detect_rate_95_mean'])}/{fmt_num(pt['detect_rate_95_draw'])}"
            )
        if lvl["pairs_competitive_band"] is not None and lvl["pairs_competitive_band"]["n_pairs"] > 0:
            pb = lvl["pairs_competitive_band"]
            print(
                f"  pairs(band [{res['target_delta']}, {2*res['target_delta']}], n={pb['n_pairs']}): "
                f"flip(mean/draw)={fmt_num(pb['mean_flip_rate'])}/{fmt_num(pb['draw_flip_rate'])}  "
                f"detect95(mean/draw)={fmt_num(pb['detect_rate_95_mean'])}/{fmt_num(pb['detect_rate_95_draw'])}"
            )
        print(
            f"  Trust Envelope: delta_resolve_explore={fmt_num(lvl['delta_resolve_explore'])} "
            f"(k={res['k_explore']}) | delta_resolve_prune={fmt_num(lvl['delta_resolve_prune'])} "
            f"(k={res['k_prune']})"
        )
        if lvl["warnings"]:
            print("  Warnings:")
            for w in lvl["warnings"]:
                print(f"    ! {w}")


# ---------------------------------------------------------------------------
# Subcommand: horizon (Branch C - Training Horizon / Model Scale Proxy)
# ---------------------------------------------------------------------------

def run_horizon(args: argparse.Namespace) -> dict[str, Any]:
    if args.top_k < 1:
        die(f"--top-k must be >= 1, got {args.top_k}")
    if not math.isfinite(args.target_delta) or args.target_delta < 0.0:
        die(f"--target-delta must be >= 0, got {args.target_delta}")

    rows = load_rows(args.input, ("config", "stage", "value"))
    by_stage: dict[float, dict[str, float]] = {}
    families: dict[str, str] = {}

    for idx, row in enumerate(rows, 1):
        cfg = str(row["config"]).strip()
        stage = parse_finite_float(row["stage"], "stage", idx)
        val = parse_finite_float(row["value"], "value", idx)
        fam = opt_str(row, "family")
        if fam:
            if cfg in families and families[cfg] != fam:
                die(f"row {idx}: conflicting family for config {cfg!r}")
            families[cfg] = fam
        cfg_map = by_stage.setdefault(stage, {})
        if cfg in cfg_map:
            die(f"row {idx}: duplicate (config={cfg!r}, stage={stage})")
        cfg_map[cfg] = val

    all_stages = sorted(by_stage)
    if len(all_stages) < 2:
        die("horizon calibration requires at least 2 distinct stages")

    if args.gold_stage is not None:
        gold_stage = float(args.gold_stage)
        if gold_stage not in by_stage:
            die(f"--gold-stage {args.gold_stage} not found in stages {all_stages}")
    else:
        gold_stage = all_stages[-1]

    gold_map = by_stage[gold_stage]
    if len(gold_map) < 2:
        die(f"gold stage {gold_stage} must have at least 2 configs")

    all_configs = sorted({cfg for m in by_stage.values() for cfg in m})
    warnings: list[str] = []
    missing_gold = [cfg for cfg in all_configs if cfg not in gold_map]
    if missing_gold:
        warnings.append(f"configs missing at gold_stage={gold_stage:g} (excluded from gold comparison): {missing_gold}")

    earlier_stages = [s for s in all_stages if s < gold_stage]
    if not earlier_stages:
        die(f"no stages strictly earlier than gold_stage={gold_stage:g}")

    stage_reports: list[dict[str, Any]] = []
    for s in earlier_stages:
        s_map = by_stage[s]
        shared = sorted(set(s_map) & set(gold_map))
        if len(shared) < 2:
            warnings.append(f"stage {s:g}: < 2 configs overlap with gold stage; skipped")
            continue

        g_vals = [gold_map[c] for c in shared]
        s_vals = [s_map[c] for c in shared]
        tau = kendall_tau_b(g_vals, s_vals)
        rho = spearman_rho(g_vals, s_vals)
        g_top = top_k_names({c: gold_map[c] for c in shared}, args.top_k, args.direction)
        s_top = top_k_names({c: s_map[c] for c in shared}, args.top_k, args.direction)
        top_recall = len(g_top & s_top) / len(g_top)

        crossings: list[dict[str, Any]] = []
        target_crossings = 0
        for ca, cb in itertools.combinations(shared, 2):
            ga, gb = gold_map[ca], gold_map[cb]
            dg = ga - gb
            ds = s_map[ca] - s_map[cb]
            if dg * ds < 0.0:
                gap = abs(dg)
                gap_tol = 1e-12 * max(1.0, abs(ga), abs(gb), abs(args.target_delta))
                if gap + gap_tol >= args.target_delta:
                    target_crossings += 1
                g_win = ca if ((dg > 0) == (args.direction == "higher")) else cb
                s_win = ca if ((ds > 0) == (args.direction == "higher")) else cb
                cross_fam = (ca in families and cb in families and families[ca] != families[cb])
                crossings.append({
                    "pair": [ca, cb],
                    "gold_gap": gap,
                    "gold_winner": g_win,
                    "stage_winner": s_win,
                    "cross_family": cross_fam,
                })

        full_overlap = len(shared) == len(gold_map)
        stable = full_overlap and top_recall == 1.0 and target_crossings == 0
        s_disp = int(s) if float(s).is_integer() else s
        stage_reports.append({
            "stage": s_disp,
            "n_shared": len(shared),
            "kendall_tau": tau,
            "spearman_rho": rho,
            "top_k_recall": top_recall,
            "n_crossings": len(crossings),
            "n_target_crossings": target_crossings,
            "crossings": crossings,
            "stable_for_target": stable,
        })

    earliest_stable: int | float | None = None
    for idx in range(len(stage_reports)):
        if all(sr["stable_for_target"] for sr in stage_reports[idx:]):
            earliest_stable = stage_reports[idx]["stage"]
            break

    g_disp = int(gold_stage) if float(gold_stage).is_integer() else gold_stage
    caveat = (
        "Horizon/scale stability calibrated within tested families only; "
        "introducing a new optimizer, LR schedule, regularization, or architecture family invalidates earliest_stable_stage and requires Gold re-anchoring."
    )

    return {
        "mode": "horizon",
        "direction": args.direction,
        "gold_stage": g_disp,
        "target_delta": args.target_delta,
        "top_k": args.top_k,
        "earliest_stable_stage": earliest_stable,
        "stages": stage_reports,
        "caveat": caveat,
        "warnings": warnings,
    }


def print_horizon_report(res: dict[str, Any]) -> None:
    print(f"=== Training Horizon / Scale Proxy Calibration (gold_stage={res['gold_stage']}, direction={res['direction']}) ===")
    print(f"earliest_stable_stage (target_delta>={res['target_delta']}, top_{res['top_k']}): {res['earliest_stable_stage']}")
    print()
    for sr in res["stages"]:
        print(
            f"  stage={sr['stage']}: n={sr['n_shared']} tau={fmt_num(sr['kendall_tau'])} "
            f"rho={fmt_num(sr['spearman_rho'])} top_{res['top_k']}_recall={fmt_num(sr['top_k_recall'])} "
            f"crossings={sr['n_crossings']} (target_crossings={sr['n_target_crossings']}) "
            f"stable={sr['stable_for_target']}"
        )
        for cr in sr["crossings"]:
            fam_tag = " [CROSS-FAMILY]" if cr["cross_family"] else ""
            print(
                f"    crossing: {cr['pair'][0]} vs {cr['pair'][1]} "
                f"(gold_winner={cr['gold_winner']}, stage_winner={cr['stage_winner']}, "
                f"gold_gap={fmt_num(cr['gold_gap'])}){fam_tag}"
            )
    if res["warnings"]:
        print()
        print("Warnings:")
        for w in res["warnings"]:
            print(f"  ! {w}")
    print()
    print(f"Caveat: {res['caveat']}")


# ---------------------------------------------------------------------------
# CLI entrypoint
# ---------------------------------------------------------------------------

def build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(description="Calibrate experimental surrogates and implementation decoupling.")
    sub = parser.add_subparsers(dest="cmd", required=True)

    p_impl = sub.add_parser("impl", help="Calibrate reference vs fast implementation equivalence & 2x2 interaction")
    p_impl.add_argument("input", help="CSV or JSON file with columns: config,impl,seed,value")
    p_impl.add_argument("--ref", default="ref", help="Reference impl name (default: ref)")
    p_impl.add_argument("--fast", default="fast", help="Fast impl name (default: fast)")
    p_impl.add_argument("--tol", type=float, default=None, help="TOST equivalence / non-inferiority tolerance margin")
    p_impl.add_argument("--claim", choices=("equivalence", "non-inferiority"), default="equivalence", help="Target statistical claim (default: equivalence)")
    p_impl.add_argument("--alpha", type=float, default=0.05, help="One-sided TOST error rate (default: 0.05 => 90%% TOST CI)")
    p_impl.add_argument("--direction", choices=("higher", "lower"), default="higher", help="Metric improvement direction")
    p_impl.add_argument("--json", action="store_true", help="Emit JSON output")

    p_proxy = sub.add_parser("proxy", help="Calibrate evaluation proxy fidelity, bias/variance & resolution")
    p_proxy.add_argument("input", help="CSV or JSON file with columns: model,gold,proxy[,replicate,N,tier]")
    p_proxy.add_argument("--direction", choices=("higher", "lower"), default="lower", help="Metric improvement direction")
    p_proxy.add_argument("--tier", default=None, help="Filter to one quality tier when 'tier' column is present")
    p_proxy.add_argument("--pool-size", type=float, default=None, help="Finite pool size M for overlapping SRSWOR FPC 1/sqrt(1-N/M)")
    p_proxy.add_argument("--target-delta", type=float, default=None, help="Competitive gap target delta_target")
    p_proxy.add_argument("--top-k", type=int, default=1, help="Top-k recall target (default: 1)")
    p_proxy.add_argument("--paired-replicates", action="store_true", help="Pair replicates sharing identical replicate IDs (CRN)")
    p_proxy.add_argument("--k-explore", type=float, default=2.0, help="SE multiplier for exploration threshold (default: 2.0)")
    p_proxy.add_argument("--k-prune", type=float, default=2.5, help="SE multiplier for pruning threshold (default: 2.5)")
    p_proxy.add_argument("--json", action="store_true", help="Emit JSON output")

    p_hor = sub.add_parser("horizon", help="Audit training horizon / scale proxy for curve crossings")
    p_hor.add_argument("input", help="CSV or JSON file with columns: config,stage,value[,family]")
    p_hor.add_argument("--direction", choices=("higher", "lower"), default="lower", help="Metric improvement direction")
    p_hor.add_argument("--gold-stage", type=float, default=None, help="Gold stage (default: max stage in file)")
    p_hor.add_argument("--target-delta", type=float, default=0.0, help="Ignore flips with final gold gap below this threshold")
    p_hor.add_argument("--top-k", type=int, default=1, help="Top-k recall target (default: 1)")
    p_hor.add_argument("--json", action="store_true", help="Emit JSON output")

    return parser


def main(argv: list[str] | None = None) -> int:
    parser = build_parser()
    args = parser.parse_args(argv)
    if args.cmd == "impl":
        res = run_impl(args)
        if args.json:
            print(json.dumps(res, indent=2, ensure_ascii=False))
        else:
            print_impl_report(res)
    elif args.cmd == "proxy":
        res = run_proxy(args)
        if args.json:
            print(json.dumps(res, indent=2, ensure_ascii=False))
        else:
            print_proxy_report(res)
    elif args.cmd == "horizon":
        res = run_horizon(args)
        if args.json:
            print(json.dumps(res, indent=2, ensure_ascii=False))
        else:
            print_horizon_report(res)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
