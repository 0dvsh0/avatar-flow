/**
 * Runtime HTTP client (Requirements 9.11-9.13, 31.3, 31.5).
 *
 * Every call is bounded by a timeout. Errors carry the Runtime `code` (or a client-side code such as
 * `TIMEOUT` or `NETWORK`) so the Client_Shell can name the affected input.
 */
export const UPLOAD_TIMEOUT_MS = 10_000;
export const REQUEST_TIMEOUT_MS = 10_000;

export type UploadKind = "portrait" | "voice" | "frame";

export class ApiError extends Error {
  constructor(
    readonly code: string,
    readonly status: number,
    message?: string,
  ) {
    super(message ?? code);
    this.name = "ApiError";
  }
}

export interface ApiOptions {
  baseUrl?: string;
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
  log?: (event: string, fields: Record<string, unknown>) => void;
}

export interface CreateSessionRequest {
  app_id: string;
  persona: unknown;
  portrait_sha256?: string;
  voice_sha256?: string;
}

export interface SdpDescription {
  sdp: string;
  type: "offer" | "answer";
}

async function request(
  method: string,
  path: string,
  init: { body?: BodyInit; headers?: Record<string, string> },
  opts: ApiOptions,
  defaultTimeout: number,
): Promise<unknown> {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), opts.timeoutMs ?? defaultTimeout);
  try {
    let res: Response;
    try {
      res = await (opts.fetchImpl ?? fetch)(`${opts.baseUrl ?? ""}${path}`, {
        method,
        body: init.body,
        headers: init.headers,
        signal: ctrl.signal,
      });
    } catch (e) {
      if (ctrl.signal.aborted) throw new ApiError("TIMEOUT", 0, "request timed out");
      throw new ApiError("NETWORK", 0, e instanceof Error ? e.message : "network error");
    }
    let json: unknown = null;
    try {
      json = await res.json();
    } catch {
      json = null;
    }
    if (!res.ok) {
      const code =
        typeof json === "object" && json !== null && typeof (json as { code?: unknown }).code === "string"
          ? (json as { code: string }).code
          : `HTTP_${res.status}`;
      throw new ApiError(code, res.status);
    }
    return json;
  } finally {
    clearTimeout(timer);
  }
}

function jsonInit(value: unknown): { body: string; headers: Record<string, string> } {
  return { body: JSON.stringify(value), headers: { "Content-Type": "application/json" } };
}

export async function createSession(req: CreateSessionRequest, opts: ApiOptions = {}): Promise<string> {
  const json = await request("POST", "/sessions", jsonInit(req), opts, REQUEST_TIMEOUT_MS);
  const id = (json as { session_id?: unknown } | null)?.session_id;
  if (typeof id !== "string" || id.length === 0) throw new ApiError("BAD_RESPONSE", 200);
  return id;
}

export async function sendOffer(
  sessionId: string,
  offer: SdpDescription,
  opts: ApiOptions = {},
): Promise<SdpDescription> {
  const json = await request(
    "POST",
    `/sessions/${encodeURIComponent(sessionId)}/offer`,
    jsonInit({ sdp: offer.sdp, type: offer.type }),
    opts,
    REQUEST_TIMEOUT_MS,
  );
  const a = json as { sdp?: unknown; type?: unknown } | null;
  if (!a || typeof a.sdp !== "string" || a.type !== "answer") throw new ApiError("BAD_RESPONSE", 200);
  return { sdp: a.sdp, type: "answer" };
}

export async function endSession(sessionId: string, opts: ApiOptions = {}): Promise<void> {
  await request("DELETE", `/sessions/${encodeURIComponent(sessionId)}`, {}, opts, REQUEST_TIMEOUT_MS);
}

/** Uploads raw bytes and returns the content hash. Rejects with `ApiError` (`TIMEOUT` after 10 s). */
export async function uploadBytes(kind: UploadKind, bytes: Blob | ArrayBuffer, opts: ApiOptions = {}): Promise<string> {
  const contentType = bytes instanceof Blob && bytes.type ? bytes.type : "application/octet-stream";
  const json = await request(
    "POST",
    `/uploads/${kind}`,
    { body: bytes, headers: { "Content-Type": contentType } },
    opts,
    UPLOAD_TIMEOUT_MS,
  );
  const sha = (json as { sha256?: unknown } | null)?.sha256;
  if (typeof sha !== "string" || sha.length === 0) throw new ApiError("BAD_RESPONSE", 200);
  return sha;
}

export type UploadOutcome = { ok: true; sha256: string } | { ok: false; code: string };

/**
 * 9.11-9.13: uploads over HTTP, then calls `sendReference(sha256)` exactly once on success. The reference
 * carries only the hash, never image bytes. On failure or timeout no reference is sent and an error is logged.
 */
export async function uploadWithReference(
  kind: UploadKind,
  bytes: Blob | ArrayBuffer,
  sendReference: (sha256: string) => void,
  opts: ApiOptions = {},
): Promise<UploadOutcome> {
  let sha256: string;
  try {
    sha256 = await uploadBytes(kind, bytes, opts);
  } catch (e) {
    const code = e instanceof ApiError ? e.code : "UPLOAD_FAILED";
    opts.log?.("UPLOAD_FAILED", { kind, code });
    return { ok: false, code };
  }
  sendReference(sha256);
  return { ok: true, sha256 };
}

// ---------------------------------------------------------------------------
// Error mapping (31.3)
// ---------------------------------------------------------------------------

export type AffectedInput = "portrait" | "voice" | "session";

export interface MappedError {
  input: AffectedInput;
  code: string;
  message: string;
}

const MEANINGS: Record<string, { input: AffectedInput; text: string }> = {
  UNSUPPORTED_IMAGE: { input: "portrait", text: "the file is not a supported image" },
  IMAGE_TOO_LARGE: { input: "portrait", text: "the image is too large" },
  IMAGE_TOO_SMALL: { input: "portrait", text: "the image is too small" },
  NO_FACE: { input: "portrait", text: "no face was found in the image" },
  MULTIPLE_FACES: { input: "portrait", text: "more than one face was found in the image" },
  UNSUPPORTED_AUDIO: { input: "voice", text: "the file is not a supported audio format" },
  AUDIO_TOO_LARGE: { input: "voice", text: "the audio file is too large" },
  VOICE_DURATION_OUT_OF_RANGE: { input: "voice", text: "the recording length is outside the allowed range" },
  UNKNOWN_APP: { input: "session", text: "the app is not registered with the runtime" },
  INVALID_PERSONA: { input: "session", text: "the selected persona was rejected" },
  SESSION_BUSY: { input: "session", text: "another session is already active" },
  NOT_READY: { input: "session", text: "the runtime is still loading its models" },
  SESSION_NOT_FOUND: { input: "session", text: "the session no longer exists" },
  TIMEOUT: { input: "session", text: "the runtime did not answer in time" },
  NETWORK: { input: "session", text: "the runtime could not be reached" },
};

const INPUT_LABEL: Record<AffectedInput, string> = { portrait: "Portrait", voice: "Voice reference", session: "Session" };

/** Names the affected input and the meaning of the code. `fallback` is used for codes with no known input. */
export function mapApiError(code: string, fallback: AffectedInput = "session"): MappedError {
  const known = MEANINGS[code];
  const input = known?.input ?? fallback;
  const text = known?.text ?? `unexpected error (${code})`;
  return { input, code, message: `${INPUT_LABEL[input]}: ${text} [${code}].` };
}
