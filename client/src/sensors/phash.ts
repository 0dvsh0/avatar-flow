/**
 * 64-bit DCT perceptual hash (Requirement 35.3). Pure functions only; no DOM access.
 * Input is a 32x32 grayscale image; the hash is the sign of the top-left 8x8 DCT block against its median.
 */

export const PHASH_SIZE = 32;
export const PHASH_BLOCK = 8;

const COS: Float64Array = (() => {
  // COS[u * N + x] = cos((2x+1) u pi / 2N)
  const t = new Float64Array(PHASH_BLOCK * PHASH_SIZE);
  for (let u = 0; u < PHASH_BLOCK; u++) {
    for (let x = 0; x < PHASH_SIZE; x++) {
      t[u * PHASH_SIZE + x] = Math.cos(((2 * x + 1) * u * Math.PI) / (2 * PHASH_SIZE));
    }
  }
  return t;
})();

/** Convert RGBA pixels (length 4*n) to luminance values. */
export function rgbaToGray(rgba: ArrayLike<number>): Float64Array {
  const n = Math.floor(rgba.length / 4);
  const out = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    out[i] = 0.299 * rgba[i * 4]! + 0.587 * rgba[i * 4 + 1]! + 0.114 * rgba[i * 4 + 2]!;
  }
  return out;
}

/** Compute the 64-bit hash of a 32x32 grayscale image (row-major, length 1024). */
export function phashFromGray(gray: ArrayLike<number>): bigint {
  const N = PHASH_SIZE;
  if (gray.length !== N * N) {
    throw new RangeError(`phashFromGray expects ${N * N} samples, got ${gray.length}`);
  }
  // Row pass: tmp[y][u] for u < 8.
  const tmp = new Float64Array(N * PHASH_BLOCK);
  for (let y = 0; y < N; y++) {
    for (let u = 0; u < PHASH_BLOCK; u++) {
      let s = 0;
      for (let x = 0; x < N; x++) s += gray[y * N + x]! * COS[u * N + x]!;
      tmp[y * PHASH_BLOCK + u] = s;
    }
  }
  // Column pass: coef[v][u].
  const coef = new Float64Array(PHASH_BLOCK * PHASH_BLOCK);
  for (let v = 0; v < PHASH_BLOCK; v++) {
    for (let u = 0; u < PHASH_BLOCK; u++) {
      let s = 0;
      for (let y = 0; y < N; y++) s += tmp[y * PHASH_BLOCK + u]! * COS[v * N + y]!;
      coef[v * PHASH_BLOCK + u] = s;
    }
  }
  // Median of the 63 AC coefficients.
  const ac = Array.from(coef).slice(1).sort((a, b) => a - b);
  const median = ac[31]!;
  let hash = 0n;
  for (let i = 0; i < 64; i++) {
    hash = (hash << 1n) | (coef[i]! > median ? 1n : 0n);
  }
  return hash;
}

/** Hamming distance between two 64-bit hashes. */
export function hammingDistance(a: bigint, b: bigint): number {
  let x = (a ^ b) & 0xffffffffffffffffn;
  let count = 0;
  while (x !== 0n) {
    x &= x - 1n;
    count++;
  }
  return count;
}
