# Requirements: core-glsl-multilingual

Replaces the server-side AVTR-1 / LivePortrait renderer with a browser GLSL avatar and upgrades the shared voice kernel to multilingual duplex conversation. The deterministic FSM, the VAD/barge-in pipeline and the vocal stress DSP are unchanged.

## Glossary

- **Avatar_Engine**: renderer-independent state: Viseme_Scheduler, LipRig, emotion blend, gaze (`packages/avatar-os-core/src/avatar`).
- **AvatarViewport**: the Client_Shell component that mounts the single WebGL2 renderer (`packages/avatar-gl`, `client/src/avatar`).
- **Viseme**: one of `SIL`, `MBP`, `AA`, `EE`, `OO`, `FV`, `TH`, `L`.
- **Uniforms**: the values uploaded to the shader: 8 viseme weights, 6 emotion weights, jaw, stretch, width, gaze, blink, glitch, energy, listen.

## Requirements

1. **Legacy removal.** The repo contains no AVTR-1, LivePortrait, HuBERT, MODNet, InsightFace, GLB, Gaussian Splatting or Audio2Face code, manifest entry or dependency, and the Runtime sends no video track.
2. **Multilingual duplex.**
   1. whisper.cpp runs with `language="auto"` and transcribes English, Hindi (Devanagari), Hinglish, Japanese and Spanish.
   2. TTS is a router of engines: Chatterbox Multilingual (primary), Kokoro-82M (CPU fallback), English-only engines last. A Clause goes to the first engine that supports its language and succeeds.
   3. Speaker_Conditionals are computed once per Session and reused.
   4. Lane A replies in the language of the user's latest turn.
3. **Universal viseme scheduler.** Clause text in any supported language maps to the 8 Visemes through script-aware G2P rules (and an IPA table). Visemes are placed on the `AudioContext.currentTime` axis, back to back across Clauses.
4. **Instant flush.** `USER_INTERRUPT` (the Runtime's `interrupted` event or local VAD barge-in) empties the viseme queue and stops every queued audio source before the call returns; the next frame shows a closed mouth.
5. **Spring-damper rig.** Viseme weights, jaw and lip width follow an under-damped spring at a fixed 1/60 s step; jaw velocity drives squash and stretch.
6. **Rendering.** `AvatarViewport` renders at a locked 60 FPS regardless of display rate, with pupils following the pointer, blinking, and FSM-driven emotion uniforms. One WebGL2 context per surface.
7. **Emotions.** The seven Envelope Emotion_Presets are kept. They map to the six shader emotions `neutral`, `suspicious`, `laugh`, `rage`, `happy`, `curious`; FSM tension above 0.6 adds up to half the mass to `rage`.
8. **Clamping.** Every viseme, emotion, jaw, stretch, width, gaze, blink, glitch, energy and listen uniform is finite and within [0, 1] for any input.
9. **CPU and VRAM.** No Runtime component allocates CUDA memory; the startup gate no longer requires a GPU.
10. **Open source.** Every model and library is open source, and each has an entry in `THIRD-PARTY-NOTICES.md`.
