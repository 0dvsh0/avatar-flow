// Text_Block normalization (Requirements 3.6, 3.12).

// Unicode format (Cf) characters, and control (Cc) characters other than newline and tab.
const STRIP = /\p{Cf}|[^\P{Cc}\n\t]/gu;
const SPACE_RUN = / {2,}/g;
const MAX_PASSES = 8;

function normalizeOnce(text: string): string {
  // Strip first so that characters separated only by a Cf/Cc character can compose under
  // NFKC, strip again in case NFKC exposes one, and collapse last because NFKC maps
  // compatibility spaces (U+00A0, U+2000..U+200A, U+3000, ...) to U+0020.
  return text.replace(STRIP, "").normalize("NFKC").replace(STRIP, "").replace(SPACE_RUN, " ");
}

/**
 * Applies Unicode NFKC, removes Unicode format (Cf) and control characters except `\n`
 * and `\t`, and collapses each run of spaces to one space (Requirement 3.6).
 *
 * The pass repeats until the output is stable, so the function is idempotent
 * (Requirement 3.12). One pass already reaches the fixed point for all inputs seen in
 * practice; the cap only bounds pathological input.
 */
export function normalizeBlockText(raw: string): string {
  let current = raw;
  for (let i = 0; i < MAX_PASSES; i++) {
    const next = normalizeOnce(current);
    if (next === current) return next;
    current = next;
  }
  return current;
}
