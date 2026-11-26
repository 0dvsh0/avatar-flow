import numpy as np

from bench.simulate_interview import (
    TimelineEvent,
    TurnMetricRecord,
    compute_stage_latencies,
    mix_audio_timeline,
    write_verification_mp4,
)


def test_compute_stage_latencies_deltas():
    rec = TurnMetricRecord(
        turn_index=1,
        turn_id="t1",
        state_id="INTRO",
        candidate_spoken_text="Hi",
        asr_received_s=1.5,
        turn_request_sent_s=1.6,
        first_clause_received_s=2.4,
        first_audio_received_s=2.5,
        playback_ended_s=4.0,
        runtime_stages={
            "end_of_turn": 1000,
            "asr_final": 1500,
            "turn_request": 1520,
            "first_token": 1720,
            "first_clause": 1820,
            "first_tts_sample": 3000,
            "first_video_frame": 3100,
        },
    )
    lat = compute_stage_latencies(rec)
    assert lat["vad_to_asr_ms"] == 500.0
    assert lat["llm_first_token_ms"] == 200.0
    assert lat["tts_first_sample_ms"] == 1180.0
    assert lat["e2e_speech_to_audio_ms"] == 2000.0
    assert lat["client_turn_req_to_audio_ms"] == 900.0


def test_mix_audio_timeline_and_write_mp4(tmp_path):
    tone = (np.sin(np.linspace(0, 20, 4800)) * 8000).astype(np.int16)
    mixed, cand, intr = mix_audio_timeline(1.0, [(0.1, tone)], [(0.5, tone)])
    assert mixed.shape == cand.shape == intr.shape
    assert np.max(np.abs(cand)) > 0.1 and np.max(np.abs(intr)) > 0.1

    out = tmp_path / "verify.mp4"
    frame = np.full((64, 64, 3), 120, dtype=np.uint8)
    meta = write_verification_mp4(
        out,
        duration_s=0.6,
        video_frames=[(0.0, frame)],
        candidate_segments=[(0.05, tone[:1000])],
        interviewer_segments=[(0.25, tone[:1000])],
        events=[TimelineEvent(0.05, "candidate_start", "Hello", "INTRO")],
        turns=[],
    )
    assert out.is_file() and out.stat().st_size > 1000
    assert meta["video_frames_encoded"] >= 15
