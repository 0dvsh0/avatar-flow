<p align="center">
  <img src="docs/media/banner.svg" alt="Avatar Flow — One Local Conversational Avatar Skeleton" width="100%" />
</p>

<p align="center">
  <strong>Kiroween 2026 · Skeleton Crew Category</strong> ·
  <a href="LICENSE">MIT License</a> ·
  <strong>0 MiB Backend VRAM</strong> ·
  <strong>100% Local Open Weights</strong>
</p>

**Avatar Flow** is a starter-friendly, local-first conversational avatar skeleton built on raw WebGL2 GLSL fragment shaders, a CPU-only Python voice kernel (`Silero VAD` + `whisper.cpp` + `Qwen3.5` + `Kokoro-82M / Chatterbox`), and a deterministic TypeScript finite-state machine. Clone one shared core and ship radically different voice-native interfaces—from an analog-horror AI job interviewer to an everyday floating browser buddy Chrome extension.

---

## Featured Applications

<table>
  <tr>
    <th width="50%">App 1 · Valak Living Portrait Interviewer</th>
    <th width="50%">App 2 · BrowserBuddy Chrome Extension (MV3)</th>
  </tr>
  <tr>
    <td>
      Monochrome analog-horror GLSL relief portrait for practicing modern AI interview rounds: JD-compiled behavioural stages, full-duplex WebRTC audio + HorrorDSP processing, live client MediaPipe gaze tracking, `<80 ms` barge-in, and a live Rubric & Latency telemetry drawer.
      <br /><br />
      <img src="docs/media/valak-demo.gif" alt="Valak Living Portrait AI Interviewer Demo" width="100%" />
    </td>
    <td>
      Disembodied sculpted GLSL clay mouth floating on top of any live website (`arxiv.org`, Wikipedia, X/Twitter): persistent reminders & snooze follow-ups, cross-site semantic memory recall (`/memory/episodic/*`), deterministic timezone math, and live countdown timers with comic chime alerts.
      <br /><br />
      <img src="docs/media/browser-buddy-demo.gif" alt="BrowserBuddy Chrome Extension Demo" width="100%" />
    </td>
  </tr>
</table>

---

## What You Get

- **Two Radically Different Apps on One Skeleton**: [`packages/avatar-os-core`](packages/avatar-os-core) (TurnEnvelope, FSM, barge-in, memory) + [`packages/avatar-gl`](packages/avatar-gl) (raw WebGL2 GLSL relief & clay shader faces) power both [`apps/exorcism-interview`](apps/exorcism-interview) and [`apps/browser-buddy`](apps/browser-buddy).
- **Zero Backend GPU Memory**: Every server-side model (Silero VAD, `whisper.cpp`, `Qwen3.5` GGUF via `llama-server`, `Kokoro-82M` ONNX, `Chatterbox`, `all-MiniLM-L6-v2`) executes cleanly on CPU—reporting `0 MiB` runtime VRAM.
- **Multilingual & Deterministic**: Clause-level streaming across English (`en`), Spanish (`es`), Hindi/Hinglish (`hi`), and Japanese (`ja`) with deterministic Zod-validated tool routing in BrowserBuddy (`reminder.*`, `timer.*`, `time.convert`, `memory.*`).
- **Open-Source Ready with Committed `.kiro/` Workflows**: Steering rules, file-save Agent Hooks, Scaffolder MCP tools, and multi-app Kiro Specs are committed directly in the repo.

---

## How We Used Kiro

