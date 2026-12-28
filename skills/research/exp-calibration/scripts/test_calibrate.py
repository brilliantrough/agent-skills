#!/usr/bin/env python3
"""Offline regression checks for exp-calibration/scripts/calibrate.py."""
from __future__ import annotations

import json
import math
import pathlib
import subprocess
import sys
import tempfile

SCRIPT_DIR = pathlib.Path(__file__).resolve().parent
CALIBRATE = SCRIPT_DIR / "calibrate.py"
sys.path.insert(0, str(SCRIPT_DIR))

import calibrate  # noqa: E402


def run_cli(*args: str, expect_ok: bool = True) -> subprocess.CompletedProcess[str]:
    proc = subprocess.run(
        [sys.executable, str(CALIBRATE), *args],
        capture_output=True,
        text=True,
        stdin=subprocess.DEVNULL,
        timeout=30,
        check=False,
    )
    if expect_ok and proc.returncode != 0:
        raise AssertionError(f"CLI failed ({args}): rc={proc.returncode}\nstdout={proc.stdout}\nstderr={proc.stderr}")
    if not expect_ok and proc.returncode == 0:
        raise AssertionError(f"CLI unexpectedly succeeded ({args}):\nstdout={proc.stdout}")
    return proc


def check_student_t_quantiles() -> None:
    expected = [
        (1.0, 0.05, 6.3137515),
        (1.0, 0.025, 12.7062047),
        (2.0, 0.025, 4.3026527),
        (10.0, 0.025, 2.2281389),
        (1000.0, 0.025, 1.9623391),
        (1e8, 0.025, 1.9599640),
    ]
    for df, p, target in expected:
        got = calibrate.t_crit(df, p)
        assert abs(got - target) < 1e-5, (df, p, got, target)
        tail = float(calibrate.scipy_stats.t.sf(got, df))
        assert abs(tail - p) < 1e-6, (df, p, tail)
    assert calibrate.kendall_tau_b([1.0, 1.0, 1.0], [1.0, 2.0, 3.0]) is None
    assert calibrate.spearman_rho([1.0, 1.0, 1.0], [1.0, 2.0, 3.0]) is None
    tau = calibrate.kendall_tau_b([1.0, 2.0, 2.0, 4.0], [10.0, 20.0, 25.0, 40.0])
    rho = calibrate.spearman_rho([1.0, 2.0, 2.0, 4.0], [10.0, 20.0, 25.0, 40.0])
    assert tau is not None and abs(tau - 0.9128709) < 1e-5, tau
    assert rho is not None and abs(rho - 0.9486833) < 1e-5, rho


