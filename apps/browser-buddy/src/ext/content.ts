/**
 * Content script: mounts ONLY the disembodied WebGL2 clay mouth + comic speech bubble above its
 * head inside a closed Shadow DOM. Captures focused X/Twitter or page context ONLY on user-driven
 * `context.capture` messages from background.ts.
 */
import { AvatarEngine } from "@avatar-flow/core";
import { extractSiteContext } from "../tools/memoryContext.js";
import { mountComicMouthOverlay } from "../ui/comicOverlay.js";
import { parseMessage, type Message } from "./messages.js";

declare global {
  interface Window {
    __avatarFlowBuddy?: boolean;
  }
}

if (!window.__avatarFlowBuddy && window.top === window) {
  window.__avatarFlowBuddy = true;
  boot();
}

function boot(): void {
  const engine = new AvatarEngine();
  const host = document.createElement("div");
  host.setAttribute("data-avatar-flow-buddy", "");
  host.style.cssText =
    "all:initial;position:fixed;right:24px;bottom:22px;width:196px;height:164px;z-index:2147483646;pointer-events:none;";
  const root = host.attachShadow({ mode: "closed" });
  document.documentElement.appendChild(host);

  const toggleMic = () => {
    void chrome.runtime.sendMessage({ type: "overlay.toggle_mic" } satisfies Message).catch(() => undefined);
  };

  const widget = mountComicMouthOverlay({
    host,
    root,
    engine,
    onToggleMic: toggleMic,
    onOpenUrl: (url) => {
      void chrome.runtime.sendMessage({ type: "overlay.open_url", url } satisfies Message).catch(() => undefined);
    },
    onWebglError: () => host.remove(),
  });

  // Fallback Alt+B shortcut directly inside focused tabs.
  window.addEventListener("keydown", (e) => {
    if (e.altKey && !e.ctrlKey && !e.metaKey && e.key.toLowerCase() === "b") {
      e.preventDefault();
      toggleMic();
    }
  });

  const clock = () => performance.now() / 1000;
  chrome.runtime.onMessage.addListener((raw, _sender, sendResponse) => {
    const m = parseMessage(raw);
    if (!m) return false;
    switch (m.type) {
      case "context.capture":
        try {
          const ctx = extractSiteContext(document, location.href, new Date(), {
            innerHeight: window.innerHeight,
            selectionText: window.getSelection()?.toString(),
            scrollY: window.scrollY,
            docHeight: document.documentElement?.scrollHeight,
          });
          sendResponse({ ok: true, context: ctx });
        } catch (e) {
          sendResponse({ ok: false, error: e instanceof Error ? e.message : String(e) });
        }
        return false;
      case "overlay.clause":
        engine.handle({
          type: "CLAUSE",
          clauseId: m.clauseId,
          text: m.text,
          startTime: clock() + m.delayS,
          durationS: m.durationS,
        });
        engine.handle({ type: "ENERGY", value: 0.72 });
        widget.setBubble(m.text, { actionLink: m.actionLink });
        break;
      case "overlay.energy":
        engine.handle({ type: "ENERGY", value: m.value });
        break;
      case "overlay.interrupt":
        engine.handle({ type: "USER_INTERRUPT" });
        widget.clearBubble();
        break;
      case "overlay.emotion":
        engine.handle({ type: "EMOTION", emotion: m.emotion, intensity: m.intensity });
        break;
      case "overlay.listening":
        widget.setListening(m.active, m.hint);
        break;
      case "overlay.timer":
        widget.setTimer(m.timer);
        break;
      case "overlay.show":
        widget.setVisible(m.visible);
        break;
      default:
        break;
    }
    return false;
  });
}
