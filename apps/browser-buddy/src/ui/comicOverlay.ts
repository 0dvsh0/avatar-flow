/**
 * Avatar-only floating widget: the disembodied WebGL2 GLSL clay mouth + a comic speech bubble
 * positioned directly above it. Zero chat logs, zero text boxes.
 *
 * Shared verbatim between the Chrome MV3 content script (closed Shadow DOM, CSP-safe via
 * `adoptedStyleSheets` / element styles) and the web `/app/browser-buddy` showcase.
 */
import { AvatarEngine } from "@avatar-flow/core";
import { CLAY_MOUTH_FACE, mountAvatar, type MountedAvatar } from "@avatar-flow/avatar-gl";
import type { ActionLink, ActiveTimerInfo } from "../tools/execute.js";
import { safeUrl } from "../tools/sanitize.js";
import { bubbleOutline, CLAY, rimSpeckles, seedFor, smoothClosedPath, TAIL_PX } from "./clayBubble.js";

// Flat clay styling: solid fills from the mouth's palette, hard offset "underside" shadows instead of
// blurred glows, and no gradients or glossy inset highlights anywhere.
const OVERLAY_CSS = `
:host, .bb-wrap {
  font-family: "Nunito", "Quicksand", "SF Pro Rounded", "Segoe UI Rounded", "Segoe UI", system-ui, -apple-system, sans-serif;
  box-sizing: border-box;
  user-select: none;
  -webkit-font-smoothing: antialiased;
}
.bb-wrap {
  position: relative;
  width: 196px;
  height: 164px;
  pointer-events: none;
}
.bb-canvas {
  width: 196px;
  height: 164px;
  display: block;
  pointer-events: auto;
  cursor: grab;
  touch-action: none;
  transition: transform 160ms cubic-bezier(0.34, 1.56, 0.64, 1);
}
.bb-canvas:active {
  cursor: grabbing;
  transform: scale(0.95);
}
.bb-timer {
  position: absolute;
  left: 50%;
  bottom: 132px;
  transform: translateX(-50%) rotate(-2deg);
  background: ${CLAY.deep};
  color: ${CLAY.cream};
  border: 3px solid ${CLAY.red};
  border-radius: 16px 20px 15px 21px / 19px 15px 20px 16px;
  box-shadow: 0 3px 0 ${CLAY.shadow};
  padding: 3px 12px 4px;
  font-size: 13px;
  font-weight: 800;
  letter-spacing: 0.02em;
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
  pointer-events: none;
  display: none;
  z-index: 2;
}
.bb-timer[data-visible="true"] {
  display: inline-flex;
  align-items: center;
  gap: 4px;
}
.bb-bubble {
  position: absolute;
  left: 0;
  bottom: 146px;
  transform: translateY(10px) scale(0.86, 0.78);
  transform-origin: 50% 100%;
  min-width: 170px;
  max-width: min(320px, 78vw);
  width: max-content;
  padding: 14px 20px 15px;
  background: none;
  border: 0;
  color: ${CLAY.black};
  font-size: 15px;
  line-height: 1.4;
  font-weight: 700;
  letter-spacing: 0;
  pointer-events: none;
  opacity: 0;
  visibility: hidden;
  isolation: isolate;
  transition:
    opacity 140ms ease,
    transform 260ms cubic-bezier(0.34, 1.7, 0.6, 1),
    visibility 0s linear 140ms;
  z-index: 3;
}
.bb-bubble[data-open="true"] {
  opacity: 1;
  visibility: visible;
  pointer-events: auto;
  transform: translateY(0) scale(1, 1);
  transition:
    opacity 140ms ease,
    transform 260ms cubic-bezier(0.34, 1.7, 0.6, 1),
    visibility 0s linear 0s;
}
.bb-bubble[data-listening="true"] {
  color: ${CLAY.cream};
}
.bb-bubble[data-has-timer="true"] {
  bottom: 174px;
}
.bb-clay {
  position: absolute;
  left: 0;
  top: 0;
  overflow: visible;
  pointer-events: none;
  z-index: -1;
}
.bb-text {
  position: relative;
  margin: 0;
  word-break: break-word;
}
.bb-link {
  position: relative;
  margin-top: 10px;
  display: inline-flex;
  align-items: center;
  gap: 5px;
  padding: 4px 12px 5px;
  border-radius: 14px 18px 13px 17px / 17px 13px 18px 14px;
  background: ${CLAY.black};
  color: ${CLAY.cream};
  border: 2.5px solid ${CLAY.red};
  box-shadow: 0 3px 0 ${CLAY.deep};
  font-size: 12.5px;
  font-weight: 800;
  text-decoration: none;
  cursor: pointer;
  max-width: 100%;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.bb-link:hover {
  background: ${CLAY.deep};
}
.bb-link:focus-visible {
  outline: 3px solid ${CLAY.black};
  outline-offset: 2px;
}
`;

