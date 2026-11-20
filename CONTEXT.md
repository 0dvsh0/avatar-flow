MASTER SPECIFICATION & EXECUTION PROMPT — Avatar Flow (Kiroween 2026: Skeleton Crew)
1. Mission & Competition Context
We are building Avatar Flow, an open-source, ultra-low-latency, photorealistic real-time conversational AI avatar skeleton for Kiroween 2026 (Skeleton Crew category).

Hard Rules (Non-Negotiable):

100% Open-Source / Local Weights Only: Zero closed-source APIs (no OpenAI, ElevenLabs, Simli, Tavus, HeyGen, or paid cloud STT/TTS/LLM).

Strict 8 GB VRAM Budget (Windows + WSL2 Linux): Everything runs locally on a single consumer 8 GB NVIDIA GPU (Ampere/Ada) + CPU/system RAM. 100% of GPU VRAM is reserved exclusively for the AVTR-1 avatar worker. No other process (ASR, LLM, TTS, Vision, or Browser WebGL) may allocate CUDA memory.

Zero Bloat: Exactly two runtime processes — runtime/ (Python FastAPI + aiortc in WSL2/Linux) and client/ (Vite + React + Pure CSS). Do NOT introduce LiveKit, Pipecat, Docker microservices, Next.js, Three.js/R3F, XState, or sqlite-vec.

Kiroween Skeleton Crew Compliance:

Never .gitignore the /.kiro/ directory (specs/, steering/, hooks/, mcp/ must live at repo root).

Include an MIT LICENSE file at root + THIRD-PARTY-NOTICES.md documenting upstream licenses (AVTR-1 Community License / PolyForm Noncommercial renderer, Chatterbox-Nano MIT, Qwen3.5-2B Apache-2.0).

Build one reusable core skeleton (packages/avatar-os-core + runtime/) powering two distinct applications in separate top-level folders under apps/:

apps/custom-interviewer — Custom AI Interviewer (user uploads photo + reference audio + Job Description).

apps/explainer-buddy — Real-Time Explainer Buddy (PDFs/research papers, schoolwork, live screen share, and long-horizon learning memory).

2. Curated Zero-Bloat Tech Stack & Hardware Partition
Process 1: runtime/ (Python 3.11 in WSL2 / Linux — Single FastAPI + aiortc Service)
Photoreal Dual-Stream Avatar Engine — AVTR-1 (avaturn-live/avtr-1) [GPU ONLY: ~4.5–5.8 GB VRAM]

Uses TensorRT 10.x + CUDA 12.x (HuBERT + Flow-Matching motion model + LivePortrait TRT renderer + MODNet matting).

