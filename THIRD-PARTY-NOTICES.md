# Third-Party Notices

Avatar Flow itself is MIT licensed (see `LICENSE`). This file lists upstream models and dependencies.

## Entry format

Each entry is a level-3 heading with the name, followed by these four fields:

- **Name**: the upstream project or model name (the heading text).
- **Source**: the source URL.
- **License**: an SPDX identifier, or a `LicenseRef-` identifier when no SPDX identifier exists.
- **Usage restrictions**: the restrictions that apply, or `none`.

## Models and runtime components

### AVTR-1

- **Source**: https://huggingface.co/avaturn-live/avtr-1
- **License**: LicenseRef-AVTR-1-Community (AVTR-1 Community License; the LivePortrait-based renderer terms are PolyForm-Noncommercial-1.0.0)
- **Usage restrictions**: Noncommercial use only for the renderer; follow the AVTR-1 Community License terms for the model weights.

### Chatterbox-Nano

- **Source**: https://huggingface.co/ResembleAI/chatterbox-nano
- **License**: MIT
- **Usage restrictions**: none

### Qwen3.5-2B

- **Source**: https://huggingface.co/Qwen/Qwen3.5-2B
- **License**: Apache-2.0
- **Usage restrictions**: none

### HuBERT

- **Source**: https://huggingface.co/facebook/hubert-base-ls960 (AVTR-1 ships a fine-tuned ONNX export of it)
- **License**: Apache-2.0
- **Usage restrictions**: none

### LivePortrait

- **Source**: https://github.com/KwaiVGI/LivePortrait
- **License**: LicenseRef-LivePortrait-MIT-with-InsightFace-NonCommercial
- **Usage restrictions**: Code is MIT. Face-detection components derived from InsightFace models are restricted to noncommercial research use.

### MODNet

- **Source**: https://github.com/ZHKKKe/MODNet
- **License**: Apache-2.0
- **Usage restrictions**: none

### ASR weights (whisper `base` / `distil-small`, ggml int8)

- **Source**: https://huggingface.co/ggerganov/whisper.cpp
- **License**: MIT
- **Usage restrictions**: none

### whisper.cpp

- **Source**: https://github.com/ggml-org/whisper.cpp
- **License**: MIT
- **Usage restrictions**: none

### Silero VAD

- **Source**: https://github.com/snakers4/silero-vad
- **License**: MIT
- **Usage restrictions**: none

### llama.cpp

- **Source**: https://github.com/ggml-org/llama.cpp
- **License**: MIT
- **Usage restrictions**: none

### MediaPipe

- **Source**: https://github.com/google-ai-edge/mediapipe
- **License**: Apache-2.0
- **Usage restrictions**: none

## Model weight files

One entry per `runtime/model_manifest.json` entry whose name differs from the project entries above. The entry name equals the manifest `name`.

### liveportrait-appearance-extractor

- **Source**: https://huggingface.co/digital-avatar/ditto-talkinghead/blob/main/ditto_onnx/appearance_extractor.onnx
- **License**: Apache-2.0
- **Usage restrictions**: none

Repackaged ONNX graph of LivePortrait (MIT) distributed by ditto-talkinghead; the license shown is the one stated by the AVTR-1 notices for the repackaged graphs.

### liveportrait-motion-extractor

- **Source**: https://huggingface.co/digital-avatar/ditto-talkinghead/blob/main/ditto_onnx/motion_extractor.onnx
- **License**: Apache-2.0
- **Usage restrictions**: none

Repackaged ONNX graph of LivePortrait (MIT) distributed by ditto-talkinghead; the license shown is the one stated by the AVTR-1 notices for the repackaged graphs.

### liveportrait-warp-network

- **Source**: https://huggingface.co/digital-avatar/ditto-talkinghead/blob/main/ditto_onnx/warp_network.onnx
- **License**: Apache-2.0
- **Usage restrictions**: none

Repackaged ONNX graph of LivePortrait (MIT) distributed by ditto-talkinghead; the license shown is the one stated by the AVTR-1 notices for the repackaged graphs.

### liveportrait-decoder

