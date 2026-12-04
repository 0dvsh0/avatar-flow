# Third-Party Notices

Avatar Flow itself is MIT licensed (see `LICENSE`). This file lists upstream models and dependencies.

## Entry format

Each entry is a level-3 heading with the name, followed by these four fields:

- **Name**: the upstream project or model name (the heading text).
- **Source**: the source URL.
- **License**: an SPDX identifier, or a `LicenseRef-` identifier when no SPDX identifier exists.
- **Usage restrictions**: the restrictions that apply, or `none`.

## Models and runtime components

### Chatterbox-Nano

- **Source**: https://huggingface.co/ResembleAI/chatterbox-nano
- **License**: MIT
- **Usage restrictions**: none

### Chatterbox Multilingual

- **Source**: https://huggingface.co/ResembleAI/chatterbox
- **License**: MIT
- **Usage restrictions**: none. Embeds the PerTh watermark in generated audio.

### Kokoro-82M

- **Source**: https://huggingface.co/hexgrad/Kokoro-82M
- **License**: Apache-2.0
- **Usage restrictions**: none

### kokoro-onnx

- **Source**: https://github.com/thewh1teagle/kokoro-onnx
- **License**: MIT
- **Usage restrictions**: none

### Qwen3-TTS-0.6B

- **Source**: https://huggingface.co/Qwen/Qwen3-TTS-0.6B
- **License**: Apache-2.0
- **Usage restrictions**: none. An optional engine slot; no weights are shipped or provisioned.

### Qwen3.5-2B

- **Source**: https://huggingface.co/Qwen/Qwen3.5-2B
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

### qwen3.5-4b

- **Source**: https://huggingface.co/unsloth/Qwen3.5-4B-GGUF (quantised from https://huggingface.co/Qwen/Qwen3.5-4B)
- **License**: Apache-2.0
- **Usage restrictions**: none

Q4_K_M GGUF used by llama-server on Vulkan / CPU.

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

### chatterbox-multilingual-t3

- **Source**: https://huggingface.co/ResembleAI/chatterbox/blob/main/t3_mtl23ls_v2.safetensors
- **License**: MIT
- **Usage restrictions**: none

### chatterbox-multilingual-s3gen

- **Source**: https://huggingface.co/ResembleAI/chatterbox/blob/main/s3gen.pt
- **License**: MIT
- **Usage restrictions**: none

### chatterbox-multilingual-ve

- **Source**: https://huggingface.co/ResembleAI/chatterbox/blob/main/ve.pt
- **License**: MIT
- **Usage restrictions**: none

### chatterbox-multilingual-tokenizer

- **Source**: https://huggingface.co/ResembleAI/chatterbox/blob/main/grapheme_mtl_merged_expanded_v1.json
- **License**: MIT
- **Usage restrictions**: none

### chatterbox-multilingual-conds

- **Source**: https://huggingface.co/ResembleAI/chatterbox/blob/main/conds.pt
- **License**: MIT
- **Usage restrictions**: none

### kokoro-82m

- **Source**: https://github.com/thewh1teagle/kokoro-onnx/releases/tag/model-files-v1.0
- **License**: Apache-2.0
- **Usage restrictions**: none

### kokoro-82m-fp32

- **Source**: https://github.com/thewh1teagle/kokoro-onnx/releases/tag/model-files-v1.0
- **License**: Apache-2.0
- **Usage restrictions**: none

### kokoro-82m-voices

- **Source**: https://github.com/thewh1teagle/kokoro-onnx/releases/tag/model-files-v1.0
- **License**: Apache-2.0
- **Usage restrictions**: none

### whisper-small-multilingual

- **Source**: https://huggingface.co/ggerganov/whisper.cpp/blob/main/ggml-small-q8_0.bin
- **License**: MIT
- **Usage restrictions**: none

## Direct dependencies

Every package declared directly (including development dependencies) in `runtime/pyproject.toml`, `client/package.json`, `packages/avatar-os-core/package.json`, `scripts/package.json`, `.kiro/mcp/scenario-scaffolder-mcp/package.json`, `apps/exorcism-interview/package.json` and `apps/browser-buddy/package.json`. Licenses were taken from each package's published metadata.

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
- **Usage restrictions**: none. Used only as the in-browser Code_Editor of `apps/exorcism-interview`, with the default non-GPU view layer; it creates no WebGL, WebGL2 or WebGPU context.

### pdfjs-dist
- **Source**: https://github.com/mozilla/pdf.js (npm: https://www.npmjs.com/package/pdfjs-dist)
- **License**: Apache-2.0
- **Usage restrictions**: none. `apps/exorcism-interview` uses it only for plain-text extraction (`getTextContent`) from Job_Description PDFs and never rasterizes pages. The Scaffolder_MCP pins version 4.10.38 to extract text, equations and figure regions for the `extract_pdf_study_graph` tool (Node only). Both apps load the worker, cMaps and standard font data from the local bundle (no CDN), and neither creates a WebGL, WebGL2 or WebGPU context. The bundled standard fonts keep their upstream licenses (`standard_fonts/LICENSE_FOXIT`, `standard_fonts/LICENSE_LIBERATION`).

### jsdom
- **Source**: https://github.com/jsdom/jsdom
- **License**: MIT
- **Usage restrictions**: none. Dev-only test environment for `apps/exorcism-interview`.

### vite-node
- **Source**: https://github.com/vitest-dev/vitest/tree/main/packages/vite-node
- **License**: MIT
- **Usage restrictions**: none. Dev-only script runner for `apps/exorcism-interview` (`generate:example`).

### @mozilla/readability

- **Source**: https://github.com/mozilla/readability
- **License**: Apache-2.0
- **Usage restrictions**: none. Extracts the readable article from a cloned page DOM in the BrowserBuddy content script.

### @types/chrome

- **Source**: https://github.com/DefinitelyTyped/DefinitelyTyped
- **License**: MIT
- **Usage restrictions**: none. Type declarations only.

### esbuild

- **Source**: https://github.com/evanw/esbuild
- **License**: MIT
- **Usage restrictions**: none. Bundles the BrowserBuddy extension at build time.

## Bundled preset assets

Generated for this project (no third-party stock media, no real person depicted or imitated).

### sister-malice/portrait.png
- **Source**: generated for this project (`apps/exorcism-interview/src/content/presets/sister-malice/portrait.png`)
- **License**: MIT
- **Usage restrictions**: none. Stylized synthetic illustration of a fictional character.

### sister-malice/voice.wav
- **Source**: generated for this project (`apps/exorcism-interview/src/content/presets/sister-malice/voice.wav`)
- **License**: MIT
- **Usage restrictions**: none. Synthetic formant-synthesis audio, not derived from any real voice.

### professional-panel/portrait.png
- **Source**: generated for this project (`apps/exorcism-interview/src/content/presets/professional-panel/portrait.png`)
- **License**: MIT
- **Usage restrictions**: none. Stylized synthetic illustration of a fictional character.

### professional-panel/voice.wav
- **Source**: generated for this project (`apps/exorcism-interview/src/content/presets/professional-panel/voice.wav`)
- **License**: MIT
- **Usage restrictions**: none. Synthetic formant-synthesis audio, not derived from any real voice.
