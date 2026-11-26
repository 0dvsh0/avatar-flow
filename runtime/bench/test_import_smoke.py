"""Smoke test: the bench scripts import without a GPU and their static fixtures hold."""
from __future__ import annotations

import importlib

import pytest

MODULES = ["_common", "latency", "tts_rtf", "episodic_scan", "barge_in_flush", "vram_isolation", "socket_audit"]


@pytest.mark.parametrize("name", MODULES)
def test_imports_cleanly(name):
    mod = importlib.import_module(f"bench.{name}")
    if name != "_common":
        assert callable(mod.main)


def test_scripted_inputs_meet_spec_ranges():
    from bench import latency, tts_rtf

    assert len(tts_rtf.CLAUSES) == 20 and all(tts_rtf.clause_words_ok(c) for c in tts_rtf.CLAUSES)
    assert len(latency.UTTERANCES) >= latency.WARMUP_TURNS + latency.MEASURED_TURNS
    assert all(latency.word_count_ok(u) for u in latency.UTTERANCES)


def test_parsers():
    from bench import socket_audit, vram_isolation

    rows = vram_isolation.parse_compute_apps("123, python3, 5000\n456, llama-server, 0\n789, x, [N/A]\n")
    assert rows == [(123, "python3", 5000), (456, "llama-server", 0), (789, "x", None)]
    checks = vram_isolation.evaluate(rows, {123, 456, 789}, 123, 6656)
    assert [c.passed for c in checks] == [False, True]

    header = "  sl  local_address rem_address   st tx_queue rx_queue tr tm->when retrnsmt uid timeout inode\n"
    line = "   0: 0100007F:1F90 0100007F:C350 01 00000000:00000000 00:00000000 00000000 0 0 4242 1 0 0 0 0\n"
    parsed = socket_audit.parse_proc_net(header + line, v6=False, tcp=True)
    assert parsed == [("127.0.0.1", 8080, "127.0.0.1", 50000, 4242)]
    nets = socket_audit.local_networks([])
    assert socket_audit.is_local("127.0.0.1", nets) and not socket_audit.is_local("8.8.8.8", nets)
