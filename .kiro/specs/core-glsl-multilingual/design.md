# Design: core-glsl-multilingual

## Architecture

```
mic -> Silero VAD -> whisper.cpp (language=auto) -> core FSM -> Lane A (Qwen, replies in user's language)
   -> Clause_Splitter -> TTS router (Chatterbox Multilingual | Kokoro-82M | English-only) -> audio track
DataChannel: playback_event{clause_started,text} / interrupted / turn_envelope
   -> client AvatarLipSync -> AvatarEngine (VisemeScheduler -> LipRig -> uniforms) -> avatar-gl (WebGL2, 60 FPS)
```

The Runtime renders nothing. It only sends audio and the Clause text; the client converts text to visemes on its own audio clock, so lip-sync is identical for every language and costs the server zero.

## Components

| Piece | File |
|---|---|
| 8 visemes, IPA table | `packages/avatar-os-core/src/avatar/visemes.ts` |
| Script-aware G2P (en, es, hi/Hinglish, ja), language detection | `.../avatar/g2p.ts`, `runtime/avatar_runtime/speech/language.py` (mirror) |
| Viseme_Scheduler | `.../avatar/scheduler.ts` |
| Spring-damper LipRig | `.../avatar/rig.ts` |
| Emotion mapping, gaze, uniforms | `.../avatar/{emotion,gaze,uniforms}.ts` |
| Avatar_Engine (`USER_INTERRUPT`) | `.../avatar/engine.ts` |
| Clause_Audio_Queue | `.../avatar/audioQueue.ts` |
| GLSL preamble, 60 FPS limiter, renderer | `packages/avatar-gl/src` |
| `<AvatarViewport />`, lip-sync bridge | `client/src/avatar` |
| TTS router, Chatterbox Multilingual, Kokoro | `runtime/avatar_runtime/speech/multilingual_tts.py` |

## Decisions

- **Phoneme timing.** Chatterbox and Kokoro return audio without alignments. Each Clause's visemes are spread over its measured audio duration in proportion to token weights (vowels longer than consonants). This is cheap, language independent and accurate to a syllable. Forced alignment would be exact but costs CPU per Clause; it can replace `textToVisemes` timing later without touching the rig.
- **G2P.** Rules map graphemes to mouth shapes (lip closure, rounding, jaw), which is all the rig needs. No espeak-ng (GPL-3.0) dependency.
- **Emotion mapping.** `warm -> happy`, `curious -> curious`, `skeptical -> suspicious`, `stern -> 0.55 rage + 0.45 suspicious`, `possessed -> rage`, `impressed -> 0.5 laugh + 0.5 happy`. Intensity blends from neutral.
- **Whisper size.** `base` stays the default (low CPU latency); `ggml-small` is used automatically when provisioned, for better Hinglish.
- **Qwen3-TTS-0.6B** fits the `TtsEngine` protocol and can be appended to the router. It is not shipped.
- **WebGL rule.** One WebGL2 context per surface, owned by `@avatar-flow/avatar-gl`. Faces are fragment bodies; the preamble owns the uniform contract.

## Correctness properties (fast-check / Hypothesis)

1. **Uniform bounds.** For any sequence of events (including NaN, Infinity, huge values, unknown emotions) and any clock values, every uniform is finite and in [0, 1]; viseme arrays have length 8 and emotion arrays length 6. *(avatar.property.test.ts P1)*
2. **Barge-in flush within one tick.** After clauses are queued, `USER_INTERRUPT` leaves `scheduler.pending == 0`, `audioQueue.pending == 0`, every source stopped, and the next tick shows `SIL == 1` and a closed jaw. *(P2)*
3. **Scheduler monotonicity.** Scheduled visemes have finite times, positive length and never start before the previous one ends; sampled weights are a convex combination. *(P3)*
4. **Language parity.** Every supported language yields a non-empty track over the same 8 visemes with positive weights; arbitrary text and language never produce an unknown viseme. *(P4)*
5. **Emotion targets.** For any preset, intensity and tension the six weights are in [0, 1] and sum to 1. *(P5)*
6. **Locked 60 FPS.** At any display rate the limiter renders at most 61 frames in any one-second window. *(avatarGl.test.ts)*
7. **Language detection is total** and the Runtime router falls back per Clause on an unsupported language or an engine error; conditionals are computed once. *(runtime/tests/test_multilingual.py)*
8. **Barge-in in the Runtime** flushes audio in under 80 ms and emits one `interrupted` event. *(runtime/tests/test_turn_pipeline.py)*
