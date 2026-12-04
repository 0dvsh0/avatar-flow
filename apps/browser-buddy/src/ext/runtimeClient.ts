/** Thin client for the local Runtime's /buddy/* and /memory/episodic/* endpoints. */
import type { ChatRequest } from "../tools/execute.js";

export interface MemorySearchHit {
  sessionId: string;
  takeaway: string;
  score: number;
}

export class RuntimeClient {
  constructor(private readonly baseUrl: string) {}

  private url(path: string): string {
    return this.baseUrl.replace(/\/$/u, "") + path;
  }

  /** 16 kHz mono float32 PCM -> transcript (whisper.cpp, language auto-detected). */
  async asr(pcm: Float32Array): Promise<{ text: string; language: string }> {
    const body = new Blob([pcm.slice().buffer as ArrayBuffer]);
    const r = await fetch(this.url("/buddy/asr"), { method: "POST", body });
    if (!r.ok) throw new Error(`ASR ${r.status}`);
    return (await r.json()) as { text: string; language: string };
  }

  /** Text -> WAV bytes, routed to the TTS engine for the text's language. */
  async tts(text: string): Promise<ArrayBuffer> {
    const r = await fetch(this.url("/buddy/tts"), {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ text }),
    });
    if (!r.ok) throw new Error(`TTS ${r.status}`);
    return r.arrayBuffer();
  }

  async chat(req: ChatRequest): Promise<string> {
    const r = await fetch(this.url("/buddy/chat"), {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        text: req.text,
        ...(req.page ? { page: req.page.slice(0, 6000) } : {}),
        ...(req.facts ? { facts: req.facts.slice(0, 1200) } : {}),
        ...(req.history ? { history: req.history.slice(-6) } : {}),
      }),
    });
    if (!r.ok) throw new Error(`CHAT ${r.status}`);
    const j = (await r.json()) as { spoken_text?: string };
    if (!j.spoken_text) throw new Error("CHAT empty");
    return j.spoken_text;
  }

  async commitMemory(sessionId: string, takeaways: string[]): Promise<boolean> {
    try {
      const r = await fetch(this.url("/memory/episodic/commit"), {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ sessionId, takeaways }),
      });
      return r.ok;
    } catch {
      return false;
    }
  }

  async queryMemory(queryText: string, k = 4): Promise<MemorySearchHit[]> {
    try {
      const r = await fetch(this.url("/memory/episodic/topk"), {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ queryText, k }),
      });
      if (!r.ok) return [];
      const j = (await r.json()) as { hits?: Array<{ sessionId?: unknown; takeaway?: unknown; score?: unknown }> };
      if (!Array.isArray(j.hits)) return [];
      return j.hits
        .filter((x) => typeof x.sessionId === "string" && typeof x.takeaway === "string")
        .map((x) => ({
          sessionId: x.sessionId as string,
          takeaway: x.takeaway as string,
          score: typeof x.score === "number" ? x.score : 0,
        }));
    } catch {
      return [];
    }
  }

  async health(): Promise<boolean> {
    try {
      return (await fetch(this.url("/health"))).ok;
    } catch {
      return false;
    }
  }
}
