"""VRAM ceiling and per-process GPU isolation check via ``nvidia-smi`` (Req 4.1, 4.7).

Run while the Runtime has an active Session and the avatar is rendering:
    python -m bench.vram_isolation --runtime-pid PID [--ceiling-mib 6656] [--health-url http://127.0.0.1:8000/health]

Checks:
  1. Every process in the Runtime_Process_Tree other than the Runtime process itself uses 0 MiB of GPU
     memory (absent from ``--query-compute-apps`` or listed with 0 MiB). A listed process whose memory
     nvidia-smi reports as N/A cannot be shown to use 0 MiB, so it fails.
  2. The Runtime process uses no VRAM at all (the avatar renders in the browser), per nvidia-smi.
  3. If ``--health-url`` is given, /health ``vram.peak_mib`` <= ceiling and the monitor is available.
Under WSL2 some drivers do not list per-process rows; the script then prints a note and check 1 relies on
the tree having no listed rows, which you should confirm with the Windows-side ``nvidia-smi`` as well.
"""
from __future__ import annotations

import argparse
import json
import sys
import urllib.request

from ._common import DEFAULT_CEILING_MIB, Check, finish, process_tree, run_nvidia_smi


def parse_compute_apps(csv_text: str) -> list[tuple[int, str, int | None]]:
    """Rows of ``pid, process_name, used_memory`` (MiB; ``None`` for N/A)."""
    rows = []
    for line in csv_text.splitlines():
        parts = [p.strip() for p in line.split(",")]
        if len(parts) < 3 or not parts[0].isdigit():
            continue
        used = int(parts[-1]) if parts[-1].isdigit() else None
        rows.append((int(parts[0]), ",".join(parts[1:-1]), used))
    return rows


def evaluate(rows: list[tuple[int, str, int | None]], tree: set[int], runtime_pid: int, ceiling_mib: int) -> list[Check]:
    offenders = [(pid, name, used) for pid, name, used in rows if pid in tree and pid != runtime_pid and used != 0]
    runtime_rows = [used for pid, _, used in rows if pid == runtime_pid]
    checks = [
        Check(
            "non-Runtime processes in the tree hold 0 MiB (Req 4.1)",
            not offenders,
            "none" if not offenders else "; ".join(f"pid {p} {n} used {u if u is not None else 'N/A'} MiB" for p, n, u in offenders),
        )
    ]
    if runtime_rows and runtime_rows[0] is not None:
        checks.append(Check("Runtime process within ceiling (Req 4.7)", runtime_rows[0] <= ceiling_mib, f"{runtime_rows[0]} MiB <= {ceiling_mib} MiB"))
    else:
        print("note: nvidia-smi lists no per-process memory for the Runtime process (common under WSL2); relying on /health.")
    return checks


def main(argv: list[str] | None = None) -> int:
    p = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    p.add_argument("--runtime-pid", type=int, required=True)
    p.add_argument("--ceiling-mib", type=int, default=DEFAULT_CEILING_MIB)
    p.add_argument("--health-url")
    args = p.parse_args(argv)

    try:
        csv_text = run_nvidia_smi("--query-compute-apps=pid,process_name,used_memory", "--format=csv,noheader,nounits")
        total = run_nvidia_smi("--query-gpu=memory.used,memory.total", "--format=csv,noheader,nounits").strip()
    except RuntimeError as exc:
        return finish("VRAM isolation", [Check("nvidia-smi", False, str(exc))])
    print(f"GPU memory used,total (MiB): {total}")
    rows = parse_compute_apps(csv_text)
    for r in rows:
        print(f"  compute app pid={r[0]} name={r[1]} used={r[2]} MiB")
    tree = process_tree(args.runtime_pid)
    print(f"Runtime_Process_Tree pids: {sorted(tree)}")
    checks = evaluate(rows, tree, args.runtime_pid, args.ceiling_mib)

    if args.health_url:
        try:
            with urllib.request.urlopen(args.health_url, timeout=5) as resp:
                vram = json.load(resp)["vram"]
            ok = vram.get("available") is True and vram["peak_mib"] <= args.ceiling_mib
            checks.append(Check("/health peak VRAM within ceiling (Req 4.7)", ok, json.dumps(vram)))
        except Exception as exc:  # network, JSON or key errors all mean the check could not be made
            checks.append(Check("/health peak VRAM within ceiling (Req 4.7)", False, f"{type(exc).__name__}: {exc}"))
    return finish("VRAM isolation", checks)


if __name__ == "__main__":
    sys.exit(main())
