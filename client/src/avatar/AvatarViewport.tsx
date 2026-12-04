/**
 * `<AvatarViewport />` (core-glsl-multilingual Req 6): the Client_Shell's only WebGL2 surface.
 * Supports both standard shader faces (`faceBody`) and the Valak 3D Relief shader (`reliefPortraitUrl`).
 */
import type { AvatarEngine } from "@avatar-flow/core";
import {
  STUDIO_FACE,
  mountAvatar,
  mountValakRelief,
  type FormantLipSample,
  type MountedAvatar,
  type MountedValakRelief,
  type PortraitAnchors,
} from "@avatar-flow/avatar-gl";
import { useEffect, useRef, useState } from "react";
import styles from "./avatarViewport.module.css";

export interface AvatarViewportProps {
  engine: AvatarEngine;
  faceBody?: string;
  /** When set, renders the 3D sculpted Valak Relief WebGL2 pipeline with chiaroscuro lighting & 8-channel mouth rig. */
  reliefPortraitUrl?: string;
  /** Live pre-reverb audio formant sampler for zero-drift Valak Relief lip sync. */
  sampleAudioLipSync?: () => FormantLipSample | null;
  /** Reference portrait sampled by standard portrait-driven faces. */
  portrait?: Blob | null;
  anchors?: PortraitAnchors;
  /** Audio clock in seconds; `AudioContext.currentTime` when a context is running. */
  clock?: () => number;
  onFps?: (fps: number) => void;
  onPortraitReady?: () => void;
  label?: string;
  className?: string;
}

export function AvatarViewport(p: AvatarViewportProps) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const mountedRef = useRef<MountedAvatar | MountedValakRelief | null>(null);
  const clockRef = useRef(p.clock);
  clockRef.current = p.clock;
  const lipRef = useRef(p.sampleAudioLipSync);
  lipRef.current = p.sampleAudioLipSync;
  const readyRef = useRef(p.onPortraitReady);
  readyRef.current = p.onPortraitReady;
  const [error, setError] = useState<string | null>(null);
  const face = p.faceBody ?? STUDIO_FACE;
  const reliefUrl = p.reliefPortraitUrl;

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    setError(null);
    if (reliefUrl) {
      const m = mountValakRelief(canvas, p.engine, {
        portraitUrl: reliefUrl,
        clock: () => (clockRef.current ? clockRef.current() : performance.now() / 1000),
        sampleAudioLipSync: () => (lipRef.current ? lipRef.current() : null),
        onFps: p.onFps,
        onError: (e) => setError(e.message),
        onPortraitReady: () => readyRef.current?.(),
      });
      mountedRef.current = m;
      return () => {
        m.dispose();
        mountedRef.current = null;
      };
    }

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
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [p.engine, face, reliefUrl]);

  useEffect(() => {
    if (reliefUrl) return;
    const m = mountedRef.current;
    if (!m || !("setPortrait" in m)) return;
    if (!p.portrait) {
      m.setPortrait(null, p.anchors);
      return;
    }
    let cancelled = false;
    void createImageBitmap(p.portrait)
      .then((bmp) => {
        const cur = mountedRef.current;
        if (!cancelled && cur && "setPortrait" in cur) cur.setPortrait(bmp, p.anchors);
      })
      .catch(() => setError("The portrait could not be decoded."));
    return () => {
      cancelled = true;
    };
  }, [p.portrait, p.anchors, face, reliefUrl]);

  return (
    <div className={p.className ? `${styles.frame} ${p.className}` : styles.frame}>
      <canvas ref={canvasRef} className={styles.canvas} role="img" aria-label={p.label ?? "Avatar"} data-avatar-viewport="" />
      {error && (
        <p className={styles.error} role="status">
          Avatar renderer unavailable: {error}
        </p>
      )}
    </div>
  );
}
