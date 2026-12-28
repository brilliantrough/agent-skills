"""Audit a fixed forward/backward fragment and a deliberate fullgraph break."""

import argparse
import json
from statistics import median
from time import perf_counter

import torch
from torch._dynamo.exc import Unsupported
from torch.nn import functional as F
from torch.utils.benchmark import Timer


def gate(x, up):
    return F.gelu(x, approximate="tanh") * up


def data_dependent_gate(x, up):
    if x.sum() > 0:
        return gate(x, up)
    return x * up


def fwd_bwd(fn, inputs):
    x, up, dy = inputs
    output = fn(x, up)
    return output, *torch.autograd.grad(output, (x, up), dy)


def bench_median_ms(fn, batch) -> float:
    if batch[0].is_cuda:
        try:
            from triton.testing import do_bench
            return float(do_bench(lambda: fwd_bwd(fn, batch), return_mode="median"))
        except ImportError:
            pass
    timer = Timer(
        stmt="fwd_bwd(fn, batch)",
        globals={"fwd_bwd": fwd_bwd, "fn": fn, "batch": batch},
        num_threads=torch.get_num_threads(),
    )
    return 1000.0 * float(timer.blocked_autorange(min_run_time=0.05).median)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("backend", choices=("aot_eager", "inductor"))
    parser.add_argument("--device", default="cuda" if torch.cuda.is_available() else "cpu")
    args = parser.parse_args()
    device = torch.device(args.device)
    torch.set_num_threads(1)
    rng = torch.Generator().manual_seed(21)
    inputs = [
        tuple(
            torch.randn((64, 256), generator=rng).to(device).detach().requires_grad_(i < 2)
            for i in range(3)
        )
        for _ in range(2)
    ]
    expected = [fwd_bwd(gate, batch) for batch in inputs]
    compiled = torch.compile(gate, backend=args.backend, fullgraph=True, dynamic=False)
    start = perf_counter()
    results = [fwd_bwd(compiled, batch) for batch in inputs]
    cold_s = perf_counter() - start
    for want, got in zip(expected, results, strict=True):
        for ref, actual in zip(want, got, strict=True):
            torch.testing.assert_close(actual, ref, atol=1e-5, rtol=1e-5)

    median_ms = {
        name: median(bench_median_ms(fn, batch) for batch in inputs)
        for name, fn in (("eager", gate), ("compiled", compiled))
    }

    blocked = torch.compile(data_dependent_gate, backend=args.backend, fullgraph=True, dynamic=False)
    try:
        blocked(*inputs[0][:2])
    except Unsupported as error:
        if "data-dependent" not in str(error).lower() and "dynamic control flow" not in str(error).lower():
            raise
        graph_break = str(error).splitlines()[0]
    else:
        raise AssertionError("fullgraph accepted the data-dependent Python branch")

    print(json.dumps({
        "torch": torch.__version__, "device": str(device), "backend": args.backend,
        "shape": list(inputs[0][0].shape), "compared": ["Y", "dX", "dUp"], "inputs": 2,
        "atol": 1e-5, "rtol": 1e-5, "first_two_calls_s": cold_s,
        "median_ms": median_ms,
        "graph_break": graph_break,
    }, allow_nan=False))


if __name__ == "__main__":
    main()