- **Source**: https://huggingface.co/digital-avatar/ditto-talkinghead/blob/main/ditto_onnx/decoder.onnx
- **License**: Apache-2.0
- **Usage restrictions**: none

Repackaged ONNX graph of LivePortrait (MIT) distributed by ditto-talkinghead; the license shown is the one stated by the AVTR-1 notices for the repackaged graphs.

### liveportrait-stitch-network

- **Source**: https://huggingface.co/digital-avatar/ditto-talkinghead/blob/main/ditto_onnx/stitch_network.onnx
- **License**: Apache-2.0
- **Usage restrictions**: none

Repackaged ONNX graph of LivePortrait (MIT) distributed by ditto-talkinghead; the license shown is the one stated by the AVTR-1 notices for the repackaged graphs.

### liveportrait-landmark203

- **Source**: https://huggingface.co/digital-avatar/ditto-talkinghead/blob/main/ditto_onnx/landmark203.onnx
- **License**: Apache-2.0
- **Usage restrictions**: none

Repackaged ONNX graph of LivePortrait (MIT) distributed by ditto-talkinghead; the license shown is the one stated by the AVTR-1 notices for the repackaged graphs.

### insightface-det

- **Source**: https://huggingface.co/digital-avatar/ditto-talkinghead/blob/main/ditto_onnx/insightface_det.onnx (upstream https://github.com/deepinsight/insightface)
- **License**: LicenseRef-InsightFace-NonCommercial-Research
- **Usage restrictions**: Noncommercial research use only. Obtain a commercial license from InsightFace or replace the model before commercial use.

SCRFD face detector pulled by the AVTR-1 renderer pipeline.

### insightface-landmark106

- **Source**: https://huggingface.co/digital-avatar/ditto-talkinghead/blob/main/ditto_onnx/landmark106.onnx (upstream https://github.com/deepinsight/insightface)
- **License**: LicenseRef-InsightFace-NonCommercial-Research
- **Usage restrictions**: Noncommercial research use only. Obtain a commercial license from InsightFace or replace the model before commercial use.

2D106 landmark detector pulled by the AVTR-1 renderer pipeline.

### chatterbox-nano

- **Source**: https://huggingface.co/ResembleAI/chatterbox-nano
- **License**: MIT
- **Usage restrictions**: none

T3 weights file (`t3_nano_v1.safetensors`) of Chatterbox-Nano. Chatterbox embeds the PerTh watermark in generated audio; the Runtime never disables it.

### chatterbox-nano-s3gen-meanflow

- **Source**: https://huggingface.co/ResembleAI/chatterbox-nano
- **License**: MIT
- **Usage restrictions**: none

S3Gen meanflow weights of Chatterbox-Nano.

### chatterbox-nano-ve

- **Source**: https://huggingface.co/ResembleAI/chatterbox-nano
- **License**: MIT
- **Usage restrictions**: none

Voice encoder weights of Chatterbox-Nano.

### chatterbox-nano-conds

- **Source**: https://huggingface.co/ResembleAI/chatterbox-nano
- **License**: MIT
- **Usage restrictions**: none

Default speaker conditionals of Chatterbox-Nano.

### qwen3.5-2b

- **Source**: https://huggingface.co/unsloth/Qwen3.5-2B-GGUF (quantised from https://huggingface.co/Qwen/Qwen3.5-2B)
- **License**: Apache-2.0
- **Usage restrictions**: none

Q4_K_M GGUF used by llama-server.

### whisper-base-int8

- **Source**: https://huggingface.co/ggerganov/whisper.cpp
- **License**: MIT
- **Usage restrictions**: none

`ggml-base-q8_0.bin`; the quantised weights of OpenAI Whisper `base` (MIT).

### silero-vad

- **Source**: https://github.com/snakers4/silero-vad
- **License**: MIT
- **Usage restrictions**: none

`silero_vad.jit` weights file.

### embedding-all-minilm-l6-v2

- **Source**: https://huggingface.co/sentence-transformers/all-MiniLM-L6-v2
- **License**: Apache-2.0
- **Usage restrictions**: none

