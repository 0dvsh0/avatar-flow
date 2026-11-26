"""TTS real-time-factor benchmark (Req 20.14).

Synthesizes 20 consecutive Clauses of 6 to 12 Words after 1 discarded warm-up Clause.
RTF per Clause = synthesis wall time / synthesized audio duration.
Pass: median RTF <= 1.0 and every Clause carries the PerTh watermark flag.

    python -m bench.tts_rtf [--settings PATH]
"""
from __future__ import annotations

import argparse
import sys
import time

from ._common import Check, finish, median

RTF_LIMIT = 1.0
CLAUSES = [
    "The cache keeps recent results close to the caller.",
    "A hash map gives constant time lookups on average.",
    "Let me walk through the idea one step at a time.",
    "Recursion works when every call shrinks the problem a little.",
    "Good tests describe behavior instead of implementation details.",
    "Threads share memory, but processes keep their own address space.",
    "Binary search halves the remaining range on every single step.",
    "Errors in production need clear logs and a calm response.",
    "Readable code is usually faster to change than clever code.",
    "That answer covers the main point, so let us move on.",
    "A queue hands work to the oldest waiting consumer first.",
    "Index the columns you filter on, then measure the result.",
    "Small functions with clear names make reviews much easier.",
    "Latency matters most at the start of a spoken reply.",
    "Think about the failure case before you write the happy path.",
    "Sorting the input first often simplifies the rest of the solution.",
    "I would profile the loop before changing anything else.",
    "Your last answer showed a solid grasp of the basics.",
    "Let us compare two designs and pick the simpler one.",
    "Thanks for explaining that, it makes the trade-off much clearer.",
]


def clause_words_ok(text: str) -> bool:
    return 6 <= len(text.split()) <= 12


def main(argv: list[str] | None = None) -> int:
    p = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    p.add_argument("--settings", help="path to config.toml (default runtime/config.toml)")
    args = p.parse_args(argv)

    assert len(CLAUSES) == 20 and all(clause_words_ok(c) for c in CLAUSES)
    from avatar_runtime.config import load_settings
    from avatar_runtime.speech.tts import ChatterboxNanoTtsEngine

    s = load_settings(args.settings)
    engine = ChatterboxNanoTtsEngine.from_manifest(s.resolve(s.paths.model_manifest), s.base_dir, device=s.devices.tts)
    engine.synthesize("Warm up the model before timing starts.", None)  # discarded warm-up

    rtfs: list[float] = []
    watermarked = True
    for text in CLAUSES:
        t0 = time.perf_counter()
        audio = engine.synthesize(text, None)
        wall = time.perf_counter() - t0
        rtfs.append(wall / audio.duration_s)
        watermarked = watermarked and audio.watermarked
        print(f"RTF {rtfs[-1]:.3f}  ({wall:.2f}s for {audio.duration_s:.2f}s audio)")
    med = median(rtfs)
    return finish(
        "TTS real-time factor",
        [
            Check("median RTF <= 1.0 (Req 20.14)", med <= RTF_LIMIT, f"{med:.3f}"),
            Check("PerTh watermark present (Req 20.12)", watermarked, str(watermarked)),
        ],
    )


if __name__ == "__main__":
    sys.exit(main())
