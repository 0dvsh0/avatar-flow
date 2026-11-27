/// AudioWorklet processor: granular pitch shifter (window 20 ms, lookahead <= 30 ms).
import { GranularPitchShifter } from "./pitchShifterCore";

declare const sampleRate: number;
declare class AudioWorkletProcessor {
  readonly port: MessagePort;
}
declare function registerProcessor(
  name: string,
  ctor: new (options?: unknown) => AudioWorkletProcessor,
): void;

const WINDOW_MS = 20;

class PitchShiftProcessor extends AudioWorkletProcessor {
  private shifters: GranularPitchShifter[] = [];

  static get parameterDescriptors() {
    return [
      { name: "semitones", defaultValue: 0, minValue: -24, maxValue: 24, automationRate: "k-rate" },
    ];
  }

  process(
    inputs: Float32Array[][],
    outputs: Float32Array[][],
    parameters: Record<string, Float32Array>,
  ): boolean {
    const input = inputs[0];
    const output = outputs[0];
    if (!output) return true;
    const semitones = parameters["semitones"]?.[0] ?? 0;
    for (let ch = 0; ch < output.length; ch++) {
      const out = output[ch];
      if (!out) continue;
      const inp = input?.[ch] ?? input?.[0];
      if (!inp) {
        out.fill(0);
        continue;
      }
      let shifter = this.shifters[ch];
      if (!shifter) {
        shifter = new GranularPitchShifter(Math.round((WINDOW_MS / 1000) * sampleRate));
        this.shifters[ch] = shifter;
      }
      shifter.process(inp, out, semitones);
    }
    return true;
  }
}

registerProcessor("pitch-shift", PitchShiftProcessor as never);