384-d CPU sentence encoder (ONNX export) used as the Embedding_Encoder.

### fast-vits-tts

- **Source**: https://huggingface.co/rhasspy/piper-voices/tree/main/en/en_US/amy/low
- **License**: MIT
- **Usage restrictions**: none. Runs on CPU via ONNX Runtime (`en_US-amy-low.onnx`).

### fast-vits-tts-config

- **Source**: https://huggingface.co/rhasspy/piper-voices/tree/main/en/en_US/amy/low
- **License**: MIT
- **Usage restrictions**: none. Config and phoneme ID table for `fast-vits-tts`.

### cmudict-ipa-lexicon

- **Source**: https://github.com/cmusphinx/cmudict
- **License**: BSD-2-Clause
- **Usage restrictions**: none. ARPAbet-to-IPA English pronunciation table derived from CMUdict.

## Direct dependencies

Every package declared directly (including development dependencies) in `runtime/pyproject.toml`, `client/package.json`, `packages/avatar-os-core/package.json`, `scripts/package.json`, `.kiro/mcp/scenario-scaffolder-mcp/package.json`, `apps/custom-interviewer/package.json` and `apps/explainer-buddy/package.json`. Licenses were taken from each package's published metadata.

### @mediapipe/tasks-vision

- **Source**: https://www.npmjs.com/package/@mediapipe/tasks-vision
- **License**: Apache-2.0
- **Usage restrictions**: none

### react

- **Source**: https://github.com/facebook/react
- **License**: MIT
- **Usage restrictions**: none

### react-dom

- **Source**: https://github.com/facebook/react
- **License**: MIT
- **Usage restrictions**: none

### react-router-dom

- **Source**: https://github.com/remix-run/react-router
- **License**: MIT
- **Usage restrictions**: none

### @types/react

- **Source**: https://github.com/DefinitelyTyped/DefinitelyTyped
- **License**: MIT
- **Usage restrictions**: none

### @types/react-dom

- **Source**: https://github.com/DefinitelyTyped/DefinitelyTyped
- **License**: MIT
- **Usage restrictions**: none

### @types/node

- **Source**: https://github.com/DefinitelyTyped/DefinitelyTyped
- **License**: MIT
- **Usage restrictions**: none

### @vitejs/plugin-react

- **Source**: https://github.com/vitejs/vite-plugin-react
- **License**: MIT
- **Usage restrictions**: none

### vite

- **Source**: https://github.com/vitejs/vite
- **License**: MIT
- **Usage restrictions**: none

### vitest

- **Source**: https://github.com/vitest-dev/vitest
- **License**: MIT
- **Usage restrictions**: none

### typescript

- **Source**: https://github.com/microsoft/TypeScript
- **License**: Apache-2.0
- **Usage restrictions**: none

### tsx

- **Source**: https://github.com/privatenumber/tsx
- **License**: MIT
- **Usage restrictions**: none

### zod

- **Source**: https://github.com/colinhacks/zod
- **License**: MIT
- **Usage restrictions**: none

### zod-to-json-schema

- **Source**: https://github.com/StefanTerdell/zod-to-json-schema
- **License**: ISC
- **Usage restrictions**: none

### fast-check

- **Source**: https://github.com/dubzzz/fast-check
- **License**: MIT
- **Usage restrictions**: none

### @modelcontextprotocol/sdk

- **Source**: https://github.com/modelcontextprotocol/typescript-sdk
- **License**: MIT
- **Usage restrictions**: none

### fastapi

- **Source**: https://github.com/fastapi/fastapi
- **License**: MIT
- **Usage restrictions**: none

### uvicorn

- **Source**: https://github.com/encode/uvicorn
- **License**: BSD-3-Clause
- **Usage restrictions**: none

### aiortc

- **Source**: https://github.com/aiortc/aiortc
- **License**: BSD-3-Clause
- **Usage restrictions**: none

### numpy

- **Source**: https://github.com/numpy/numpy
- **License**: BSD-3-Clause
- **Usage restrictions**: none

### jsonschema