Native dual-stream conditioning: --speech (TTS output PCM) + --listen (user's live mic PCM) so the avatar actively listens, nods, blinks, and shifts micro-expressions while the user speaks.

Dynamic Reference Onboarding: Accepts a user-uploaded portrait photo (cropped/validated to tight head-and-shoulders framing) and prepares the LivePortrait/AVTR-1 reference conditioning once per session (cached by SHA-256 hash).

42-D Multi-Expression Blender: Intercepts AVTR-1's 42-dimensional per-frame motion vector (3 head-rotation + 39 facial/brow/eye/mouth keypoints) between motion generation and the TRT renderer. Leaves jaw/mouth dimensions driven by audio lip-sync, while smoothly interpolating clamped offsets onto brow, eye-squint, cheek, and head-tilt dimensions according to the FSM's { target_emotion, intensity } (neutral, warm, curious, skeptical, stern, possessed, impressed).

Adaptive FPS Pacing: Runs 5-frame chunks at 25 FPS (200 ms budget) on RTX 3070/4060 Ti+, or automatically steps down to 20 FPS (250 ms budget) if measured chunk latency exceeds 190 ms (e.g., RTX 4060/3060 Ti).

Expressive Zero-Shot TTS — Chatterbox-Nano (ResembleAI/chatterbox-nano, MIT) [CPU ONLY]

Loaded via from chatterbox.tts_turbo import ChatterboxTurboTTS; model = ChatterboxTurboTTS.from_pretrained(device="cpu", nano=True) (installed from resemble-ai/chatterbox source to guarantee Nano support).

110M parameters, ~3× real-time on 8 CPU cores; outputs 24 kHz audio (resampled to AVTR-1's target PCM rate for --speech and WebRTC playback).

Zero-Shot Voice Cloning: Accepts a 5–10 second user-uploaded audio clip (audio_prompt_path) in App 1 (or preset voice clips in App 2). Critical performance rule: Precompute and cache the speaker voice conditionals once when the session starts instead of re-encoding the reference WAV on every utterance.

Clause Streaming & Paralinguistic Tags: Split LLM spoken output at punctuation (, . ? !) into 6–12 word clauses and synthesize asynchronously into a playback queue. Prompt the LLM to sparingly use native paralinguistic tags ([sigh], [chuckle], [laugh], [clear throat]) matching the character's personality.

Preserves built-in PerTh watermarking for audio provenance.

VAD & Speech-to-Text — Silero VAD + whisper.cpp (base / distil-small int8) [CPU ONLY]

Silero VAD drives low-latency turn-taking and instant barge-in cancellation (flushing pending TTS/AVTR-1 queues within <80 ms when the user interrupts).

Raw mic PCM forks simultaneously to AVTR-1 --listen and whisper.cpp.

Unified Brain + Async Vision — llama-server running Qwen3.5-2B (Q4_K_M, Apache-2.0) [CPU / System RAM ONLY]

Runs strictly as a two-lane architecture so vision never blocks voice turn latency:

Lane A (Real-Time Voice Turn): Text-only prompt with FSM state + rubric/memory summary + latest cached visual_summary. Hard cap: spoken response under 30 words + strict JSON envelope.

Lane B (Async Background Vision): Triggered only when the client sends a pixel-diff-gated screenshot or webcam keyframe. Updates a concise 3-line visual_summary in session RAM without blocking Lane A.

Long-Horizon Memory — Standard SQLite + FSRS (Free Spaced Repetition Scheduler) [CPU / Disk]

mastery_nodes table: tracks concept IDs, stability, difficulty, last review, next review date, and error patterns across sessions.

episodic_memories table: stores 3–5 concise factual takeaways per session with lightweight embeddings; retrieved via in-memory Float32 cosine scan (<1 ms for 10k rows, zero native C extensions).

WebRTC Transport — aiortc (Single PeerConnection)

Carries 1 VideoTrack (AVTR-1), 1 AudioTrack (Chatterbox-Nano synced to video), incoming user AudioTrack, and 1 reliable WebRTC DataChannel (events) for PerceptionEvents, FSM state snapshots, and WorkspaceBridge commands.
Process 2: client/ (Vite + React + TypeScript + Pure CSS)
Zero-GPU UI: Native HTML <video> for WebRTC playback + lightweight CSS/Canvas2D atmosphere overlays (no Three.js/WebGL competing for VRAM).

Client AudioWorklet (0 ms server cost):

Outbound: Extracts real-time vocal telemetry (rmsVolume, pitchJitterHz, silenceGapMs, speechRateWpm, compositeStressScore) at 10–20 Hz over DataChannel.

Inbound: Optional character audio FX bus (e.g., clean studio EQ for normal/explainer modes, or dynamic sub-octave -5st + subtle reverb blend when Interviewer tensionLevel > 0.7 in Haunted mode).

Client Perception Sensors:

Webcam (Optional): Browser MediaPipe Face/Gaze WASM emitting lightweight JSON flags (lookingAway, nodding, headPose).

Screen Share: getDisplayMedia with a client-side perceptual-hash / pixel-diff gate that only uploads a compressed 720p JPEG frame when the screen meaningfully changes or the user asks "look at my screen."

3. Core Skeleton Contracts (packages/avatar-os-core)
Every app built on this skeleton implements only configuration + workspace UI against four strict TypeScript interfaces:

PerceptionAdapter: Normalizes all live inputs into a single typed PerceptionEvent priority stream:

DUPLEX_AUDIO (transcript + vocal stress telemetry)

USER_PRESENCE (webcam gaze/nod flags + on-demand webcam keyframe)

SCREEN_CONTEXT (pixel-diff-gated screen frame or PDF/code viewport metadata)

WORLD_EVENT (structured JSON events: Monaco code diffs, PDF text selection + bounding box, or external event feeds)

DeterministicFSM (Pure ~150-line TypeScript State Machine — Zero External Deps):

Supports Reactive Duplex Mode (user speech drives turns) and Proactive Event Mode (high-priority WORLD_EVENT / SCREEN_CONTEXT deltas preempt silence).

LLM is a renderer, never the judge: Every turn outputs strict Zod-validated JSON:

ts

type TurnEnvelope = {
  spoken_text: string;              // <= 30 words, may include [sigh]/[chuckle]
  target_emotion: EmotionPreset;
  intensity: number;                // clamped [0.0, 1.0]
  rubric_updates?: Record<string, "unverified" | "partial" | "verified">;
  workspace_action?: WorkspaceAction;
};
State transitions, pass/fail gating, and tension escalation are computed deterministically in TypeScript so prompt injection cannot trick the avatar into passing a candidate or skipping prerequisites.

MemoryStore: Unified interface over SQLite + FSRS (getDueConcepts, recordMasteryOutcome, retrieveEpisodicTopK, commitSessionSummary).

WorkspaceBridge: Typed bidirectional commands over the WebRTC DataChannel (MUTATE_CODE, HIGHLIGHT_BBOX, SHOW_CARD, SET_MOOD, TICK_TIMER).

4. The Two Applications to Build
App 1: apps/custom-interviewer — Custom AI Interviewer (Any Persona + Haunted Mode)
User Onboarding Flow (3 Inputs Before Session Starts):

Interviewer Photo (PNG/JPG): User uploads any portrait photo (or picks a Kiroween preset like Sister Malice — Haunted Staff Engineer). Runtime validates face framing and caches AVTR-1 conditioning.

Interviewer Voice (WAV/MP3, 5–15s): User uploads a reference voice clip (or records/picks a preset). Runtime extracts and caches Chatterbox-Nano zero-shot speaker conditionals on CPU.

Job Description (Text / PDF / Paste) + Mode Toggle (Realistic Panel vs. Haunted Exorcism Mode):

A deterministic JD-to-Spec compiler extracts 4–6 concrete technical competencies and builds a strict DeterministicFSM rubric graph (INTRO -> CORE_PROBE -> LIVE_CODING_SABOTAGE -> SYSTEM_DEEP_DIVE -> VERDICT).
Live Interview Experience:

Split-screen: Photoreal talking/listening custom interviewer on the left + Monaco Code Editor (with live AST/syntax check) and Rubric Progress HUD on the right.

Multimodal Interrogation: WebAudio vocal hesitation DSP + optional MediaPipe webcam gaze detector feed tension/suspicion metrics into the FSM. If the candidate bluffs, hesitates >3s, or looks away repeatedly, the interviewer interrupts mid-ramble and drills deeper.

Workspace Mutation: During the coding stage, the interviewer executes MUTATE_CODE to inject a realistic bug/edge case into the candidate's live editor and demands a fix under a countdown timer.

Anti-Jailbreak Invariant: Candidate cannot reach PASSED unless all mandatory JD rubric nodes reach verified.

Post-Interview Report: Deterministic scorecard mapped to JD criteria + saved weak areas into SQLite/FSRS for future practice sessions.

App 2: apps/explainer-buddy — Real-Time Interactive Explainer Buddy
User Onboarding Flow:

User uploads a Research Paper / Textbook PDF (PyMuPDF extracts structured (page, text, bbox, LaTeX, figures)) OR starts Live Screen Share (getDisplayMedia) for schoolwork, codebases, or video walkthroughs.

User selects an explainer persona preset (warm tutor, Socratic professor, exam coach) with clean, bright studio lighting to prove AVTR-1 realism without horror filters.

Live Explainer Experience:

Split-screen: Photoreal actively-listening tutor avatar + Interactive PDF/Whiteboard/Screen viewport.

Shared Visual Attention:

When the user highlights a paragraph, equation, or figure in the PDF (or shares their screen), PerceptionAdapter immediately passes exact text + bounding-box metadata (and async Qwen3.5-2B vision summary for diagrams/screens) to the tutor.

While explaining, the avatar fires HIGHLIGHT_BBOX(page, bbox) and SHOW_CARD(formula_or_step) synced to its spoken clauses so it visually points at the exact equation or diagram it is explaining.

Socratic Scaffolding FSM: Follows EXPLAIN_CONCEPT -> CHECK_UNDERSTANDING -> GUIDED_HINT -> MASTERED so it verifies comprehension instead of dumping walls of text.

Long-Horizon Learning Memory (SQLite + FSRS): Remembers concepts the user struggled with in previous sessions, schedules spaced reviews, and automatically surfaces prerequisites when a new paper references a weak topic.

Reactive / Proactive Toggle: Supports normal Q&A (Reactive) or Proactive mode where the buddy speaks up automatically when a major change appears on the shared screen.

5. /.kiro/ Engineering Requirements (Judging Rubric Moat)
Create and maintain these artifacts as first-class engineering deliverables:

/.kiro/specs/: Separate spec folders (core-runtime/, app-custom-interviewer/, app-explainer-buddy/) each containing requirements.md, design.md (with formal Correctness Properties), and tasks.md.

Property-Based Testing (fast-check): Write PBT suites proving:

Invariant 1 (Anti-Jailbreak Rubric Gate): Across 10,000 fuzzed turn/prompt-injection sequences, DeterministicFSM never enters PASSED with any unverified required JD rubric node.

Invariant 2 (42-D Expression Bounds): Blended expression vectors never exceed safe anatomical clamp ranges and never overwrite lip-sync jaw/mouth channels while speaking.

Invariant 3 (FSRS Monotonicity): Failed concept checks always shorten review intervals and preserve history across reloads.

/.kiro/steering/: Concise rules files (vram-isolation-rules.md, latency-and-clause-streaming.md, skeleton-plugin-contracts.md) enforcing zero non-AVTR CUDA allocations, <=30-word turns, cached Chatterbox-Nano speaker conditionals, and strict Zod output schemas.

/.kiro/hooks/: On-save hook (verify-specs-and-fsm.hook.json) that validates scenario/rubric graphs for deadlocks and runs the fast-check PBT suite automatically.

/.kiro/mcp/: Lightweight local MCP server (scenario-scaffolder-mcp) exposing two tools: compile_jd_to_interview_spec and extract_pdf_study_graph