/**
 * Framework-neutral mount: binds an {@link AvatarEngine} to a canvas, drives the locked 60 FPS
 * loop and maps pointer movement to gaze. Used by `<AvatarViewport />` in the Client_Shell and by
 * the BrowserBuddy overlay, so both surfaces run the identical render path.
 */
import type { AvatarEngine } from "@avatar-flow/core";
import { FpsMeter, FrameLimiter } from "./loop.js";
import { createAvatarRenderer, type AvatarRenderer, type PortraitAnchors } from "./renderer.js";

export interface MountOptions {
  faceBody: string;
  /** Audio clock source; defaults to `performance.now() / 1000`. */
  clock?: () => number;
  transparent?: boolean;
  onFps?: (fps: number) => void;
  onError?: (err: Error) => void;
  /** Element whose pointer movement steers the gaze; defaults to the window. */
  pointerTarget?: Pick<Window, "addEventListener" | "removeEventListener">;
}

export interface MountedAvatar {
  setPortrait(image: TexImageSource | null, anchors?: PortraitAnchors): void;
  dispose(): void;
}

export function mountAvatar(canvas: HTMLCanvasElement, engine: AvatarEngine, opts: MountOptions): MountedAvatar {
  let renderer: AvatarRenderer | null = null;
  try {
    renderer = createAvatarRenderer(canvas, opts.faceBody, { transparent: opts.transparent ?? false });
  } catch (e) {
    opts.onError?.(e as Error);
  }
  const clock = opts.clock ?? (() => performance.now() / 1000);
  const limiter = new FrameLimiter();
  const meter = new FpsMeter();
  let raf = 0;
  let lastFpsReport = 0;
  const t0 = performance.now();

  const onPointer = (ev: Event) => {
    const e = ev as PointerEvent;
    const r = canvas.getBoundingClientRect();
    if (r.width === 0 || r.height === 0) return;
    const cx = r.left + r.width / 2;
    const cy = r.top + r.height / 2;
    const span = Math.max(r.width, r.height);
    engine.handle({ type: "POINTER", x: ((e.clientX - cx) / span) * 2, y: (-(e.clientY - cy) / span) * 2 });
  };
  const pointerTarget = opts.pointerTarget ?? window;
  pointerTarget.addEventListener("pointermove", onPointer);

  const frame = (nowMs: number) => {
    raf = requestAnimationFrame(frame);
    if (!renderer || !limiter.shouldRender(nowMs)) return;
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    renderer.resize(canvas.clientWidth * dpr, canvas.clientHeight * dpr);
    const uniforms = engine.tick(clock());
    renderer.render(uniforms, (nowMs - t0) / 1000);
    const fps = meter.frame(nowMs);
    if (opts.onFps && nowMs - lastFpsReport > 1000) {
      lastFpsReport = nowMs;
      opts.onFps(fps);
    }
  };
  raf = requestAnimationFrame(frame);

  return {
    setPortrait(image, anchors) {
      renderer?.setPortrait(image, anchors);
    },
    dispose() {
      cancelAnimationFrame(raf);
      pointerTarget.removeEventListener("pointermove", onPointer);
      renderer?.dispose();
      renderer = null;
    },
  };
}
