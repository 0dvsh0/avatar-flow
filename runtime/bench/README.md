# Reference_Machine benchmarks and isolation checks

These scripts run only on the Reference_Machine (Windows 11 + WSL2 Ubuntu, 8 GB NVIDIA GPU) and are verified by hand.
Run everything from `runtime/` inside WSL2. Each script prints PASS/FAIL lines and exits 0 only if every check passes.
Heavy imports (torch, chatterbox, GPU backends) happen inside `main`, so the modules import cleanly on any machine.
`bench/test_import_smoke.py` is the only part pytest collects.

| Script | Command | Pass criteria | Req |
|---|---|---|---|
| Turn latency | `python -m bench.latency [--settings PATH] [--portrait PNG]` | 1 warm-up + 20 scripted turns (3-15 word utterances); every turn `completed` with a first TTS sample; median `first_tts_sample - end_of_turn` from `metrics` <= 3,000 ms | 36.4 |
| TTS real-time factor | `python -m bench.tts_rtf` | 20 Clauses of 6-12 Words after 1 warm-up; median synthesis time / audio duration <= 1.0; watermark flag set | 20.14 |
| Episodic scan | `python -m bench.episodic_scan` | 10,000 rows, 10 warm-up + 1,000 queries; median `top_k` <= 1 ms (query encoding excluded) | 30.10 |
| Barge_In flush | `python -m bench.barge_in_flush [--trials 10]` | max `barge_in_flush.flush_ms` <= 80 ms and every outgoing sample in the 300 ms after the flush is silent | 23.3 |
| VRAM and GPU isolation | `python -m bench.vram_isolation --runtime-pid PID [--ceiling-mib 6656] [--health-url http://127.0.0.1:8000/health]` | `nvidia-smi` shows 0 MiB for every Runtime_Process_Tree process except the Runtime process; Runtime process <= ceiling; `/health` `vram.peak_mib` <= ceiling | 4.1 |
| Outbound socket audit | `python -m bench.socket_audit --runtime-pid PID [--duration 60] [--extra-local CIDR]` | every sampled outbound connection of the process tree goes to a Local_Address (loopback, link-local, own interfaces, default gateway, `--extra-local`) | 3.10 |

## Notes

- `latency` and `barge_in_flush` start the real services (llama-server, Chatterbox-Nano) in-process through `build_default_services`
  and drive a real `TurnPipeline` with a stub events channel and a 10 ms real-time audio puller. They abort if TTS or the LLM is not ready.
  Pass `--portrait` to start the Avatar_Worker so video load is present during measurement. Do not run them while another Runtime holds port 8080.
- `vram_isolation`: run it during an active Session with the avatar rendering. Under WSL2 the driver may list no per-process rows;
  the script then says so and relies on `/health`. Cross-check with `nvidia-smi` on the Windows side.
- `socket_audit`: start it before the Runtime starts to cover startup (Req 3.10 covers startup and Sessions). It samples `/proc/net`, so
  connections shorter than `--interval` can be missed.
- Record the printed numbers in the manual-verification log for the checkpoint.