def check_impl_cases(tmp: pathlib.Path) -> None:
    # 1) Benign seed noise inside tol -> EQUIVALENT_IN_TOL (also test JSON input)
    eq_json = tmp / "impl_eq.json"
    eq_rows = [
        {"config": "baseline", "impl": "eager", "seed": 1, "value": 72.10},
        {"config": "baseline", "impl": "eager", "seed": 2, "value": 72.40},
        {"config": "baseline", "impl": "eager", "seed": 3, "value": 72.25},
        {"config": "baseline", "impl": "triton", "seed": 1, "value": 72.12},
        {"config": "baseline", "impl": "triton", "seed": 2, "value": 72.38},
        {"config": "baseline", "impl": "triton", "seed": 3, "value": 72.26},
        {"config": "method", "impl": "eager", "seed": 1, "value": 75.50},
        {"config": "method", "impl": "eager", "seed": 2, "value": 75.80},
        {"config": "method", "impl": "eager", "seed": 3, "value": 75.65},
        {"config": "method", "impl": "triton", "seed": 1, "value": 75.51},
        {"config": "method", "impl": "triton", "seed": 2, "value": 75.79},
        {"config": "method", "impl": "triton", "seed": 3, "value": 75.66},
    ]
    eq_json.write_text(json.dumps(eq_rows), encoding="utf-8")
    res = json.loads(run_cli("impl", str(eq_json), "--ref", "eager", "--fast", "triton", "--tol", "0.25", "--json").stdout)
    assert res["overall_verdict"] == "EQUIVALENT_IN_TOL", res

    # 2) Systematic shift outside tol -> SYSTEMATIC_SHIFT
    shift_csv = tmp / "impl_shift.csv"
    shift_csv.write_text(
        "config,impl,seed,value\n"
        "method,ref,1,75.00\nmethod,ref,2,75.10\nmethod,ref,3,75.20\n"
        "method,fast,1,74.10\nmethod,fast,2,74.18\nmethod,fast,3,74.29\n",
        encoding="utf-8",
    )
    res = json.loads(run_cli("impl", str(shift_csv), "--tol", "0.3", "--json").stdout)
    assert res["overall_verdict"] == "SYSTEMATIC_SHIFT", res

    # 3) Underpowered high-noise case (p > 0.05, 95% CI includes 0, yet 90% TOST CI exceeds tol) -> UNDERPOWERED_NEED_SEEDS
    under_csv = tmp / "impl_underpowered.csv"
    under_csv.write_text(
        "config,impl,seed,value\n"
        "method,ref,1,75.0\nmethod,ref,2,76.0\nmethod,ref,3,74.0\n"
        "method,fast,1,76.2\nmethod,fast,2,75.0\nmethod,fast,3,74.1\n",
        encoding="utf-8",
    )
    res = json.loads(run_cli("impl", str(under_csv), "--tol", "0.5", "--json").stdout)
    assert res["overall_verdict"] == "UNDERPOWERED_NEED_SEEDS", res
    ci95 = res["per_config"][0]["ci_95"]
    assert ci95[0] < 0.0 < ci95[1], ci95

    # 4) 2x2 interaction / winner flip -> INTERACTION_OR_FLIP
    flip_csv = tmp / "impl_flip.csv"
    flip_csv.write_text(
        "config,impl,seed,value\n"
        "baseline,ref,1,74.00\nbaseline,ref,2,74.05\nbaseline,ref,3,73.95\n"
        "method,ref,1,75.00\nmethod,ref,2,75.05\nmethod,ref,3,74.95\n"
        "baseline,fast,1,74.10\nbaseline,fast,2,74.15\nbaseline,fast,3,74.05\n"
        "method,fast,1,73.50\nmethod,fast,2,73.55\nmethod,fast,3,73.45\n",
        encoding="utf-8",
    )
    res = json.loads(run_cli("impl", str(flip_csv), "--tol", "0.2", "--direction", "higher", "--json").stdout)
    assert res["overall_verdict"] == "INTERACTION_OR_FLIP", res
    assert res["interactions"][0]["flipped"] is True, res["interactions"]

    # 5) Partial seed overlap aligns ref_mean/pref_ref with paired common_seeds (no phantom flip)
    partial_csv = tmp / "impl_partial.csv"
    partial_csv.write_text(
        "config,impl,seed,value\n"
        "base,ref,1,10.0\nbase,ref,2,10.1\nbase,ref,3,9.9\nbase,ref,4,100.0\n"
        "base,fast,1,10.0\nbase,fast,2,10.1\nbase,fast,3,9.9\n"
        "meth,ref,1,12.0\nmeth,ref,2,12.1\nmeth,ref,3,11.9\n"
        "meth,fast,1,12.0\nmeth,fast,2,12.1\nmeth,fast,3,11.9\n",
        encoding="utf-8",
    )
    res = json.loads(run_cli("impl", str(partial_csv), "--tol", "0.2", "--direction", "higher", "--json").stdout)
    assert res["overall_verdict"] == "EQUIVALENT_IN_TOL", res
    assert res["interactions"][0]["flipped"] is False, res["interactions"]

    # 6) Non-inferiority vs Equivalence: [-0.4*tol, +1.4*tol] CI -> NON_INFERIOR_ONLY vs NON_INFERIOR_IN_TOL
    ni_csv = tmp / "impl_non_inf.csv"
    ni_csv.write_text(
        "config,impl,seed,value\n"
        "task,ref,1,75.00\ntask,ref,2,75.00\ntask,ref,3,75.00\n"
        "task,fast,1,75.02\ntask,fast,2,75.25\ntask,fast,3,75.48\n",
        encoding="utf-8",
    )
    eq_res = json.loads(run_cli("impl", str(ni_csv), "--tol", "0.5", "--direction", "higher", "--json").stdout)
    assert eq_res["overall_verdict"] == "NON_INFERIOR_ONLY", eq_res
    c0 = eq_res["per_config"][0]
    assert c0["non_inferior"] is True and c0["equivalent"] is False and c0["shift_direction"] == "none", c0

    ni_res = json.loads(
        run_cli("impl", str(ni_csv), "--tol", "0.5", "--claim", "non-inferiority", "--direction", "higher", "--json").stdout
    )
    assert ni_res["overall_verdict"] == "NON_INFERIOR_IN_TOL", ni_res

    # 7) Degrading vs improving shift_direction under direction=lower
    deg_csv = tmp / "impl_shift_dir.csv"
    deg_csv.write_text(
        "config,impl,seed,value\n"
        "loss_cfg,ref,1,1.50\nloss_cfg,ref,2,1.52\nloss_cfg,ref,3,1.51\n"
        "loss_cfg,fast,1,1.90\nloss_cfg,fast,2,1.93\nloss_cfg,fast,3,1.91\n",
        encoding="utf-8",
    )
    deg_res = json.loads(run_cli("impl", str(deg_csv), "--tol", "0.2", "--direction", "lower", "--json").stdout)
    assert deg_res["overall_verdict"] == "SYSTEMATIC_SHIFT", deg_res
    assert deg_res["per_config"][0]["shift_direction"] == "degrading", deg_res
    assert deg_res["per_config"][0]["non_inferior"] is False, deg_res

    # Non-inferiority under direction=lower (lower loss is better: fast slightly lower/within tol)
    ni_low_csv = tmp / "impl_non_inf_lower.csv"
    ni_low_csv.write_text(
        "config,impl,seed,value\n"
        "loss_cfg,ref,1,1.50\nloss_cfg,ref,2,1.50\nloss_cfg,ref,3,1.50\n"
        "loss_cfg,fast,1,1.48\nloss_cfg,fast,2,1.25\nloss_cfg,fast,3,1.02\n",
        encoding="utf-8",
    )
    ni_low_res = json.loads(
        run_cli("impl", str(ni_low_csv), "--tol", "0.5", "--claim", "non-inferiority", "--direction", "lower", "--json").stdout
    )
    assert ni_low_res["overall_verdict"] == "NON_INFERIOR_IN_TOL", ni_low_res
    assert ni_low_res["per_config"][0]["non_inferior"] is True, ni_low_res


