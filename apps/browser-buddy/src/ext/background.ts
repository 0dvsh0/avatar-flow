/**
 * Service worker (MV3): owns reminders/timers, offscreen mic+TTS coordination, active tab focused
 * Twitter/X context capture, and persistent semantic memory (`/memory/episodic/*`).
 */
import { BuddyBrain } from "../brain.js";
import type { FocusedSiteContext } from "../tools/memoryContext.js";
import {
  chromeStore,
  reminderAnnouncement,
  ReminderScheduler,
  ReminderStore,
  type Reminder,
} from "../tools/reminders.js";
import { createMemoryBridge } from "./memoryBridge.js";
import { DEFAULT_SETTINGS, loadSettings, parseMessage, type Message } from "./messages.js";
import { RuntimeClient } from "./runtimeClient.js";

const kv = chromeStore();
const store = new ReminderStore(kv);
const scheduler = new ReminderScheduler(store, chrome.alarms, () => Date.now());
const shortTimers = new Map<string, ReturnType<typeof setTimeout>>();

let micActive = false;
let brainPromise: Promise<BuddyBrain> | null = null;
const history: Array<{ role: "user" | "buddy"; text: string }> = [];

async function activeTabId(): Promise<number | null> {
  const [tab] = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
  return tab?.id ?? null;
}

async function sendToOverlay(m: Message): Promise<void> {
  const id = await activeTabId();
  if (id === null) return;
  try {
    await chrome.tabs.sendMessage(id, m);
  } catch {
    // Page does not allow content scripts (e.g. chrome://) or has not finished loading.
  }
}

async function captureActiveContext(): Promise<FocusedSiteContext | null> {
  const id = await activeTabId();
  if (id === null) return null;
  try {
    const res = (await chrome.tabs.sendMessage(id, { type: "context.capture" } satisfies Message)) as {
      ok?: boolean;
      context?: FocusedSiteContext;
    };
    return res?.ok && res.context ? res.context : null;
  } catch {
    return null;
  }
}

async function getBrain(): Promise<BuddyBrain> {
  if (!brainPromise) {
    brainPromise = (async () => {
      const settings = await loadSettings().catch(() => DEFAULT_SETTINGS);
      const runtime = new RuntimeClient(settings.runtimeUrl);
      const mem = createMemoryBridge(runtime, kv);
      const brain = new BuddyBrain({
        now: () => Date.now(),
        reminders: scheduler,
        captureContext: captureActiveContext,
        saveNote: (n, emb) => mem.saveNote(n, emb),
        recallNotes: (q, limit) => mem.recallNotes(q, limit),
        chat: (req) => runtime.chat({ ...req, history: history.slice(-6) }),
      });
      brain.start();
      return brain;
    })();
  }
  return brainPromise;
}

async function ensureOffscreen(): Promise<void> {
  if (await chrome.offscreen.hasDocument()) return;
  await chrome.offscreen.createDocument({
    url: "offscreen.html",
    reasons: [chrome.offscreen.Reason.AUDIO_PLAYBACK, chrome.offscreen.Reason.USER_MEDIA],
    justification: "Capture hands-free voice and speak timer/reminder alerts.",
  });
}

function scheduleShortTimer(r: Reminder): void {
  const delay = r.fireAt - Date.now();
  if (delay > 0 && delay < 35_000 && !shortTimers.has(r.id)) {
    const handle = setTimeout(() => {
      shortTimers.delete(r.id);
      void (async () => {
        const hit = await scheduler.fire("buddy-reminder:" + r.id);
        if (hit) await announce(hit);
      })();
    }, delay);
    shortTimers.set(r.id, handle);
  }
}

async function syncNextTimerOverlay(): Promise<void> {
  const pending = await scheduler.listPending();
  const next = pending.find((r) => (r.kind ?? "reminder") === "timer") ?? null;
  await sendToOverlay({
    type: "overlay.timer",
    timer: next ? { label: next.message || "Timer", fireAt: next.fireAt } : null,
  });
}

async function announce(r: Reminder): Promise<void> {
  const text = reminderAnnouncement(r);
  const clauseId = `alarm-${r.id}`;
  await sendToOverlay({ type: "overlay.emotion", emotion: r.kind === "timer" ? "impressed" : "curious", intensity: 0.85 });
  await sendToOverlay({ type: "overlay.show", visible: true });
  await syncNextTimerOverlay();
  chrome.notifications.create(`buddy-${r.id}`, {
    type: "basic",
    iconUrl: "icon128.png",
    title: r.kind === "timer" ? "BrowserBuddy Timer" : "BrowserBuddy Reminder",
    message: text,
    priority: 2,
  });
  try {
    await ensureOffscreen();
    await chrome.runtime.sendMessage({
      type: "offscreen.speak",
      text,
      emotion: r.kind === "timer" ? "impressed" : "warm",
      clauseId,
      chime: true,
    } satisfies Message);
  } catch {
    await sendToOverlay({ type: "overlay.clause", clauseId, text, delayS: 0.05, durationS: 4 });
  }
}

