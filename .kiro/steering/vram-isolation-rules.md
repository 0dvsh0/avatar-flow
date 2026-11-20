---
inclusion: always
---

# VRAM Isolation Rules

- Only the Avatar_Worker allocates CUDA memory.
- The TTS_Engine, VAD, ASR_Engine, LLM_Server and Embedding_Encoder run on the CPU.
- The Presence_Sensor uses the MediaPipe CPU delegate.
- The Client_Shell, including the Presence_Sensor and every App_Plugin, creates no WebGL, WebGL2 or WebGPU contexts.
- The default VRAM ceiling is 6,656 MiB.