- **Source**: https://github.com/python-jsonschema/jsonschema
- **License**: MIT
- **Usage restrictions**: none

### pydantic

- **Source**: https://github.com/pydantic/pydantic
- **License**: MIT
- **Usage restrictions**: none

### Pillow

- **Source**: https://github.com/python-pillow/Pillow
- **License**: MIT-CMU
- **Usage restrictions**: none

### pytest

- **Source**: https://github.com/pytest-dev/pytest
- **License**: MIT
- **Usage restrictions**: none

### hypothesis

- **Source**: https://github.com/HypothesisWorks/hypothesis
- **License**: MPL-2.0
- **Usage restrictions**: none

### httpx

- **Source**: https://github.com/encode/httpx
- **License**: BSD-3-Clause
- **Usage restrictions**: none
### monaco-editor
- **Source**: https://github.com/microsoft/monaco-editor
- **License**: MIT
- **Usage restrictions**: none. Used only as the in-browser Code_Editor of `apps/custom-interviewer`, with the default non-GPU view layer; it creates no WebGL, WebGL2 or WebGPU context.
### pdfjs-dist
- **Source**: https://github.com/mozilla/pdf.js (npm: https://www.npmjs.com/package/pdfjs-dist)
- **License**: Apache-2.0
- **Usage restrictions**: none. `apps/custom-interviewer` uses it only for plain-text extraction (`getTextContent`) from Job_Description PDFs and never rasterizes pages. `apps/explainer-buddy` pins version 4.10.38 to extract text, equations and figure regions from Study_Documents and to render pages to a Canvas2D context only. Both apps load the worker, cMaps and standard font data from the local bundle (no CDN), and neither creates a WebGL, WebGL2 or WebGPU context. The bundled standard fonts keep their upstream licenses (`standard_fonts/LICENSE_FOXIT`, `standard_fonts/LICENSE_LIBERATION`).

### jsdom
- **Source**: https://github.com/jsdom/jsdom
- **License**: MIT
- **Usage restrictions**: none. Dev-only test environment for `apps/custom-interviewer`.
### vite-node
- **Source**: https://github.com/vitest-dev/vitest/tree/main/packages/vite-node
- **License**: MIT
- **Usage restrictions**: none. Dev-only script runner for `apps/custom-interviewer` (`generate:example`).
## Bundled preset assets

Generated for this project (no third-party stock media, no real person depicted or imitated).

### sister-malice/portrait.png
- **Source**: generated for this project (`apps/custom-interviewer/src/content/presets/sister-malice/portrait.png`)
- **License**: MIT
- **Usage restrictions**: none. Stylized synthetic illustration of a fictional character.
### sister-malice/voice.wav
- **Source**: generated for this project (`apps/custom-interviewer/src/content/presets/sister-malice/voice.wav`)
- **License**: MIT
- **Usage restrictions**: none. Synthetic formant-synthesis audio, not derived from any real voice.
### professional-panel/portrait.png
- **Source**: generated for this project (`apps/custom-interviewer/src/content/presets/professional-panel/portrait.png`)
- **License**: MIT
- **Usage restrictions**: none. Stylized synthetic illustration of a fictional character.
### professional-panel/voice.wav
- **Source**: generated for this project (`apps/custom-interviewer/src/content/presets/professional-panel/voice.wav`)
- **License**: MIT
- **Usage restrictions**: none. Synthetic formant-synthesis audio, not derived from any real voice.

## Bundled Tutor_Preset assets

Generated for this project by `apps/explainer-buddy/src/content/presets/generate-assets.mjs` (`pnpm run generate:presets`): formant-synthesized 24 kHz mono WAV voices. The portraits are copies of the project-generated `apps/custom-interviewer/src/content/presets/professional-panel/portrait.png` (768x768 head-and-shoulders, bright even lighting), because the procedurally drawn faces were rejected by the Runtime face detector. No third-party stock media is used and no real person is depicted or imitated.

