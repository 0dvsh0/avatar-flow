---
inclusion: always
---
# Latency and Clause Streaming

- `spoken_text` holds at most 30 Words, for every language and every tool result. Spoken turns longer than that are cut, never sent.
- Every Clause holds at most 12 Words. Every Clause except the final Clause holds at least 6 Words.
- Barge_In flushes within 80 ms. In the client, `USER_INTERRUPT` empties the viseme queue and stops every queued audio source in the same tick it arrives.
- `<AvatarViewport />` and the BrowserBuddy overlay render at a locked 60 FPS (`FrameLimiter`), independent of display refresh rate.
- Visemes are scheduled on the `AudioContext.currentTime` axis. Every language drives the same 8-viseme rig: `SIL`, `MBP`, `AA`, `EE`, `OO`, `FV`, `TH`, `L`.
- Speaker_Conditionals are computed once per Session and reused for every Clause.
- whisper.cpp runs with `language="auto"`; TTS is routed per Clause by language: Chatterbox Multilingual first, Kokoro-82M as the CPU fallback.
