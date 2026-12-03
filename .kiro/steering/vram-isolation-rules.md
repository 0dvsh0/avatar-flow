---
inclusion: always
---
# VRAM Isolation Rules

The avatar renders in the browser, so the Runtime allocates no GPU memory at all.

- No Runtime component allocates CUDA memory. The TTS_Engine, VAD, ASR_Engine, LLM_Server and Embedding_Encoder run on the CPU.
- The Presence_Sensor uses the MediaPipe CPU delegate.
- WebGL2 is allowed only through the single `@avatar-flow/avatar-gl` renderer: one context per surface, owned by `<AvatarViewport />` in the Client_Shell or by the BrowserBuddy overlay and side panel.
- Sensors, App_Plugin workspaces, HUDs and every other component create no WebGL, WebGL2 or WebGPU context and no second `<canvas>` for rendering. They use Canvas2D or OffscreenCanvas 2D when they need pixels.
- The renderer allocates at most one texture (the optional portrait) and one vertex buffer.
- The Runtime's guard ceiling stays 6,656 MiB; expected usage is 0 MiB.
