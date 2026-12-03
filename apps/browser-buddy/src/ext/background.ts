/**
 * Service worker (MV3). Owns reminders: `chrome.alarms` wakes the extension when a reminder is due,
 * the Buddy speaks it through an offscreen audio document and animates the overlay, with a system
 * notification as the fallback. Reminders live in `chrome.storage.local` and are re-armed on startup.
 */
import { chromeStore, reminderAnnouncement, ReminderScheduler, ReminderStore, type Reminder } from "../tools/reminders.js";
import { parseMessage, type Message } from "./messages.js";

const scheduler = new ReminderScheduler(new ReminderStore(chromeStore()), chrome.alarms, () => Date.now());

chrome.runtime.onInstalled.addListener(() => {
  void chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: true });
  void restore();
});
chrome.runtime.onStartup.addListener(() => void restore());

async function restore(): Promise<void> {
  const { overdue } = await scheduler.restore();
  for (const r of overdue) {
    await scheduler.fire("buddy-reminder:" + r.id);
    await announce(r);
  }
}

chrome.alarms.onAlarm.addListener((alarm) => {
  void (async () => {
    const r = await scheduler.fire(alarm.name);
    if (r) await announce(r);
  })();
});

async function ensureOffscreen(): Promise<void> {
  if (await chrome.offscreen.hasDocument()) return;
  await chrome.offscreen.createDocument({
    url: "offscreen.html",
    reasons: [chrome.offscreen.Reason.AUDIO_PLAYBACK],
    justification: "Speak a due reminder aloud.",
  });
}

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
    // no overlay on this page (chrome:// or not yet injected)
  }
}

/** Wake up and speak a reminder: overlay first, then offscreen audio, then a notification. */
async function announce(r: Reminder): Promise<void> {
  const text = reminderAnnouncement(r);
  const clauseId = `reminder-${r.id}`;
  await sendToOverlay({ type: "overlay.emotion", emotion: "curious", intensity: 0.8 });
  await sendToOverlay({ type: "overlay.show", visible: true });
  chrome.notifications.create(`buddy-${r.id}`, {
    type: "basic",
    iconUrl: "icon128.png",
    title: "BrowserBuddy reminder",
    message: text,
    priority: 2,
  });
  try {
    await ensureOffscreen();
    await chrome.runtime.sendMessage({ type: "offscreen.speak", text, emotion: "warm", clauseId } satisfies Message);
  } catch {
    // The notification above already delivered the reminder.
  }
  void chrome.runtime.sendMessage({ type: "reminder.fired", message: text, at: Date.now() } satisfies Message).catch(() => undefined);
}

chrome.runtime.onMessage.addListener((raw) => {
  const m = parseMessage(raw);
  if (!m) return false;
  if (m.type === "offscreen.started") {
    void sendToOverlay({ type: "overlay.clause", clauseId: m.clauseId, text: m.text, delayS: 0.05, durationS: m.durationS });
  }
  return false;
});