/** Default listening bubble text. */
export const LISTENING_HINT = "I'm all ears. Well, all mouth.";

export interface ComicMouthOptions {
  host: HTMLElement;
  root: ShadowRoot | HTMLElement;
  engine: AvatarEngine;
  clock?: () => number;
  onToggleMic?: () => void;
  onOpenUrl?: (url: string) => void;
  onWebglError?: () => void;
}

export interface ComicMouthController {
  setBubble(text: string, opts?: { actionLink?: ActionLink; persistMs?: number; listeningOnly?: boolean }): void;
  clearBubble(): void;
  setListening(active: boolean, hint?: string): void;
  setTimer(timer: ActiveTimerInfo | null): void;
  setVisible(visible: boolean): void;
  dispose(): void;
}

const SVG_NS = "http://www.w3.org/2000/svg";

interface ClayLayer {
  svg: SVGSVGElement;
  /** Redraws the lumpy outline for the bubble's current size and tail position. */
  draw(w: number, h: number, tailX: number, text: string, dark: boolean): void;
}

/**
 * The bubble body: a solid clay underside offset below a cream (or black, while listening) blob
 * with a thick red clay rim, plus a few grain speckles along the rim. Inline SVG only.
 */
function buildClayLayer(): ClayLayer {
  const svg = document.createElementNS(SVG_NS, "svg");
  svg.setAttribute("class", "bb-clay");
  svg.setAttribute("aria-hidden", "true");
  const under = document.createElementNS(SVG_NS, "path");
  under.setAttribute("fill", CLAY.deep);
  under.setAttribute("transform", "translate(1.5 5)");
  const body = document.createElementNS(SVG_NS, "path");
  body.setAttribute("stroke", CLAY.red);
  body.setAttribute("stroke-width", "4.5");
  body.setAttribute("stroke-linejoin", "round");
  const grain = document.createElementNS(SVG_NS, "g");
  svg.append(under, body, grain);
  return {
    svg,
    draw(w, h, tailX, text, dark) {
      svg.setAttribute("width", String(Math.ceil(w + 4)));
      svg.setAttribute("height", String(Math.ceil(h + TAIL_PX + 8)));
      const seed = seedFor(text);
      const d = smoothClosedPath(bubbleOutline(w, h, tailX, seed));
      under.setAttribute("d", d);
      body.setAttribute("d", d);
      body.setAttribute("fill", dark ? CLAY.black : CLAY.cream);
      grain.replaceChildren(
        ...rimSpeckles(w, h, seed).map((s) => {
          const c = document.createElementNS(SVG_NS, "circle");
          c.setAttribute("cx", s.x.toFixed(1));
          c.setAttribute("cy", s.y.toFixed(1));
          c.setAttribute("r", s.r.toFixed(2));
          c.setAttribute("fill", dark ? CLAY.blackGrain : CLAY.creamGrain);
          return c;
        }),
      );
    },
  };
}

function formatCountdown(ms: number): string {
  const totalSec = Math.max(0, Math.ceil(ms / 1000));
  const h = Math.floor(totalSec / 3600);
  const m = Math.floor((totalSec % 3600) / 60);
  const s = totalSec % 60;
  if (h > 0) return `${h}:${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}`;
  return `${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}`;
}

