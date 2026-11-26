"""Scripted-turn latency harness (Req 36.4).

20 measured turns after 1 discarded warm-up turn, user utterances of 3 to 15 Words.
Metric per turn: ``first_tts_sample - end_of_turn`` from the turn's ``metrics`` message.
Pass: median <= 3,000 ms, and every turn completed with a first TTS sample.

Run on the Reference_Machine with llama-server and the TTS weights provisioned:
    python -m bench.latency [--settings PATH] [--portrait PNG]
"""
from __future__ import annotations

import argparse
import asyncio
import sys

from ._common import Check, finish, median, turn_payload

MEDIAN_LIMIT_MS = 3000
MEASURED_TURNS = 20
WARMUP_TURNS = 1
TURN_TIMEOUT_S = 90.0

UTTERANCES = [
    "Tell me about yourself",
    "What does a hash map do",
    "Why did you pick that approach",
    "Can you explain recursion in simple terms",
    "How would you test this function",
    "What is the difference between a process and a thread",
    "Walk me through your last project please",
    "What happens when the cache is full",
    "Describe a time you fixed a hard bug",
    "How do you handle errors in production",
    "Which database would you choose here",
    "Explain big O notation to a beginner in a few sentences",
    "What is your biggest strength as an engineer",
    "Why is this loop slow",
    "How does garbage collection work in practice",
    "Could you summarize the main idea of the last answer",
    "What would you change about the design",
    "Tell me how a binary search works",
    "Do you prefer tests first or code first",
    "What questions do you have for me today",
    "Give me one tip for writing readable code",
]


def word_count_ok(text: str) -> bool:
    return 3 <= len(text.split()) <= 15


async def run_turn(rig, index: int, text: str) -> dict:
    turn_id = f"bench-{index}"
    before = len(rig.messages("metrics"))
    rig.pipeline.add_user_transcript(text)
    rig.pipeline.note_end_of_turn()
    rig.pipeline.note_asr_final()
    rig.pipeline.start_turn(turn_payload(turn_id))
    loop = asyncio.get_running_loop()
    deadline = loop.time() + TURN_TIMEOUT_S
    while True:
        found = [m for m in rig.messages("metrics") if m.get("turn_id") == turn_id and "stages" in m]
        if found:
            return found[0]
        if loop.time() > deadline:
            raise TimeoutError(f"turn {turn_id} produced no metrics within {TURN_TIMEOUT_S}s (had {before})")
        await asyncio.sleep(0.05)


async def amain(args: argparse.Namespace) -> int:
    from ._common import TurnRig

    assert all(word_count_ok(u) for u in UTTERANCES)
    samples: list[float] = []
    problems: list[str] = []
    async with TurnRig(args.settings, args.portrait) as rig:
        for i, text in enumerate(UTTERANCES[: WARMUP_TURNS + MEASURED_TURNS]):
            m = await run_turn(rig, i, text)
            st = m["stages"]
            eot, first = st.get("end_of_turn"), st.get("first_tts_sample")
            tag = "warm-up" if i < WARMUP_TURNS else f"turn {i}"
            if i < WARMUP_TURNS:
                print(f"{tag}: discarded")
                continue
            if m["outcome"] != "completed" or eot is None or first is None:
                problems.append(f"{tag}: outcome={m['outcome']} stages={st}")
                print(f"{tag}: INVALID")
                continue
            samples.append(float(first - eot))
            print(f"{tag}: first audio {first - eot} ms")
    checks = [Check("turns valid", not problems and len(samples) == MEASURED_TURNS, "; ".join(problems) or f"{len(samples)}/{MEASURED_TURNS}")]
    if samples:
        med = median(samples)
        checks.append(Check("median first audio <= 3000 ms (Req 36.4)", med <= MEDIAN_LIMIT_MS, f"{med:.0f} ms"))
    return finish("Scripted-turn latency", checks)


def main(argv: list[str] | None = None) -> int:
    p = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    p.add_argument("--settings", help="path to config.toml (default runtime/config.toml)")
    p.add_argument("--portrait", help="portrait image; starts the Avatar_Worker so video load is present")
    return asyncio.run(amain(p.parse_args(argv)))


if __name__ == "__main__":
    sys.exit(main())