def check_proxy_cases(tmp: pathlib.Path) -> None:
    # 1) Multi-N FID-like fixture with O(1/N) bias, competitive spacing, and CRN covariance
    fid_csv = tmp / "fid_proxy.csv"
    lines = ["model,N,replicate,gold,proxy"]
    # 5 competitive anchors (Gold FIDs from 4.0 to 5.6); model C has higher finite-sample slope c_m (mode collapse)
    anchors = [
        ("m_best", 4.0, 4000.0, [0.00, 0.25, -0.25, 0.15, -0.15]),
        ("m_mid1", 4.4, 4200.0, [0.02, 0.27, -0.23, 0.17, -0.13]),
        ("m_c", 4.8, 1200.0, [0.01, 0.24, -0.26, 0.14, -0.16]),
        ("m_mid2", 5.2, 4100.0, [-0.01, 0.26, -0.24, 0.16, -0.14]),
        ("m_base", 5.6, 4300.0, [0.00, 0.25, -0.25, 0.15, -0.15]),
    ]
    for n_val, noise_scale in ((5000, 1.4), (10000, 1.0)):
        for model, gold, c_slope, rep_offsets in anchors:
            for r_idx, off in enumerate(rep_offsets, 1):
                # Replicate offset is shared across models -> positive CRN covariance
                proxy = gold + c_slope / n_val + off * noise_scale
                lines.append(f"{model},{n_val},r{r_idx},{gold},{proxy:.6f}")
    fid_csv.write_text("\n".join(lines) + "\n", encoding="utf-8")

    unpaired = json.loads(run_cli("proxy", str(fid_csv), "--direction", "lower", "--target-delta", "0.4", "--json").stdout)
    paired = json.loads(
        run_cli("proxy", str(fid_csv), "--direction", "lower", "--target-delta", "0.4", "--paired-replicates", "--json").stdout
    )
    fpc = json.loads(
        run_cli("proxy", str(fid_csv), "--direction", "lower", "--target-delta", "0.4", "--pool-size", "50000", "--json").stdout
    )

    l5, l10 = unpaired["levels"]
    assert l5["N"] == 5000 and l10["N"] == 10000
    assert l10["sigma_n"] < l5["sigma_n"], (l10["sigma_n"], l5["sigma_n"])
    assert l10["delta_resolve_explore"] < l5["delta_resolve_explore"]
    # Differential bias at 5000: (4300 - 1200)/5000 = 0.62 minus small model-specific offset diff
    assert abs(l5["diff_bias_max"] - 0.62) < 0.05, l5["diff_bias_max"]
    # Decimal boundary accuracy: 4.8 - 4.4 == 0.4 must NOT be dropped from pairs_target / competitive band
    assert l5["pairs_target"]["n_pairs"] == 10, l5["pairs_target"]
    assert l5["pairs_competitive_band"]["n_pairs"] == 7, l5["pairs_competitive_band"]
    assert l5["pairs_competitive_band"]["mean_flip_rate"] > 0.0, l5["pairs_competitive_band"]
    # Effect scaling & MDE detection progression from N=5000 to N=10000
    assert l5["effect_scale_median"] is not None and 0.6 <= l5["effect_scale_median"] <= 1.2, l5
    assert l5["mde_95_proxy"] is not None and l10["mde_95_proxy"] < l5["mde_95_proxy"]
    assert l10["pairs_target"]["detect_rate_95_draw"] > l5["pairs_target"]["detect_rate_95_draw"], (l5, l10)

    p5 = paired["levels"][0]
    assert p5["paired_used"] is True
    assert p5["sigma_diff"] < l5["sigma_diff"]
    assert p5["variance_reduction_ratio"] > 5.0, p5["variance_reduction_ratio"]

    f5 = fpc["levels"][0]
    expected_fpc = 1.0 / math.sqrt(1.0 - 5000.0 / 50000.0)
    assert abs(f5["fpc_factor"] - expected_fpc) < 1e-6
    assert abs(f5["sigma_n"] - l5["sigma_n"] * expected_fpc) < 1e-6

    # 2) Outlier-dominated anchor fixture ("garbage vs converged") triggers warning
    out_csv = tmp / "fid_outlier.csv"
    out_csv.write_text(
        "model,replicate,gold,proxy\n"
        "garbage,r1,80.0,82.0\ngarbage,r2,80.0,81.5\n"
        "m1,r1,4.0,4.5\nm1,r2,4.0,4.7\n"
        "m2,r1,4.3,4.8\nm2,r2,4.3,4.6\n"
        "m3,r1,4.6,5.0\nm3,r2,4.6,5.1\n",
        encoding="utf-8",
    )
    out_res = json.loads(run_cli("proxy", str(out_csv), "--direction", "lower", "--json").stdout)
    assert any("garbage-vs-converged" in w for w in out_res["levels"][0]["warnings"]), out_res["levels"][0]["warnings"]

    # 3) Single-replicate (R=1) fixture keeps sigma_n as None and warns honestly
    r1_csv = tmp / "proxy_r1.csv"
    r1_csv.write_text(
        "model,gold,proxy\n"
        "m1,4.0,4.4\nm2,4.5,4.8\nm3,5.0,5.3\nm4,5.5,5.9\n",
        encoding="utf-8",
    )
    r1_res = json.loads(run_cli("proxy", str(r1_csv), "--direction", "lower", "--json").stdout)
    lvl = r1_res["levels"][0]
    assert lvl["sigma_n"] is None and lvl["delta_resolve_explore"] is None, lvl
    assert any("R=1" in w for w in lvl["warnings"]), lvl["warnings"]

    # 4) Multiple rows without explicit 'replicate' column must NOT synthesize aligned per_rep_tau
    no_rep_csv = tmp / "proxy_no_rep.csv"
    no_rep_csv.write_text(
        "model,gold,proxy\n"
        "m1,4.0,4.3\nm1,4.0,4.5\n"
        "m2,4.6,4.9\nm2,4.6,5.1\n",
        encoding="utf-8",
    )
    no_rep_res = json.loads(run_cli("proxy", str(no_rep_csv), "--direction", "lower", "--json").stdout)
    assert no_rep_res["levels"][0]["kendall_tau_per_rep_mean"] is None, no_rep_res["levels"][0]

    # 5) Large-magnitude decimal boundary (min_gap=0.4 and max_gap=0.8, excluding 0.39) + scaled gold tolerance
    big_csv = tmp / "proxy_big_mag.csv"
    big_csv.write_text(
        "model,gold,proxy\n"
        "m1,100000.0,100000.5\n"
        "m1,100000.0,100000.5\n"
        "m2,100000.4,100000.1\n"
        "m3,100000.8,100001.0\n"
        "m4,100000.39,100000.45\n",
        encoding="utf-8",
    )
    big_res = json.loads(run_cli("proxy", str(big_csv), "--direction", "lower", "--target-delta", "0.4", "--json").stdout)
    # 5 qualifying pairs >= 0.4: (m1,m2=0.4), (m1,m3=0.8), (m2,m3=0.4), (m3,m4=0.41); excluded: (m1,m4=0.39), (m2,m4=0.01)
    assert big_res["levels"][0]["pairs_target"]["n_pairs"] == 4, big_res["levels"][0]["pairs_target"]
    assert big_res["levels"][0]["pairs_competitive_band"]["n_pairs"] == 4, big_res["levels"][0]["pairs_competitive_band"]

    # Scaled gold consistency: 100000.1 + 0.3 vs 100000.4 allowed; genuine mismatch rejected
    gold_ok = tmp / "gold_scaled_ok.csv"
    gold_ok.write_text(
        f"model,gold,proxy\nm1,{100000.1 + 0.3!r},100000.5\nm1,100000.4,100000.6\nm2,100001.0,100001.2\n",
        encoding="utf-8",
    )
    run_cli("proxy", str(gold_ok), "--direction", "lower")
    gold_bad = tmp / "gold_scaled_bad.csv"
    gold_bad.write_text(
        "model,gold,proxy\nm1,100000.4,100000.5\nm1,100000.5,100000.6\nm2,100001.0,100001.2\n",
        encoding="utf-8",
    )
    run_cli("proxy", str(gold_bad), "--direction", "lower", expect_ok=False)

    # 6) Quality-tier stratification (FP16 low-noise vs W4A4 screening tier) + --tier isolation
    tier_csv = tmp / "proxy_tiers.csv"
    tier_csv.write_text(
        "model,tier,N,replicate,gold,proxy\n"
        "fp16_a,fp16,5000,r1,1.95,2.78\nfp16_a,fp16,5000,r2,1.95,2.82\nfp16_a,fp16,5000,r3,1.95,2.80\n"
        "fp16_b,fp16,5000,r1,2.45,3.30\nfp16_b,fp16,5000,r2,2.45,3.26\nfp16_b,fp16,5000,r3,2.45,3.28\n"
        "w4_a,w4a4,5000,r1,4.00,4.70\nw4_a,w4a4,5000,r2,4.00,5.00\nw4_a,w4a4,5000,r3,4.00,4.85\n"
        "w4_b,w4a4,5000,r1,4.60,5.48\nw4_b,w4a4,5000,r2,4.60,5.20\nw4_b,w4a4,5000,r3,4.60,5.60\n",
        encoding="utf-8",
    )
    pooled_t = json.loads(run_cli("proxy", str(tier_csv), "--direction", "lower", "--target-delta", "0.5", "--json").stdout)
    lvl_p = pooled_t["levels"][0]
    assert lvl_p["per_tier"] and len(lvl_p["per_tier"]) == 2, lvl_p
    assert any("heteroscedastic" in w and "--tier w4a4" in w for w in lvl_p["warnings"]), lvl_p["warnings"]

    w4_only = json.loads(
        run_cli("proxy", str(tier_csv), "--direction", "lower", "--target-delta", "0.5", "--tier", "w4a4", "--json").stdout
    )
    lvl_w4 = w4_only["levels"][0]
    assert lvl_w4["tier_filter"] == "w4a4" and lvl_w4["sigma_n"] > lvl_p["sigma_n"], (lvl_w4, lvl_p)
    assert lvl_w4["translated_proxy_threshold"] is not None and lvl_w4["mde_95_proxy"] is not None
    # Small-sample Student-t check: 2 models x 3 replicates -> df_within = 2*(3-1) = 4, t_0.975,4 = 2.776445 (> 1.96)
    assert abs(lvl_w4["mde_95_proxy"] / lvl_w4["sigma_diff"] - calibrate.t_crit(4.0, 0.025)) < 1e-6, lvl_w4

    # 7) Negative slope & zero sigma_diff must safely emit None instead of dividing by zero
    neg_zero_csv = tmp / "proxy_neg_zero.csv"
    neg_zero_csv.write_text(
        "model,replicate,gold,proxy\n"
        "m1,r1,4.0,5.5\nm1,r2,4.0,5.5\n"
        "m2,r1,5.0,4.5\nm2,r2,5.0,4.5\n",
        encoding="utf-8",
    )
    nz_res = json.loads(
        run_cli("proxy", str(neg_zero_csv), "--direction", "lower", "--target-delta", "0.5", "--json").stdout
    )["levels"][0]
    assert nz_res["effect_scale_median"] == -1.0 and nz_res["translated_proxy_threshold"] is None, nz_res
    assert nz_res["mde_95_proxy"] == 0.0 and nz_res["mde_95_gold"] is None, nz_res
    assert nz_res["pairs_target"]["detect_rate_95_mean"] is None, nz_res

    # 8) JSON null optional 'tier' and conflicting 'tier' must fail cleanly
    null_tier_json = tmp / "null_tier.json"
    null_tier_json.write_text(
        json.dumps([
            {"model": "m1", "tier": "fp16", "gold": 1.0, "proxy": 1.2},
            {"model": "m2", "tier": None, "gold": 2.0, "proxy": 2.2},
        ]),
        encoding="utf-8",
    )
    run_cli("proxy", str(null_tier_json), "--direction", "lower", expect_ok=False)

    conflict_tier_csv = tmp / "conflict_tier.csv"
    conflict_tier_csv.write_text("model,tier,gold,proxy\nm1,fp16,1.0,1.2\nm1,w4a4,1.0,1.3\nm2,w4a4,2.0,2.2\n", encoding="utf-8")
    run_cli("proxy", str(conflict_tier_csv), "--direction", "lower", expect_ok=False)


