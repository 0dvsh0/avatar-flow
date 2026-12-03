/**
 * Side panel: the Buddy's voice loop and conversation log.
 *
 * mic -> UtteranceDetector -> Runtime ASR (whisper.cpp, language auto) -> BuddyBrain (core FSM +
 * deterministic router + tools) -> Runtime TTS -> Speaker (AudioContext clock) -> Avatar_Engine
 * visemes, mirrored to the page overlay. Speaking over the Buddy is a Barge_In: audio, visemes and the
 * overlay flush in the same tick.
 */
import { AvatarEngine } from "@avatar-flow/core";
import { mountAvatar } from "@avatar-flow/avatar-gl";
import { BuddyBrain } from "../brain.js";
import { chromeStore, ReminderScheduler, ReminderStore } from "../tools/reminders.js";
import type { PageDump } from "../tools/scrape.js";
import { SPIRIT_FACE } from "../ui/spirit.js";
import { loadSettings, parseMessage, type Message } from "./messages.js";
import { startMic, type MicHandle } from "./mic.js";
import { RuntimeClient } from "./runtimeClient.js";
import { Speaker } from "./speaker.js";

const $ = <T extends HTMLElement>(id: string): T => document.getElementById(id) as T;
const log = $("log");
const status = $("status");
const micBtn = $<HTMLButtonElement>("mic");
const canvas = $<HTMLCanvasElement>("spirit");
const form = $<HTMLFormElement>("typed");
const input = $<HTMLInputElement>("text");

function addLine(who: "you" | "buddy" | "system", text: string): void {
  const li = document.createElement("li");
  li.className = who;
  li.textContent = text; // textContent only: never innerHTML with page or model text
  log.appendChild(li);
  li.scrollIntoView({ block: "end" });
}

async function activeTab(): Promise<chrome.tabs.Tab | null> {
  const [tab] = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
  return tab ?? null;
}

async function send(m: Message): Promise<void> {
  const tab = await activeTab();
  if (tab?.id === undefined) return;
  try {
    await chrome.tabs.sendMessage(tab.id, m);
  } catch {
    // the page has no overlay
  }
}

async function main(): Promise<void> {
  const settings = await loadSettings();
  const runtime = new RuntimeClient(settings.runtimeUrl);
  const engine = new AvatarEngine();
  mountAvatar(canvas, engine, { faceBody: SPIRIT_FACE, transparent: true, clock: () => speaker.ctx.currentTime });
  const speaker = new Speaker(runtime, engine, (c) => void send({ type: "overlay.clause", clauseId: c.clauseId, text: c.text.slice(0, 600), delayS: Math.min(30, c.delayS), durationS: Math.min(60, Math.max(0.05, c.durationS)) }));

  let lastPage: PageDump | null = null;
  const history: Array<{ role: "user" | "buddy"; text: string }> = [];
  const brain = new BuddyBrain({
    now: () => Date.now(),
    reminders: new ReminderScheduler(new ReminderStore(chromeStore()), chrome.alarms, () => Date.now()),
    fetch: (url, init) => fetch(url, init as RequestInit),
    searxngUrl: settings.searxngUrl || undefined,
    lastPage: () => lastPage,
    activeTab: async () => {
      const t = await activeTab();
      return t?.url ? { url: t.url, title: t.title ?? "" } : null;
    },
    scrapeActive: async () => {
      const t = await activeTab();
      if (t?.id === undefined) throw new Error("no tab");
      const res = (await chrome.tabs.sendMessage(t.id, { type: "page.scrape" })) as { ok: boolean; dump?: PageDump };
      if (!res?.ok || !res.dump) throw new Error("scrape failed");
      lastPage = res.dump;
      return res.dump;
    },
    saveFile: async (filename, mime, content) => {
      const url = URL.createObjectURL(new Blob([content], { type: `${mime};charset=utf-8` }));
      try {
        await chrome.downloads.download({ url, filename: `BrowserBuddy/${filename}`, saveAs: false });
      } finally {
        setTimeout(() => URL.revokeObjectURL(url), 10_000);
      }
    },
    chat: (req) => runtime.chat({ ...req, history: history.slice(-6) }),
  });
  brain.start();

  async function respond(transcript: string): Promise<void> {
    addLine("you", transcript);
    status.textContent = "thinking…";
    await send({ type: "overlay.listening", active: false });
    const turn = await brain.handleUtterance(transcript);
    if (!turn) return;
    history.push({ role: "user", text: transcript }, { role: "buddy", text: turn.spoken });
    addLine("buddy", turn.spoken);
    engine.handle({ type: "EMOTION", emotion: turn.emotion, intensity: turn.intensity });
    await send({ type: "overlay.emotion", emotion: turn.emotion, intensity: turn.intensity });
    status.textContent = "speaking…";
    try {
      await speaker.say(turn.spoken, turn.turnId);
    } catch {
      status.textContent = "Runtime offline: text only";
    }
  }

  let mic: MicHandle | null = null;
  micBtn.addEventListener("click", async () => {
    if (mic) {
      mic.stop();
      mic = null;
      micBtn.textContent = "Start listening";
      status.textContent = "idle";
      return;
    }
    try {
      mic = await startMic(
        (e) => {
          if (e.type === "speech_start") {
            if (speaker.speaking) {
              speaker.interrupt(); // Barge_In
              brain.interrupt();
              void send({ type: "overlay.interrupt" });
            }
            engine.handle({ type: "LISTENING", active: true });
            void send({ type: "overlay.listening", active: true });
            status.textContent = "listening…";
          } else if (e.type === "speech_end") {
            engine.handle({ type: "LISTENING", active: false });
            void runtime
              .asr(e.pcm)
              .then((r) => (r.text.trim() ? respond(r.text.trim()) : undefined))
              .catch(() => (status.textContent = "Runtime offline"));
          } else {
            engine.handle({ type: "LISTENING", active: false });
          }
        },
        () => undefined,
      );
      micBtn.textContent = "Stop listening";
      status.textContent = "listening…";
    } catch {
      status.textContent = "Microphone blocked";
    }
  });

  form.addEventListener("submit", (ev) => {
    ev.preventDefault();
    const t = input.value.trim();
    input.value = "";
    if (t) void respond(t);
  });

  chrome.runtime.onMessage.addListener((raw) => {
    const m = parseMessage(raw);
    if (m?.type === "reminder.fired") addLine("system", m.message);
    return false;
  });

  addLine("system", (await runtime.health()) ? "Runtime connected." : "Runtime not reachable. Reminders, time and scraping still work.");
}

void main();
