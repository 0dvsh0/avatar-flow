"""Barge_In flush measurement (Req 23.3).

For each trial a turn is started and Barge_In is declared while the first Clause is playing.
Measured: ``flush_ms`` from the pipeline's `barge_in_flush` metrics message (declaration to the
next outgoing 10 ms frame), plus a check that every outgoing sample in the following 300 ms is silent.
Pass: max flush_ms <= 80 and no non-silent sample after the declaration.

    python -m bench.barge_in_flush [--trials 10] [--settings PATH] [--portrait PNG]
"""
from __future__ import annotations

import argparse
import asyncio
import sys

from ._common import Check, finish, turn_payload

FLUSH_LIMIT_MS = 80.0
SILENCE_WINDOW_S = 0.3
PROMPT = "Explain in a few sentences how a hash map handles collisions"


async def amain(args: argparse.Namespace) -> int:
    import numpy as np

    from ._common import TurnRig

    flushes: list[float] = []
    leaked = 0
    async with TurnRig(args.settings, args.portrait) as rig:
        frames: list[np.ndarray] = []
        original = rig.pipeline.audio_frame_popped

        def tap(frame):
            frames.append(frame.samples)
            original(frame)

        rig.pipeline.audio_frame_popped = tap  # type: ignore[method-assign]
        for i in range(args.trials):
            turn_id = f"barge-{i}"
            rig.pipeline.add_user_transcript(PROMPT)
            rig.pipeline.note_end_of_turn()
            rig.pipeline.start_turn(turn_payload(turn_id))
            loop = asyncio.get_running_loop()
            deadline = loop.time() + 60
            while not [p for p in rig.messages("playback_event", "clause_started") if p.get("turn_id") == turn_id]:
                if loop.time() > deadline:
                    raise TimeoutError("first Clause never started")
                await asyncio.sleep(0.01)
            await asyncio.sleep(0.05)  # let audio reach the queue
            frames.clear()
            before = len(rig.messages("metrics", "barge_in_flush"))
            rig.pipeline.barge_in()
            await asyncio.sleep(SILENCE_WINDOW_S)
            new = rig.messages("metrics", "barge_in_flush")[before:]
            if not new:
                raise RuntimeError("no barge_in_flush message was emitted")
            flushes.append(float(new[0]["flush_ms"]))
            bad = sum(1 for f in frames if np.any(f))
            leaked += bad
            print(f"trial {i}: flush {flushes[-1]:.2f} ms, non-silent frames after flush: {bad}")
            await asyncio.sleep(0.3)
    worst = max(flushes)
    return finish(
        "Barge_In flush",
        [
            Check("max flush <= 80 ms (Req 23.3)", worst <= FLUSH_LIMIT_MS, f"{worst:.2f} ms over {len(flushes)} trials"),
            Check("outgoing audio silent after flush", leaked == 0, f"{leaked} non-silent frames"),
        ],
    )


def main(argv: list[str] | None = None) -> int:
    p = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    p.add_argument("--trials", type=int, default=10)
    p.add_argument("--settings")
    p.add_argument("--portrait")
    return asyncio.run(amain(p.parse_args(argv)))


if __name__ == "__main__":
    sys.exit(main())
