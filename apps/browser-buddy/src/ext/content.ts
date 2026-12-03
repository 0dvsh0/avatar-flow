/**
 * Content script: the floating spirit overlay and the page scraper.
 *
 * The spirit lives in a closed Shadow DOM so page CSS cannot touch it, runs the shared Avatar_Engine
 * with the SPIRIT_FACE shader at a locked 60 FPS, follows the cursor with its pupils and speaks with the
 * same viseme scheduler as App 1. It never reads the page unless the side panel sends `page.scrape`.
 */
import { AvatarEngine } from "@avatar-flow/core";
import { mountAvatar, type MountedAvatar } from "@avatar-flow/avatar-gl";
import { SPIRIT_FACE } from "../ui/spirit.js";
import { extractPage } from "../tools/scrape.js";
import { parseMessage } from "./messages.js";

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
  host.style.cssText = "all:initial;position:fixed;right:20px;bottom:20px;width:140px;height:140px;z-index:2147483646;pointer-events:none;";
  const root = host.attachShadow({ mode: "closed" });
  const canvas = document.createElement("canvas");
  canvas.style.cssText = "width:100%;height:100%;display:block;pointer-events:auto;cursor:grab;filter:drop-shadow(0 0 12px rgba(120,200,255,.45));";
  canvas.setAttribute("role", "img");
  canvas.setAttribute("aria-label", "BrowserBuddy");
  root.appendChild(canvas);
  document.documentElement.appendChild(host);

  let mounted: MountedAvatar | null = null;
  const start = (): void => {
    if (mounted) return;
    mounted = mountAvatar(canvas, engine, { faceBody: SPIRIT_FACE, transparent: true, onError: () => host.remove() });
  };
  const stop = (): void => {
    mounted?.dispose();
    mounted = null;
  };
  start();

  // Pause the render loop while the tab is hidden.
  document.addEventListener("visibilitychange", () => (document.hidden ? stop() : start()));

  // Drag to reposition.
  let drag: { dx: number; dy: number } | null = null;
  canvas.addEventListener("pointerdown", (e) => {
    const r = host.getBoundingClientRect();
    drag = { dx: e.clientX - r.left, dy: e.clientY - r.top };
    canvas.setPointerCapture(e.pointerId);
  });
  canvas.addEventListener("pointermove", (e) => {
    if (!drag) return;
    host.style.left = `${Math.max(0, Math.min(window.innerWidth - 140, e.clientX - drag.dx))}px`;
    host.style.top = `${Math.max(0, Math.min(window.innerHeight - 140, e.clientY - drag.dy))}px`;
    host.style.right = "auto";
    host.style.bottom = "auto";
  });
  canvas.addEventListener("pointerup", () => (drag = null));

  const clock = () => performance.now() / 1000;
  chrome.runtime.onMessage.addListener((raw, _sender, sendResponse) => {
    const m = parseMessage(raw);
    if (!m) return false;
    switch (m.type) {
      case "page.scrape":
        try {
          sendResponse({ ok: true, dump: extractPage(document, location.href) });
        } catch (e) {
          sendResponse({ ok: false, error: e instanceof Error ? e.message : String(e) });
        }
        return false;
      case "overlay.clause":
        engine.handle({ type: "CLAUSE", clauseId: m.clauseId, text: m.text, startTime: clock() + m.delayS, durationS: m.durationS });
        engine.handle({ type: "ENERGY", value: 0.7 });
        break;
      case "overlay.interrupt":
        engine.handle({ type: "USER_INTERRUPT" });
        break;
      case "overlay.emotion":
        engine.handle({ type: "EMOTION", emotion: m.emotion, intensity: m.intensity });
        break;
      case "overlay.listening":
        engine.handle({ type: "LISTENING", active: m.active });
        break;
      case "overlay.show":
        host.style.display = m.visible ? "block" : "none";
        if (m.visible) start();
        else stop();
        break;
      default:
        break;
    }
    return false;
  });
}
