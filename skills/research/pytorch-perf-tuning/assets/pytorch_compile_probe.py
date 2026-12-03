"""Audit a fixed CPU forward/backward fragment and a deliberate fullgraph break."""

import argparse
import json
from statistics import median
from time import perf_counter

import torch
from torch._dynamo.exc import Unsupported
from torch.nn import functional as F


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


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("backend", choices=("aot_eager", "inductor"))
    args = parser.parse_args()
    torch.set_num_threads(1)
    rng = torch.Generator().manual_seed(21)
    inputs = [tuple(torch.randn((64, 256), generator=rng, requires_grad=i < 2) for i in range(3))
              for _ in range(2)]
    expected = [fwd_bwd(gate, batch) for batch in inputs]
    compiled = torch.compile(gate, backend=args.backend, fullgraph=True, dynamic=False)
    start = perf_counter()
    results = [fwd_bwd(compiled, batch) for batch in inputs]
    cold_s = perf_counter() - start
    for want, got in zip(expected, results, strict=True):
        for ref, actual in zip(want, got, strict=True):
            torch.testing.assert_close(actual, ref, atol=1e-5, rtol=1e-5)

    times = {"eager": [], "compiled": []}
    for batch in inputs * 5:
        for name, fn in (("eager", gate), ("compiled", compiled)):
            start = perf_counter()
            fwd_bwd(fn, batch)
            times[name].append(perf_counter() - start)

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
        "torch": torch.__version__, "device": "cpu", "backend": args.backend,
        "shape": list(inputs[0][0].shape), "compared": ["Y", "dX", "dUp"], "inputs": 2,
        "atol": 1e-5, "rtol": 1e-5, "first_two_calls_s": cold_s,
        "median_ms": {name: 1000 * median(values) for name, values in times.items()},
        "graph_break": graph_break,
    }, allow_nan=False))


if __name__ == "__main__":
    main()
