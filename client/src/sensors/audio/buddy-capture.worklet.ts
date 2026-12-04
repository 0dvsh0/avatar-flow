/** AudioWorklet processor batching 128-sample Web Audio quanta into 512-sample (32 ms at 16 kHz) frames. */
export const BUDDY_CAPTURE_PROCESSOR = "buddy-capture";

declare class AudioWorkletProcessor {
  readonly port: MessagePort;
}
declare function registerProcessor(name: string, ctor: new () => unknown): void;

if (typeof AudioWorkletProcessor !== "undefined" && typeof registerProcessor === "function") {
  class BuddyCaptureProcessor extends AudioWorkletProcessor {
    private buf = new Float32Array(512);
    private n = 0;

    process(inputs: Float32Array[][]): boolean {
      const ch = inputs[0]?.[0];
      if (!ch) return true;
      for (let i = 0; i < ch.length; i++) {
        this.buf[this.n++] = ch[i]!;
        if (this.n === this.buf.length) {
          this.port.postMessage(this.buf.slice());
          this.n = 0;
        }
      }
      return true;
    }
  }

  registerProcessor(BUDDY_CAPTURE_PROCESSOR, BuddyCaptureProcessor as unknown as new () => unknown);
}
