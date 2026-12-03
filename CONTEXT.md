# Avatar Flow: Project Context (Kiroween 2026, Skeleton Crew)

Avatar Flow is an open-source, local-first conversational avatar skeleton. One reusable core powers two apps.

## Hard rules

- **100% open source, local weights.** No closed-source or paid cloud API (no OpenAI, ElevenLabs, Simli, Tavus, HeyGen, cloud STT/TTS/LLM).
- **No heavy 3D.** No GLB/glTF, Gaussian Splatting, Audio2Face, Three.js/R3F, Babylon.js, and no server-side video avatar (AVTR-1, LivePortrait). Faces are GLSL fragment shaders on raw WebGL2.
- **Zero VRAM in the Runtime.** TTS, VAD, ASR, LLM and embeddings run on the CPU. WebGL2 exists only in `@avatar-flow/avatar-gl`, one context per surface.
- **Zero bloat.** `runtime/` (Python FastAPI + aiortc) and `client/` (Vite + React + CSS), plus the BrowserBuddy extension. No LiveKit, Pipecat, Docker, Next.js, XState or sqlite-vec.
- **Kiro is the backbone.** `.kiro/` (specs, steering, hooks, mcp) is committed. Never `.gitignore` it. MIT `LICENSE` and `THIRD-PARTY-NOTICES.md` at the root.

## Architecture

```
client/ (Vite + React)                        runtime/ (Python, CPU only)
  <AvatarViewport/>  <- clause text, emotion    Silero VAD -> whisper.cpp (language=auto)
  Avatar_Engine: VisemeScheduler, LipRig, gaze  llama-server (Qwen3.5-2B), Lane A voice + Lane B vision
  FSM host, vocal stress DSP, MediaPipe (CPU)   TTS router: Chatterbox Multilingual -> Kokoro-82M -> English engines
  mic + audio over one WebRTC audio track       SQLite + FSRS memory, /buddy/* for the extension
        <-------- DataChannel: events -------->
packages/avatar-os-core   FSM, schemas, perception, memory, workspace bridge, avatar engine
packages/avatar-gl        GLSL preamble, WebGL2 renderer, locked 60 FPS limiter
apps/exorcism-interview   App 1: interviewer (haunted + realistic faces, Monaco, rubric FSM)
apps/browser-buddy        App 2: Manifest V3 extension (overlay + side panel)
.kiro/mcp/scenario-scaffolder-mcp   compile_jd_to_interview_spec, extract_pdf_study_graph
```

## Core contracts (`packages/avatar-os-core`)

- **PerceptionAdapter**: DUPLEX_AUDIO, USER_PRESENCE, SCREEN_CONTEXT, WORLD_EVENT.
- **DeterministicFSM**: pure TypeScript (`startFsm`, `step`). The LLM is a renderer, never the judge. Every turn is a strict Zod `TurnEnvelope`: `spoken_text` at most 30 words, `target_emotion` (7 presets), `intensity` clamped to [0, 1].
- **MemoryStore**: SQLite + FSRS. **WorkspaceBridge**: `MUTATE_CODE`, `HIGHLIGHT_BBOX`, `SHOW_CARD`, `SET_MOOD`, `TICK_TIMER`.
- **Avatar_Engine**: 8 visemes `SIL MBP AA EE OO FV TH L`, spring-damper rig, 6 shader emotions (`neutral suspicious laugh rage happy curious`) derived from the 7 presets, gaze and blink, synchronous `USER_INTERRUPT` flush.

## Voice

whisper.cpp with `language="auto"` (English, Hindi/Hinglish, Japanese, Spanish). Clauses of 6 to 12 words stream to TTS; the client turns Clause text into visemes on `AudioContext.currentTime`, so every language drives the same 60 FPS rig. Barge-in flushes in under 80 ms. Speaker conditionals are computed once per Session.

## Apps

- **App 1, `apps/exorcism-interview`**: upload a portrait, a voice clip and a job description; choose Haunted Exorcism or Realistic Panel. The JD compiles to a rubric graph (INTRO, CORE_PROBE, LIVE_CODING_SABOTAGE, SYSTEM_DEEP_DIVE, VERDICT). The interviewer injects bugs into the live Monaco editor, reacts to hesitation, gaze and vocal stress, and cannot pass a candidate with an unverified required rubric node.
- **App 2, `apps/browser-buddy`**: a floating luminous spirit. Deterministic tool router: voice reminders (`chrome.alarms` + storage), instant time-zone conversion, live web search and open-source license checks, full-page scraping with Q&A and Markdown/JSON export.

## Verification

`.kiro/hooks` run fast-check and Hypothesis suites on save: uniforms stay in [0, 1], barge-in flushes within one tick, reminder and time schedulers never produce NaN or past timestamps, scraped DOM output is sanitized, routing is deterministic and spoken turns stay within 30 words. `node scripts/verify-specs-and-fsm.mjs` runs them all; `pnpm exec tsx scripts/compliance-check.ts` checks licenses, banned dependencies and steering.

Specs: `core-runtime` and `skinwalker-interviewer` (original), `core-glsl-multilingual`, `app1-interrogator`, `app2-browser-buddy` (current). `explainer-buddy` and `tutor-direct-answer-on-highlight` are kept as history for the retired Explainer app.