def check_horizon_case(tmp: pathlib.Path) -> None:
    hor_csv = tmp / "horizon.csv"
    hor_csv.write_text(
        "config,family,stage,value\n"
        "high_lr,sgd,1000,1.2\nhigh_lr,sgd,10000,1.8\nhigh_lr,sgd,50000,1.9\n"
        "cosine,adamw,1000,1.8\ncosine,adamw,10000,1.1\ncosine,adamw,50000,0.9\n"
        "base,adamw,1000,1.9\nbase,adamw,10000,1.4\nbase,adamw,50000,1.3\n",
        encoding="utf-8",
    )
    res = json.loads(run_cli("horizon", str(hor_csv), "--direction", "lower", "--target-delta", "0.2", "--json").stdout)
    assert res["gold_stage"] == 50000
    assert res["earliest_stable_stage"] == 10000, res
    s1000 = res["stages"][0]
    assert s1000["stage"] == 1000 and s1000["n_crossings"] >= 1
    assert any(cr["cross_family"] is True for cr in s1000["crossings"]), s1000

    # Decimal boundary crossing (including large magnitude 100000.0 vs 100000.4)
    dec_csv = tmp / "horizon_dec.csv"
    dec_csv.write_text(
        "config,stage,value\n"
        "a,1000,100000.5\na,5000,100000.0\n"
        "b,1000,100000.1\nb,5000,100000.4\n",
        encoding="utf-8",
    )
    dec_res = json.loads(run_cli("horizon", str(dec_csv), "--direction", "lower", "--target-delta", "0.4", "--json").stdout)
    assert dec_res["stages"][0]["n_target_crossings"] == 1, dec_res
    assert dec_res["earliest_stable_stage"] is None, dec_res


