/**
 * One Avatar_Engine per mounted shell, wired to the Runtime's audio stream and Channel_Messages.
 * The audio clock is the `AudioContext` that analyses the remote speech, so visemes, energy and
 * playback share one time base.
 */
import { AvatarEngine, type AppPlugin, type ChannelMessage } from "@avatar-flow/core";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { AvatarLipSync, attachSpeechEnergy } from "./lipSync";

export interface AvatarRig {
  engine: AvatarEngine;
  clock: () => number;
  /** Forward every Channel_Message here. */
  onMessage(m: ChannelMessage): void;
  faceBody: string | undefined;
  fps: number | null;
  setFps(fps: number): void;
}

export function useAvatarRig(
  plugin: Pick<AppPlugin<unknown>, "avatar">,
  audioStream: MediaStream | null,
  tension: number | null | undefined,
  faceKey?: string,
): AvatarRig {
  const engine = useMemo(() => new AvatarEngine(), []);
  const ctxRef = useRef<AudioContext | null>(null);
  const clock = useCallback(() => ctxRef.current?.currentTime ?? performance.now() / 1000, []);
  const lip = useMemo(() => new AvatarLipSync(engine, clock), [engine, clock]);
  const [fps, setFps] = useState<number | null>(null);

  useEffect(() => {
    if (!audioStream || typeof AudioContext === "undefined") return;
    const ctx = new AudioContext();
    ctxRef.current = ctx;
    const dispose = attachSpeechEnergy(ctx, audioStream, engine);
    return () => {
      dispose();
      ctxRef.current = null;
      void ctx.close();
    };
  }, [audioStream, engine]);

  useEffect(() => {
    if (typeof tension === "number") lip.setTension(tension);
  }, [tension, lip]);

  const avatar = plugin.avatar;
  const key = faceKey ?? avatar?.selectFace?.() ?? avatar?.defaultFace;
  const faceBody = avatar ? (avatar.faces[key ?? ""] ?? avatar.faces[avatar.defaultFace]) : undefined;

  return { engine, clock, onMessage: (m) => lip.handleMessage(m), faceBody, fps, setFps };
}
