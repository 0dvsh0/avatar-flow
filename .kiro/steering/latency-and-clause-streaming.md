---
inclusion: always
---

# Latency and Clause Streaming

- `spoken_text` holds at most 30 Words.
- Every Clause holds at most 12 Words. Every Clause except the final Clause holds at least 6 Words.
- Barge_In flushes within 80 ms.
- Adaptive FPS rule:
  - Start at 25 FPS with a 200 ms Chunk budget.
  - Switch to 20 FPS with a 250 ms Chunk budget when the mean Chunk_Latency of the last 10 Chunks exceeds 190 ms.
  - Switch back to 25 FPS when the mean Chunk_Latency of the last 50 Chunks is below 150 ms.
- Speaker_Conditionals are computed once per Session and reused.
