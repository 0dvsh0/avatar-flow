export type MemoryErrorCode =
  | "INVALID_REVIEW"
  | "OUT_OF_ORDER_REVIEW"
  | "INVALID_LIMIT"
  | "INVALID_TAKEAWAYS"
  | "INVALID_QUERY"
  | "COMMIT_FAILED"
  | "DB_UNAVAILABLE"
  /** Wire-level compare-and-set conflict (409); surfaced only after the single client retry fails. */
  | "STALE";

export class MemoryError extends Error {
  readonly code: MemoryErrorCode;

  constructor(code: MemoryErrorCode, message?: string) {
    super(message ?? code);
    this.name = "MemoryError";
    this.code = code;
  }
}
