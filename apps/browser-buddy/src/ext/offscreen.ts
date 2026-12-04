/**
 * Offscreen audio & mic host (MV3): runs both USER_MEDIA VAD + AudioWorklet capture and
 * AUDIO_PLAYBACK Kokoro TTS / comic timer chime outside page CSP limits.
 */
import { DEFAULT_SETTINGS, loadSettings, parseMessage, type Message } from "./messages.js";
import { startMic, type MicHandle } from "./mic.js";
import { RuntimeClient } from "./runtimeClient.js";
import { connectToonVoice, playBloop, toonDuration } from "../ui/toonVoice.js";

let playCtx: AudioContext | null = null;
let analyser: AnalyserNode | null = null;
let currentSource: AudioBufferSourceNode | null = null;
let energyTimer: ReturnType<typeof setInterval> | null = null;
let speakGen = 0;
let mic: MicHandle | null = null;

function ensurePlayCtx(): { ctx: AudioContext; analyser: AnalyserNode } {
  if (!playCtx) {
    playCtx = new AudioContext();
    analyser = playCtx.createAnalyser();
    analyser.fftSize = 256;
    analyser.connect(playCtx.destination);
  }
  return { ctx: playCtx, analyser: analyser! };
}

function stopPlayback(): void {
  speakGen++;
  if (currentSource) {
    try {
      currentSource.stop();
    } catch {
      /* ignore */
    }
    currentSource = null;
  }
  if (energyTimer) {
    clearInterval(energyTimer);
    energyTimer = null;
  }
  void chrome.runtime.sendMessage({ type: "offscreen.energy", value: 0 } satisfies Message).catch(() => undefined);
}

function playComicDing(): void {
  const { ctx } = ensurePlayCtx();
  if (ctx.state === "suspended") void ctx.resume();
  const now = ctx.currentTime;
  const osc = ctx.createOscillator();
  const gain = ctx.createGain();
  osc.type = "triangle";
  osc.frequency.setValueAtTime(587.33, now);
  osc.frequency.exponentialRampToValueAtTime(880, now + 0.08);
  osc.frequency.exponentialRampToValueAtTime(1174.66, now + 0.16);
  gain.gain.setValueAtTime(0.001, now);
  gain.gain.linearRampToValueAtTime(0.22, now + 0.02);
  gain.gain.exponentialRampToValueAtTime(0.001, now + 0.34);
  osc.connect(gain);
  gain.connect(ctx.destination);
  osc.start(now);
  osc.stop(now + 0.36);
}

function startEnergyLoop(): void {
  if (energyTimer || !analyser) return;
  const buf = new Float32Array(analyser.fftSize);
  const a = analyser;
  energyTimer = setInterval(() => {
    a.getFloatTimeDomainData(buf);
    let s = 0;
    for (const x of buf) s += x * x;
    const val = Math.min(1, Math.sqrt(s / buf.length) * 6.5);
    void chrome.runtime.sendMessage({ type: "offscreen.energy", value: val } satisfies Message).catch(() => undefined);
  }, 40);
}

async function beginMic(): Promise<void> {
  if (mic) {
    await chrome.runtime.sendMessage({ type: "offscreen.mic.started" } satisfies Message).catch(() => undefined);
    return;
  }
  try {
    mic = await startMic(
      (e) => {
        if (e.type === "speech_start") {
          stopPlayback();
          void chrome.runtime.sendMessage({ type: "offscreen.vad.start" } satisfies Message).catch(() => undefined);
        } else if (e.type === "speech_end") {
          void (async () => {
            const settings = await loadSettings().catch(() => DEFAULT_SETTINGS);
            const r = await new RuntimeClient(settings.runtimeUrl).asr(e.pcm);
            const clean = r.text.trim();
            if (clean) {
              await chrome.runtime.sendMessage({ type: "offscreen.transcript", text: clean.slice(0, 600) } satisfies Message);
            }
          })().catch((err) => {
            const msg = err instanceof Error ? err.message : "ASR failed";
            void chrome.runtime.sendMessage({ type: "offscreen.error", reason: msg.slice(0, 120) } satisfies Message).catch(() => undefined);
          });
        }
      },
      () => undefined,
    );
    await chrome.runtime.sendMessage({ type: "offscreen.mic.started" } satisfies Message).catch(() => undefined);
  } catch {
    mic = null;
    await chrome.runtime.sendMessage({ type: "offscreen.mic.denied" } satisfies Message).catch(() => undefined);
  }
}

function endMic(): void {
  mic?.stop();
  mic = null;
}

chrome.runtime.onMessage.addListener((raw) => {
  const m = parseMessage(raw);
  if (!m) return false;
  if (m.type === "offscreen.mic.start") {
    void beginMic();
  } else if (m.type === "offscreen.mic.stop") {
    endMic();
  } else if (m.type === "offscreen.stop") {
    stopPlayback();
  } else if (m.type === "offscreen.speak") {
    const gen = ++speakGen;
    void (async () => {
      if (m.chime) playComicDing();
      const settings = await loadSettings().catch(() => DEFAULT_SETTINGS);
      const wav = await new RuntimeClient(settings.runtimeUrl).tts(m.text);
      if (gen !== speakGen) return;
      const { ctx, analyser: outAnalyser } = ensurePlayCtx();
      if (ctx.state === "suspended") await ctx.resume();
      const buffer = await ctx.decodeAudioData(wav.slice(0));
      if (gen !== speakGen) return;
      if (currentSource) {
        try {
          currentSource.stop();
        } catch {
          /* ignore */
        }
      }
      const src = ctx.createBufferSource();
      src.buffer = buffer;
      connectToonVoice(ctx, src, outAnalyser);
      if (!m.chime) playBloop(ctx, outAnalyser);
      currentSource = src;
      src.onended = () => {
        if (currentSource === src) currentSource = null;
        if (energyTimer) {
          clearInterval(energyTimer);
          energyTimer = null;
        }
        void chrome.runtime.sendMessage({ type: "offscreen.energy", value: 0 } satisfies Message).catch(() => undefined);
      };
      src.start();
      startEnergyLoop();
      await chrome.runtime.sendMessage({
        type: "offscreen.started",
        clauseId: m.clauseId,
        text: m.text,
        durationS: Math.min(60, Math.max(0.05, toonDuration(buffer))),
        emotion: m.emotion,
        ...(m.actionLink ? { actionLink: m.actionLink } : {}),
      } satisfies Message);
    })().catch((err) => {
      const msg = err instanceof Error ? err.message : "TTS failed";
      void chrome.runtime.sendMessage({ type: "offscreen.error", reason: msg.slice(0, 120) } satisfies Message).catch(() => undefined);
    });
  }
  return false;
});
