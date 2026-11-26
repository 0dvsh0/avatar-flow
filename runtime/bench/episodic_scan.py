"""Episodic scan benchmark (Req 30.10).

10,000 stored vectors, 10 warm-up queries, then 1,000 timed queries. Query vectors are
pre-generated, so encoding time is excluded.
Pass: median ``EpisodicIndex.top_k`` time <= 1 ms.

    python -m bench.episodic_scan [--k 5] [--seed 7]
"""
from __future__ import annotations

import argparse
import sys
import time

from ._common import Check, finish, median

ROWS = 10_000
WARMUP = 10
QUERIES = 1_000
LIMIT_MS = 1.0


def run(k: int = 5, seed: int = 7) -> list[float]:
    """Return per-query wall times in milliseconds."""
    import numpy as np

    from avatar_runtime.memory.embedding import EMBEDDING_DIM, l2_normalize
    from avatar_runtime.memory.episodic import EpisodicIndex

    rng = np.random.default_rng(seed)
    vectors = np.stack([l2_normalize(v) for v in rng.standard_normal((ROWS, EMBEDDING_DIM)).astype(np.float32)])
    index = EpisodicIndex(EMBEDDING_DIM, capacity=ROWS)
    index.append(list(range(1, ROWS + 1)), list(range(ROWS)), vectors)
    queries = rng.standard_normal((WARMUP + QUERIES, EMBEDDING_DIM)).astype(np.float32)
    for q in queries[:WARMUP]:
        index.top_k(q, k)
    times: list[float] = []
    for q in queries[WARMUP:]:
        t0 = time.perf_counter_ns()
        index.top_k(q, k)
        times.append((time.perf_counter_ns() - t0) / 1e6)
    return times


def main(argv: list[str] | None = None) -> int:
    p = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    p.add_argument("--k", type=int, default=5, help="top-k (1..50)")
    p.add_argument("--seed", type=int, default=7)
    args = p.parse_args(argv)
    times = run(args.k, args.seed)
    med = median(times)
    print(f"min {min(times):.3f} ms  median {med:.3f} ms  p99 {sorted(times)[int(len(times) * 0.99)]:.3f} ms")
    return finish("Episodic scan", [Check("median <= 1 ms (Req 30.10)", med <= LIMIT_MS, f"{med:.3f} ms over {len(times)} queries")])


if __name__ == "__main__":
    sys.exit(main())
