/**
 * AudioWorklet processor: batches the 128-sample render quanta into 512-sample (32 ms at 16 kHz)
 * Float32 frames for the VAD. Runs in the AudioWorkletGlobalScope.
 */
declare const sampleRate: number;
declare function registerProcessor(name: string, ctor: new () => unknown): void;
declare class AudioWorkletProcessor {
  readonly port: MessagePort;
}

class BuddyCapture extends AudioWorkletProcessor {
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

registerProcessor("buddy-capture", BuddyCapture as unknown as new () => unknown);
void sampleRate;