export function mountComicMouthOverlay(opts: ComicMouthOptions): ComicMouthController {
  const { host, root, engine } = opts;

  if ("adoptedStyleSheets" in root && typeof CSSStyleSheet !== "undefined") {
    const sheet = new CSSStyleSheet();
    sheet.replaceSync(OVERLAY_CSS);
    root.adoptedStyleSheets = [...root.adoptedStyleSheets, sheet];
  } else {
    const styleEl = document.createElement("style");
    styleEl.textContent = OVERLAY_CSS;
    root.appendChild(styleEl);
  }

  const wrap = document.createElement("div");
  wrap.className = "bb-wrap";

  const bubble = document.createElement("div");
  bubble.className = "bb-bubble";
  bubble.setAttribute("role", "status");
  bubble.setAttribute("aria-live", "polite");

  const bubbleText = document.createElement("p");
  bubbleText.className = "bb-text";

  const linkBtn = document.createElement("a");
  linkBtn.className = "bb-link";
  linkBtn.style.display = "none";
  linkBtn.rel = "noopener noreferrer";

  const clay = buildClayLayer();
  bubble.append(clay.svg, bubbleText, linkBtn);

  const positionBubble = () => {
    const hostRect = host.getBoundingClientRect();
    const bubbleW = bubble.offsetWidth || 180;
    const bubbleH = bubble.offsetHeight || 48;
    const vw = document.documentElement.clientWidth || window.innerWidth || 1024;
    const mouthCenterX = hostRect.left + hostRect.width / 2;
    const clampedLeft = Math.max(12, Math.min(vw - bubbleW - 12, mouthCenterX - bubbleW / 2));
    bubble.style.left = `${clampedLeft - hostRect.left}px`;
    const tailLocalX = Math.max(30, Math.min(bubbleW - 30, mouthCenterX - clampedLeft));
    bubble.style.transformOrigin = `${tailLocalX}px 100%`;
    clay.draw(bubbleW, bubbleH, tailLocalX, bubbleText.textContent ?? "", bubble.getAttribute("data-listening") === "true");
  };

  const timerPill = document.createElement("div");
  timerPill.className = "bb-timer";

  const canvas = document.createElement("canvas");
  canvas.className = "bb-canvas";
  canvas.setAttribute("role", "button");
  canvas.setAttribute("tabindex", "0");
  canvas.setAttribute("aria-label", "BrowserBuddy — click or press Alt+B to speak");

  wrap.append(bubble, timerPill, canvas);
  root.appendChild(wrap);

  let mounted: MountedAvatar | null = null;
  const startGl = () => {
    if (mounted) return;
    mounted = mountAvatar(canvas, engine, {
      faceBody: CLAY_MOUTH_FACE,
      transparent: true,
      clock: opts.clock ?? (() => performance.now() / 1000),
      onError: () => opts.onWebglError?.(),
    });
  };
  const stopGl = () => {
    mounted?.dispose();
    mounted = null;
  };
  startGl();

  const onVis = () => (document.hidden ? stopGl() : startGl());
  const onResize = () => positionBubble();
  document.addEventListener("visibilitychange", onVis);
  window.addEventListener("resize", onResize);

  // Drag vs click handling (> 5px moves, <= 5px toggles mic).
  let drag: { startX: number; startY: number; left: number; top: number; moved: boolean } | null = null;
  const onPointerDown = (e: PointerEvent) => {
    if (e.button !== 0) return;
    const r = host.getBoundingClientRect();
    drag = { startX: e.clientX, startY: e.clientY, left: r.left, top: r.top, moved: false };
    canvas.setPointerCapture(e.pointerId);
  };
  const onPointerMove = (e: PointerEvent) => {
    if (!drag) return;
    const dx = e.clientX - drag.startX;
    const dy = e.clientY - drag.startY;
    if (!drag.moved && Math.hypot(dx, dy) > 5) drag.moved = true;
    if (!drag.moved) return;
    const w = 196;
    const h = 164;
    host.style.left = `${Math.max(8, Math.min(window.innerWidth - w - 8, drag.left + dx))}px`;
    host.style.top = `${Math.max(120, Math.min(window.innerHeight - h - 8, drag.top + dy))}px`;
    host.style.right = "auto";
    host.style.bottom = "auto";
    positionBubble();
  };
  const onPointerUp = () => {
    const wasClick = drag && !drag.moved;
    drag = null;
    if (wasClick) opts.onToggleMic?.();
  };
  const onKeyDown = (e: KeyboardEvent) => {
    if (e.key === "Enter" || e.key === " ") {
      e.preventDefault();
      opts.onToggleMic?.();
    }
  };
  canvas.addEventListener("pointerdown", onPointerDown);
  canvas.addEventListener("pointermove", onPointerMove);
  canvas.addEventListener("pointerup", onPointerUp);
  canvas.addEventListener("keydown", onKeyDown);

  let currentUrl = "";
  const onLinkClick = (e: MouseEvent) => {
    if (!currentUrl) return;
    if (opts.onOpenUrl) {
      e.preventDefault();
      opts.onOpenUrl(currentUrl);
    }
  };
  linkBtn.addEventListener("click", onLinkClick);

  let hideTimer: ReturnType<typeof setTimeout> | null = null;
  let hovered = false;
  let pendingPersist = 0;

  const clearHideTimer = () => {
    if (hideTimer !== null) {
      clearTimeout(hideTimer);
      hideTimer = null;
    }
  };

  const scheduleHide = (ms: number) => {
    clearHideTimer();
    pendingPersist = ms;
    if (hovered || ms <= 0) return;
    hideTimer = setTimeout(() => {
      bubble.removeAttribute("data-open");
      bubble.removeAttribute("data-listening");
    }, ms);
  };

  bubble.addEventListener("pointerenter", () => {
    hovered = true;
    clearHideTimer();
  });
  bubble.addEventListener("pointerleave", () => {
    hovered = false;
    if (bubble.getAttribute("data-open") === "true" && pendingPersist > 0) {
      scheduleHide(pendingPersist);
    }
  });

  let timerTarget: ActiveTimerInfo | null = null;
  let countdownInterval: ReturnType<typeof setInterval> | null = null;

  const refreshTimerText = () => {
    if (!timerTarget) {
      timerPill.removeAttribute("data-visible");
      bubble.removeAttribute("data-has-timer");
      return;
    }
    const leftMs = timerTarget.fireAt - Date.now();
    if (leftMs <= 0) {
      timerTarget = null;
      if (countdownInterval) {
        clearInterval(countdownInterval);
        countdownInterval = null;
      }
      timerPill.removeAttribute("data-visible");
      bubble.removeAttribute("data-has-timer");
      return;
    }
    timerPill.textContent = `⏱ ${formatCountdown(leftMs)}`;
    timerPill.setAttribute("data-visible", "true");
    bubble.setAttribute("data-has-timer", "true");
  };

  return {
    setBubble(text, bOpts) {
      bubbleText.textContent = text;
      const safeHref = bOpts?.actionLink?.url ? safeUrl(bOpts.actionLink.url) : null;
      if (safeHref && bOpts?.actionLink?.label) {
        currentUrl = safeHref;
        linkBtn.href = safeHref;
        linkBtn.target = "_blank";
        linkBtn.textContent = `↗ ${bOpts.actionLink.label}`;
        linkBtn.style.display = "inline-flex";
      } else {
        currentUrl = "";
        linkBtn.removeAttribute("href");
        linkBtn.style.display = "none";
      }
      if (bOpts?.listeningOnly) bubble.setAttribute("data-listening", "true");
      else bubble.removeAttribute("data-listening");
      positionBubble();
      bubble.setAttribute("data-open", "true");
      const defaultMs = safeHref ? 9500 : 5800;
      scheduleHide(bOpts?.persistMs ?? defaultMs);
    },
    clearBubble() {
      clearHideTimer();
      bubble.removeAttribute("data-open");
      bubble.removeAttribute("data-listening");
    },
    setListening(active, hint) {
      engine.handle({ type: "LISTENING", active });
      if (active) {
        this.setBubble(hint || LISTENING_HINT, { persistMs: 0, listeningOnly: true });
      } else if (bubble.getAttribute("data-listening") === "true") {
        this.clearBubble();
      }
    },
    setTimer(timer) {
      timerTarget = timer;
      if (countdownInterval) {
        clearInterval(countdownInterval);
        countdownInterval = null;
      }
      refreshTimerText();
      if (timer) {
        countdownInterval = setInterval(refreshTimerText, 500);
      }
    },
    setVisible(visible) {
      host.style.display = visible ? "block" : "none";
      if (visible) startGl();
      else stopGl();
    },
    dispose() {
      clearHideTimer();
      if (countdownInterval) clearInterval(countdownInterval);
      document.removeEventListener("visibilitychange", onVis);
      window.removeEventListener("resize", onResize);
      canvas.removeEventListener("pointerdown", onPointerDown);
      canvas.removeEventListener("pointermove", onPointerMove);
      canvas.removeEventListener("pointerup", onPointerUp);
      canvas.removeEventListener("keydown", onKeyDown);
      linkBtn.removeEventListener("click", onLinkClick);
      stopGl();
      wrap.remove();
    },
  };
}
