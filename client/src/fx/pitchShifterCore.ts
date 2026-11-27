/**
 * Granular (delay-line modulation) pitch shifter, pure and testable.
 * Two read taps sweep through a circular buffer with a half-window phase offset
 * and are blended with a sine-squared window. Max added delay is `windowSamples`.
 */
export class GranularPitchShifter {
  private readonly buffer: Float32Array;
  private readonly mask: number;
  private writeIndex = 0;
  private phase = 0; // [0,1)
  private readonly windowSamples: number;

  constructor(windowSamples: number) {
    this.windowSamples = Math.max(2, Math.floor(windowSamples));
    let size = 1;
    while (size < this.windowSamples * 2 + 4) size <<= 1;
    this.buffer = new Float32Array(size);
    this.mask = size - 1;
  }

  get maxDelaySamples(): number {
    return this.windowSamples;
  }

  private read(delay: number): number {
    const pos = this.writeIndex - delay;
    const i0 = Math.floor(pos);
    const frac = pos - i0;
    const a = this.buffer[i0 & this.mask] ?? 0;
    const b = this.buffer[(i0 + 1) & this.mask] ?? 0;
    return a + (b - a) * frac;
  }

  process(input: Float32Array, output: Float32Array, semitones: number): void {
    const ratio = Math.pow(2, (Number.isFinite(semitones) ? semitones : 0) / 12);
    const step = (1 - ratio) / this.windowSamples; // phase advance per sample
    const w = this.windowSamples;
    for (let n = 0; n < input.length; n++) {
      const x = input[n] ?? 0;
      this.buffer[this.writeIndex & this.mask] = Number.isFinite(x) ? x : 0;
      this.writeIndex++;
      const p1 = this.phase;
      const p2 = (this.phase + 0.5) % 1;
      const g1 = Math.sin(Math.PI * p1) ** 2;
      const g2 = 1 - g1; // sin^2(pi p) + sin^2(pi (p+.5)) = 1
      output[n] = g1 * this.read(p1 * w + 1) + g2 * this.read(p2 * w + 1);
      let next = this.phase + step;
      next -= Math.floor(next);
      this.phase = next;
    }
  }
}