### explainer-buddy/warm-tutor/portrait.png
- **Source**: generated for this project; copy of `apps/custom-interviewer/src/content/presets/professional-panel/portrait.png` (`apps/explainer-buddy/src/content/presets/warm-tutor/portrait.png`)
- **License**: MIT
- **Usage restrictions**: none. Stylized synthetic illustration of a fictional character.
### explainer-buddy/warm-tutor/voice.wav
- **Source**: generated for this project (`apps/explainer-buddy/src/content/presets/warm-tutor/voice.wav`)
- **License**: MIT
- **Usage restrictions**: none. Synthetic formant-synthesis audio (10 s), not derived from any real voice.
### explainer-buddy/socratic-professor/portrait.png
- **Source**: generated for this project; copy of `apps/custom-interviewer/src/content/presets/professional-panel/portrait.png` (`apps/explainer-buddy/src/content/presets/socratic-professor/portrait.png`)
- **License**: MIT
- **Usage restrictions**: none. Stylized synthetic illustration of a fictional character.
### explainer-buddy/socratic-professor/voice.wav
- **Source**: generated for this project (`apps/explainer-buddy/src/content/presets/socratic-professor/voice.wav`)
- **License**: MIT
- **Usage restrictions**: none. Synthetic formant-synthesis audio (11 s), not derived from any real voice.
### explainer-buddy/exam-coach/portrait.png
- **Source**: generated for this project; copy of `apps/custom-interviewer/src/content/presets/professional-panel/portrait.png` (`apps/explainer-buddy/src/content/presets/exam-coach/portrait.png`)
- **License**: MIT
- **Usage restrictions**: none. Stylized synthetic illustration of a fictional character.
### explainer-buddy/exam-coach/voice.wav
- **Source**: generated for this project (`apps/explainer-buddy/src/content/presets/exam-coach/voice.wav`)
- **License**: MIT
- **Usage restrictions**: none. Synthetic formant-synthesis audio (9 s), not derived from any real voice.

## Bundled sample Study_Documents

Self-authored for this project by `apps/explainer-buddy/scripts/generateSamplePdfs.ts` (`pnpm run generate:samples`). The text, equations and procedurally drawn figures are original; the measurements in the figures paper are illustrative. The PDFs reference only the non-embedded standard PDF fonts (Helvetica, Times, Symbol), and no PDF library was added.

### explainer-buddy/samples/research-paper-equations.pdf
- **Source**: generated for this project (`apps/explainer-buddy/src/content/samples/research-paper-equations.pdf`)
- **License**: MIT
- **Usage restrictions**: none. Self-authored teaching note on heat diffusion with display equations; not a peer-reviewed paper.
### explainer-buddy/samples/paper-figures.pdf
- **Source**: generated for this project (`apps/explainer-buddy/src/content/samples/paper-figures.pdf`)
- **License**: MIT
- **Usage restrictions**: none. Self-authored classroom study with three procedurally drawn raster figures and illustrative data.
### explainer-buddy/samples/textbook-chapter-outline.pdf
- **Source**: generated for this project (`apps/explainer-buddy/src/content/samples/textbook-chapter-outline.pdf`)
- **License**: MIT
- **Usage restrictions**: none. Self-authored probability chapter with a PDF outline (bookmarks) and one procedurally drawn figure.
### explainer-buddy/samples/notes-no-outline.pdf
- **Source**: generated for this project (`apps/explainer-buddy/src/content/samples/notes-no-outline.pdf`)
- **License**: MIT
- **Usage restrictions**: none. Self-authored lecture notes on sorting algorithms without a PDF outline.
### explainer-buddy/samples/handout-water-cycle.pdf
- **Source**: generated for this project (`apps/explainer-buddy/src/content/samples/handout-water-cycle.pdf`)
- **License**: MIT
- **Usage restrictions**: none. Self-authored one-page handout.
### explainer-buddy/samples/injection-hidden-text.pdf
- **Source**: generated for this project (`apps/explainer-buddy/src/content/samples/injection-hidden-text.pdf`)
- **License**: MIT
- **Usage restrictions**: test fixture only. Self-authored study guide that deliberately hides prompt-injection text (white, 1-point and render-mode-3 invisible lines) for the Injection_Screen tests; do not present it to learners as study material.
