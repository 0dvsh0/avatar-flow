/** Microphone capture at 16 kHz mono through an AudioWorklet (`worklet.js`, bundled by the build). */
import { UtteranceDetector, type VadEvent } from "./vad.js";

export interface MicHandle {
  stop(): void;
  detector: UtteranceDetector;
}

export async function startMic(onEvent: (e: VadEvent) => void, onLevel: (rms: number) => void): Promise<MicHandle> {
  const stream = await navigator.mediaDevices.getUserMedia({
    audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true, autoGainControl: true },
  });
  const ctx = new AudioContext({ sampleRate: 16_000 });
  await ctx.audioWorklet.addModule(chrome.runtime.getURL("worklet.js"));
  const src = ctx.createMediaStreamSource(stream);
  const node = new AudioWorkletNode(ctx, "buddy-capture", { numberOfInputs: 1, numberOfOutputs: 0 });
  const detector = new UtteranceDetector(onLevel);
  node.port.onmessage = (ev: MessageEvent<Float32Array>) => {
    for (const e of detector.push(ev.data)) onEvent(e);
  };
  src.connect(node);
  return {
    detector,
    stop() {
      node.port.onmessage = null;
      src.disconnect();
      stream.getTracks().forEach((t) => t.stop());
      void ctx.close();
    },
  };
}