async function restore(): Promise<void> {
  const { overdue } = await scheduler.restore();
  for (const r of overdue) {
    await scheduler.fire("buddy-reminder:" + r.id);
    await announce(r);
  }
  const pending = await scheduler.listPending();
  for (const r of pending) scheduleShortTimer(r);
  await syncNextTimerOverlay();
}

async function toggleMic(): Promise<void> {
  await ensureOffscreen();
  if (micActive) {
    micActive = false;
    await chrome.runtime.sendMessage({ type: "offscreen.mic.stop" } satisfies Message);
    await sendToOverlay({ type: "overlay.listening", active: false });
  } else {
    await chrome.runtime.sendMessage({ type: "offscreen.mic.start" } satisfies Message);
  }
}

async function handleTranscript(text: string): Promise<void> {
  await sendToOverlay({ type: "overlay.listening", active: false });
  const brain = await getBrain();
  const turn = await brain.handleUtterance(text);
  if (!turn) return;
  history.push({ role: "user", text }, { role: "buddy", text: turn.spoken });
  while (history.length > 12) history.shift();

  // Arm fast <30s timers if newly created, and sync active timer pill.
  if (turn.call.tool === "timer.create" || turn.call.tool === "reminder.create") {
    const pending = await scheduler.listPending();
    for (const r of pending) scheduleShortTimer(r);
  }
  await syncNextTimerOverlay();

  await sendToOverlay({ type: "overlay.emotion", emotion: turn.emotion, intensity: turn.intensity });
  try {
    await ensureOffscreen();
    await chrome.runtime.sendMessage({
      type: "offscreen.speak",
      text: turn.spoken,
      emotion: turn.emotion,
      clauseId: turn.turnId,
      ...(turn.actionLink ? { actionLink: turn.actionLink } : {}),
    } satisfies Message);
  } catch {
    await sendToOverlay({
      type: "overlay.clause",
      clauseId: turn.turnId,
      text: turn.spoken,
      delayS: 0.05,
      durationS: Math.max(1.8, turn.spoken.split(/\s+/u).length * 0.35),
      ...(turn.actionLink ? { actionLink: turn.actionLink } : {}),
    });
  }
}

chrome.runtime.onInstalled.addListener(() => void restore());
chrome.runtime.onStartup.addListener(() => void restore());

chrome.alarms.onAlarm.addListener((alarm) => {
  void (async () => {
    const r = await scheduler.fire(alarm.name);
    if (r) {
      const t = shortTimers.get(r.id);
      if (t) clearTimeout(t);
      shortTimers.delete(r.id);
      await announce(r);
    }
  })();
});

chrome.commands.onCommand.addListener((cmd) => {
  if (cmd === "toggle-voice") void toggleMic();
});

chrome.action.onClicked.addListener(() => {
  void sendToOverlay({ type: "overlay.show", visible: true });
  void toggleMic();
});

chrome.runtime.onMessage.addListener((raw) => {
  const m = parseMessage(raw);
  if (!m) return false;
  switch (m.type) {
    case "overlay.toggle_mic":
      void toggleMic();
      break;
    case "overlay.open_url":
      void chrome.tabs.create({ url: m.url });
      break;
    case "offscreen.mic.started":
      micActive = true;
      void sendToOverlay({ type: "overlay.listening", active: true, hint: "I'm all ears. Well, all mouth." });
      break;
    case "offscreen.mic.denied":
      micActive = false;
      void sendToOverlay({ type: "overlay.listening", active: false });
      void chrome.tabs.create({ url: chrome.runtime.getURL("grant.html") });
      break;
    case "offscreen.vad.start":
      void getBrain().then((b) => b.interrupt());
      void sendToOverlay({ type: "overlay.interrupt" });
      void sendToOverlay({ type: "overlay.listening", active: true, hint: "I'm all ears. Well, all mouth." });
      break;
    case "offscreen.transcript":
      void handleTranscript(m.text);
      break;
    case "offscreen.started":
      void sendToOverlay({
        type: "overlay.clause",
        clauseId: m.clauseId,
        text: m.text,
        delayS: 0.04,
        durationS: m.durationS,
        ...(m.actionLink ? { actionLink: m.actionLink } : {}),
      });
      break;
    case "offscreen.energy":
      void sendToOverlay({ type: "overlay.energy", value: m.value });
      break;
    case "offscreen.error":
      void sendToOverlay({
        type: "overlay.clause",
        clauseId: `err-${Date.now()}`,
        text: "My local brain is napping. Wake it up with pnpm dev.",
        delayS: 0.02,
        durationS: 3,
      });
      break;
    default:
      break;
  }
  return false;
});