| Kiro Pillar | Committed Artifacts | Engineering Payoff |
| --- | --- | --- |
| **Steering Docs** | [`.kiro/steering/`](.kiro/steering) (`open-source-no-heavy-3d.md`, `vram-isolation-rules.md`, `skeleton-plugin-contracts.md`, `deterministic-tool-routing.md`, `latency-and-clause-streaming.md`) | Enforces raw WebGL2 shaders, bans Three.js/Unity/Blender assets, locks 0 MiB backend VRAM, and keeps app boundaries strict across edits. |
| **Agent Hooks** | [`.kiro/hooks/`](.kiro/hooks) (`verify-specs-and-fsm.hook.json`, `glsl-uniform-and-bargein-properties.json`, `buddy-scheduler-and-sanitizer-properties.json`, `runtime-multilingual-properties.json`) | Auto-runs spec/FSM verification and property-based test suites (`fast-check` + `Hypothesis`) on file changes and saves. |
| **Scaffolder MCP** | [`.kiro/mcp/scenario-scaffolder-mcp/`](.kiro/mcp/scenario-scaffolder-mcp) + [`mcp.json`](mcp.json) | Exposes `scaffold_exorcism_interview` and `scaffold_buddy_profile` to compile job descriptions or study domains into Zod-validated JSON scenarios. |
| **Specs** | [`.kiro/specs/`](.kiro/specs) (`core-runtime`, `core-glsl-multilingual`, `app1-interrogator`, `app2-browser-buddy`) | Requirements, design contracts, and task checklists that generate two completely opposite applications on one skeleton. |

---

## Instant Setup

### 1. Automated Install & Provisioning

**Windows (`PowerShell` / `cmd`):**

```bat
.\setup.bat
```

**macOS / Linux:**

```bash
chmod +x setup.sh && ./setup.sh
```

The setup script installs workspace dependencies via `pnpm install`, builds the unpacked BrowserBuddy Chrome Extension (`apps/browser-buddy/dist/`), verifies local open-source model weights (`scripts/provision-models.ts`), and runs compliance checks (`scripts/compliance-check.ts`).

### 2. Run Locally

```bash
pnpm dev
```

- **App 1 — Valak Living Portrait Interviewer**: Open `http://127.0.0.1:5173/` in Chrome, grant camera/mic permissions, pick a role template, and click **Begin Interview**.
- **App 2 — BrowserBuddy Chrome Extension**: Open `chrome://extensions`, enable **Developer mode**, click **Load unpacked**, and select `apps/browser-buddy/dist/`. Click the floating clay mouth (or press `Alt+B`) on any webpage.

---

## Skeleton Architecture

```text
avatar-flow/
├── .kiro/                       # Committed Steering, Agent Hooks, Scaffolder MCP & Specs
├── packages/
│   ├── avatar-os-core/          # TurnEnvelope, deterministic FSM, barge-in & memory contracts
│   └── avatar-gl/               # Pure WebGL2 GLSL shader faces & lip-sync morph drivers
├── apps/
│   ├── exorcism-interview/      # App 1: Role templates, JD scenario compiler & interview lifecycle
│   ├── browser-buddy/           # App 2: MV3 Chrome Extension, offline intent router, alarms & comic UI
│   └── core-demo/               # Minimal skeleton reference shell
├── client/                      # React + Vite frontend host & MediaPipe gaze sensor worker
├── runtime/                     # FastAPI CPU voice kernel (Silero VAD, whisper.cpp, llama-server, Kokoro/Chatterbox, SQLite+vec memory)
└── scripts/                     # Dev orchestrator, spec/FSM verifier, model provisioner & compliance checks
```

---

## Verification & Automated Tests

```bash
# 1. Spec, FSM, TypeScript & property test verification across all workspaces
node scripts/verify-specs-and-fsm.mjs

# 2. Strict workspace TypeScript checks
pnpm -r --if-present typecheck

# 3. Python CPU voice kernel & multilingual property tests
runtime\.venv\Scripts\python.exe -m pytest -q
```

---

## Impact

Avatar Flow turns expensive proprietary GPU talking-head stacks into a portable, privacy-first starter kit: **career prep candidates** get realistic spoken AI interview practice on consumer laptops, **ADHD & busy knowledge workers** get hands-free cross-site memory and reminders inside their browser, and **multilingual users** interact naturally in English, Spanish, Hindi/Hinglish, or Japanese.
