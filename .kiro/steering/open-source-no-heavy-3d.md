---
inclusion: always
---
# Open Source Only, No Heavy 3D

- Every model, library and service is open source and runs locally. No closed-source or paid cloud API for speech, language models, search or rendering (no OpenAI, ElevenLabs, Simli, Tavus, HeyGen, Azure or Google speech APIs).
- Web search uses keyless open endpoints (GitHub API, DuckDuckGo, Wikipedia) or a user-hosted SearXNG. The browser extension makes these requests; the Runtime stays local-only.
- Banned for rendering: GLB or glTF models, Gaussian Splatting, Audio2Face, NeRF, Three.js, React Three Fiber, Babylon.js, Unity or Unreal web builds, and server-side video avatar renderers (AVTR-1, LivePortrait, Wav2Lip).
- Faces are procedural or portrait-warped GLSL fragment shaders. The renderer is raw WebGL2 with one full-screen triangle.
- The compliance check fails the build on banned dependencies and on missing license notices.