def check_invalid_inputs(tmp: pathlib.Path) -> None:
    nan_csv = tmp / "nan.csv"
    nan_csv.write_text("config,impl,seed,value\nm1,ref,1,nan\nm1,fast,1,1.0\n", encoding="utf-8")
    run_cli("impl", str(nan_csv), expect_ok=False)

    missing_csv = tmp / "missing.csv"
    missing_csv.write_text("config,impl,value\nm1,ref,1.0\n", encoding="utf-8")
    run_cli("impl", str(missing_csv), expect_ok=False)

    bad_pool_csv = tmp / "bad_pool.csv"
    bad_pool_csv.write_text("model,N,gold,proxy\nm1,50000,4.0,4.0\nm2,50000,5.0,5.0\n", encoding="utf-8")
    run_cli("proxy", str(bad_pool_csv), "--pool-size", "50000", expect_ok=False)

    # Human-readable CLI smoke check (non-JSON)
    good_r1 = tmp / "smoke_r1.csv"
    good_r1.write_text("model,gold,proxy\nm1,4.0,4.4\nm2,4.5,4.8\nm3,5.0,5.3\nm4,5.5,5.9\n", encoding="utf-8")
    proc = run_cli("proxy", str(good_r1), "--direction", "lower")
    assert "Evaluation Proxy Calibration" in proc.stdout


def main() -> None:
    check_student_t_quantiles()
    with tempfile.TemporaryDirectory() as td:
        tmp = pathlib.Path(td)
        check_impl_cases(tmp)
        check_proxy_cases(tmp)
        check_horizon_case(tmp)
        check_invalid_inputs(tmp)
    print("PASS: exp-calibration Student-t quantiles, impl (TOST/non-inferiority/underpowered/2x2), proxy (CRN/FPC/tiers/MDE/outlier/R=1), horizon crossings, invalid inputs")


if __name__ == "__main__":
    main()
