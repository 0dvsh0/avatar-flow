<p align="center">
  <img src="docs/media/banner.svg" alt="Avatar Flow - One free starter kit. Two talking apps." width="100%" />
</p>

<p align="center">
  <strong>Kiroween 2026 · Skeleton Crew</strong> ·
  <strong>0 MiB Backend VRAM</strong> ·
  <strong>100% Local Open Weights</strong> ·
  <a href="LICENSE">MIT License</a>
</p>

**Avatar Flow** is one free starter kit with two talking apps. It runs on your own laptop: raw WebGL2 GLSL fragment shaders for the face, a CPU-only Python voice kernel (Silero VAD + whisper.cpp + Qwen3.5 + Kokoro-82M / Chatterbox), and a deterministic TypeScript FSM. Nothing leaves your computer.

---

## Featured Applications

<table>
  <tr>
    <th width="50%">App 1 · Valak Living Portrait Interviewer</th>
    <th width="50%">App 2 · BrowserBuddy Chrome Extension (MV3)</th>
  </tr>
  <tr>
    <td>
      Practice job interviews out loud. A monochrome analog-horror GLSL relief portrait with full-duplex WebRTC audio and HorrorDSP processing, live MediaPipe gaze tracking, `<80 ms` barge-in, and a Rubric &amp; Latency drawer.
      <br /><br />
      <img src="docs/media/valak-demo.gif" alt="Valak Living Portrait AI Interviewer Demo" width="100%" />
    </td>
    <td>
      A helper that floats on any website. A sculpted GLSL clay mouth with voice reminders, snooze and deterministic timezone math, cross-site memory recall, and countdown timers with a comic chime.
      <br /><br />
      <img src="docs/media/browser-buddy-demo.gif" alt="BrowserBuddy Chrome Extension Demo" width="100%" />
    </td>
  </tr>
</table>

---

## What can I build with this?

A free starter kit for making **talking helpers** that run on your own laptop. Nothing leaves your computer.

- **Practice job interviews out loud** — App 1 compiles a job description into behavioural stages and runs a spoken interview.
- **Set reminders and timers by voice** — App 2 handles alarms, snooze, timezone conversion and live countdowns.
- **Talk in English, Spanish, Hindi or Japanese** — clause-level streaming with deterministic, Zod-validated tool routing.

Both apps share [`packages/avatar-os-core`](packages/avatar-os-core) (turn envelope, FSM, barge-in, memory) and [`packages/avatar-gl`](packages/avatar-gl) (raw WebGL2 GLSL relief &amp; clay shaders).

---

## How Kiro helped us build it

| Rule | Kiro feature | What it gave us |
| --- | --- | --- |
| **Rules** | `.kiro/steering/` | We wrote our house rules once. Kiro followed them on every edit: raw WebGL2 shaders, no heavy 3D libraries, 0 MiB backend VRAM. |
| **Checks** | `.kiro/hooks/` | Each time we saved a file, Kiro ran our tests by itself: spec/FSM verification plus fast-check and Hypothesis properties. |
| **Tools** | `.kiro/mcp/scenario-scaffolder-mcp/` | Our own tool turns a job post into an interview, with Zod-validated scenarios. |
| **Plans** | `.kiro/specs/` | We described each app in plain words. Kiro built both on one shared base. |

---

## Try it yourself

It's free, and it runs on your own laptop: **[github.com/0dvsh0/avatar-flow](https://github.com/0dvsh0/avatar-flow)**

### 1. Automated install

Windows (`PowerShell` / `cmd`):

```bat
.\setup.bat
```

macOS / Linux:

```bash
chmod +x setup.sh && ./setup.sh
```

The setup script installs workspace dependencies with `pnpm install`, builds the unpacked BrowserBuddy extension (`apps/browser-buddy/dist/`), provisions local open-source model weights, and runs compliance checks.

### 2. Run locally

```bash
pnpm dev
```

- **App 1 — Valak:** open `http://127.0.0.1:5173/`, grant camera/mic access, pick a role, click **Begin Interview**.
- **App 2 — BrowserBuddy:** open `chrome://extensions`, enable **Developer mode**, click **Load unpacked**, select `apps/browser-buddy/dist/`. Click the floating clay mouth (or press `Alt+B`) on any webpage.

---

## Skeleton architecture

```text
avatar-flow/
├── .kiro/                       # Steering, Agent Hooks, Scaffolder MCP & Specs
├── packages/
│   ├── avatar-os-core/          # Turn envelope, deterministic FSM, barge-in, memory
│   └── avatar-gl/               # Pure WebGL2 GLSL shader faces & lip-sync
├── apps/
│   ├── exorcism-interview/      # App 1: Valak interviewer
│   ├── browser-buddy/           # App 2: BrowserBuddy MV3 extension
│   └── core-demo/               # Minimal skeleton reference shell
├── client/                      # React + Vite host & MediaPipe gaze sensor
├── runtime/                     # FastAPI CPU voice kernel (VAD, ASR, LLM, TTS, memory)
└── scripts/                     # Dev orchestrator, spec/FSM verifier, checks
```

---

## Verification

```bash
# Spec, FSM, TypeScript and property tests across all workspaces
node scripts/verify-specs-and-fsm.mjs

# Strict workspace TypeScript checks
pnpm -r --if-present typecheck

# Python CPU voice kernel and multilingual tests
runtime\.venv\Scripts\python.exe -m pytest -q
```
