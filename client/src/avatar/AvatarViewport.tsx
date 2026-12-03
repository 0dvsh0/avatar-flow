/**
 * `<AvatarViewport />` (core-glsl-multilingual Req 6): the Client_Shell's only WebGL2 surface.
 * It replaces the old WebRTC `<video>` avatar. The face is a GLSL body supplied by the App_Plugin
 * (`plugin.avatar`) or the default studio face; the Avatar_Engine supplies clamped uniforms at a
 * locked 60 FPS. Pointer movement steers the pupils.
 */
import type { AvatarEngine } from "@avatar-flow/core";
import { STUDIO_FACE, mountAvatar, type MountedAvatar, type PortraitAnchors } from "@avatar-flow/avatar-gl";
import { useEffect, useRef, useState } from "react";
import styles from "./avatarViewport.module.css";

export interface AvatarViewportProps {
  engine: AvatarEngine;
  faceBody?: string;
  /** Reference portrait sampled by portrait-driven faces. */
  portrait?: Blob | null;
  anchors?: PortraitAnchors;
  /** Audio clock in seconds; `AudioContext.currentTime` when a context is running. */
  clock?: () => number;
  onFps?: (fps: number) => void;
  label?: string;
}

export function AvatarViewport(p: AvatarViewportProps) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const mountedRef = useRef<MountedAvatar | null>(null);
  const clockRef = useRef(p.clock);
  clockRef.current = p.clock;
  const [error, setError] = useState<string | null>(null);
  const face = p.faceBody ?? STUDIO_FACE;

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    setError(null);
    const m = mountAvatar(canvas, p.engine, {
      faceBody: face,
      clock: () => (clockRef.current ? clockRef.current() : performance.now() / 1000),
      onFps: p.onFps,
      onError: (e) => setError(e.message),
    });
    mountedRef.current = m;
    return () => {
      m.dispose();
      mountedRef.current = null;
    };
    // The face body and engine define the GPU program; anything else updates in place.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [p.engine, face]);

  useEffect(() => {
    const m = mountedRef.current;
    if (!m) return;
    if (!p.portrait) {
      m.setPortrait(null, p.anchors);
      return;
    }
    let cancelled = false;
    void createImageBitmap(p.portrait)
      .then((bmp) => {
        if (!cancelled) mountedRef.current?.setPortrait(bmp, p.anchors);
      })
      .catch(() => setError("The portrait could not be decoded."));
    return () => {
      cancelled = true;
    };
  }, [p.portrait, p.anchors, face]);

  return (
    <div className={styles.frame}>
      <canvas ref={canvasRef} className={styles.canvas} role="img" aria-label={p.label ?? "Avatar"} data-avatar-viewport="" />
      {error && (
        <p className={styles.error} role="status">
          Avatar renderer unavailable: {error}
        </p>
      )}
    </div>
  );
}
