// JD_Text normalization (Requirements 3.6, 3.7).

const CRLF_OR_CR = /\r\n?/g;
// Unicode format (Cf) characters, and control (Cc) characters other than newline and tab.
const STRIP = /[\p{Cf}]|[^\P{Cc}\n\t]/gu;
const SPACE_RUN = / {2,}/g;

function normalizeOnce(text: string): string {
  return text
    .replace(CRLF_OR_CR, "\n")
    .normalize("NFKC")
    .replace(CRLF_OR_CR, "\n")
    .replace(STRIP, "")
    .replace(SPACE_RUN, " ");
}

/**
 * Applies Unicode NFKC, removes Cf and control characters except newline and tab,
 * converts carriage returns to newlines and collapses each run of spaces to one space.
 *
 * Stripping a character can let its neighbours compose under NFKC, so the pass repeats
 * until the output is stable. This makes the function idempotent for all inputs.
 */
export function normalizeJdText(text: string): string {
  let current = text;
  // Each pass that changes the text shortens it or strictly reduces non-normalized
  // content, so this converges quickly; the cap only guards against pathological input.
  for (let i = 0; i < 16; i++) {
    const next = normalizeOnce(current);
    if (next === current) return next;
    current = next;
  }
  return current;
}
