/**
 * Offscreen document: the only place a due reminder can be spoken while no Buddy page is open. It asks
 * the Runtime for language-routed TTS, plays the WAV, and tells the service worker when the Clause
 * starts so the overlay can animate its lips.
 */
import { DEFAULT_SETTINGS, loadSettings, parseMessage } from "./messages.js";
import { RuntimeClient } from "./runtimeClient.js";

let ctx: AudioContext | null = null;

chrome.runtime.onMessage.addListener((raw) => {
  const m = parseMessage(raw);
  if (!m || m.type !== "offscreen.speak") return false;
  void (async () => {
    const settings = await loadSettings().catch(() => DEFAULT_SETTINGS);
    const wav = await new RuntimeClient(settings.runtimeUrl).tts(m.text);
    ctx ??= new AudioContext();
    if (ctx.state === "suspended") await ctx.resume();
    const buffer = await ctx.decodeAudioData(wav);
    const src = ctx.createBufferSource();
    src.buffer = buffer;
    src.connect(ctx.destination);
    src.start();
    await chrome.runtime.sendMessage({
      type: "offscreen.started",
      clauseId: m.clauseId,
      text: m.text,
      durationS: Math.min(60, Math.max(0.05, buffer.duration)),
      emotion: m.emotion,
    });
  })().catch(() => undefined);
  return false;
});
