/**
 * BrowserBuddy (App 2) live web showcase at `/app/browser-buddy`.
 *
 * Pure avatar-only UI: disembodied procedural WebGL2 clay mouth + comic speech bubble above its
 * head, floating over a scrollable Twitter/X-style context feed. Zero chat logs, zero text input.
 */
import {
  BuddyBrain,
  createMemoryBridge,
  extractSiteContext,
  mountComicMouthOverlay,
  reminderAnnouncement,
  ReminderScheduler,
  ReminderStore,
  RuntimeClient,
  Speaker,
  UtteranceDetector,
  type KeyValueStore,
} from "@avatar-flow/app-browser-buddy";
import { AvatarEngine } from "@avatar-flow/core";
import { useEffect, useRef, useState } from "react";
import { BUDDY_CAPTURE_PROCESSOR } from "../sensors/audio/buddy-capture.worklet";
import styles from "../styles/browserBuddy.module.css";

interface SamplePost {
  id: string;
  name: string;
  handle: string;
  time: string;
  permalink: string;
  text: string;
}

const SAMPLE_FEED: readonly SamplePost[] = [
  {
    id: "p1",
    name: "Andrej Karpathy",
    handle: "@karpathy",
    time: "2h",
    permalink: "https://x.com/karpathy/status/189900112233",
    text: "KV cache quantization + prefix caching cuts first-token latency dramatically on 4B local models running inside 8 GB VRAM.",
  },
  {
    id: "p2",
    name: "React",
    handle: "@reactjs",
    time: "4h",
    permalink: "https://x.com/reactjs/status/189900223344",
    text: "React Compiler 1.0 automatically memoizes components and hooks without manual useMemo clutter in hot UI trees.",
  },
  {
    id: "p3",
    name: "Simon Willison",
    handle: "@simonw",
    time: "6h",
    permalink: "https://x.com/simonw/status/189900334455",
    text: "Local SQLite with MiniLM-L6-v2 embeddings fits personal semantic memory in 90 MB on disk — instant recall with zero cloud APIs.",
  },
  {
    id: "p4",
    name: "Kelsey Hightower",
    handle: "@kelseyhightower",
    time: "9h",
    permalink: "https://x.com/kelseyhightower/status/189900445566",
    text: "Production readiness starts with removing moving parts: keep WebRTC ICE local, run deterministic rules before calling an LLM, and fail loudly.",
  },
  {
    id: "p5",
    name: "WebGL Notes",
    handle: "@webglnotes",
    time: "12h",
    permalink: "https://x.com/webglnotes/status/189900556677",
    text: "Procedural SDF clay shading in WebGL2 needs zero sprite assets and scales crisply to Retina DPIs inside an isolated Shadow DOM.",
  },
  {
    id: "p6",
    name: "Guillermo Rauch",
    handle: "@rauchg",
    time: "14h",
    permalink: "https://x.com/rauchg/status/189900667788",
    text: "Sub-second UI feedback beats heavyweight modal dashboards every time — keep controls anchored right where attention already lives.",
  },
  {
    id: "p7",
    name: "Chrome Developers",
    handle: "@ChromiumDev",
    time: "16h",
    permalink: "https://x.com/ChromiumDev/status/189900778899",
    text: "Manifest V3 offscreen documents let voice assistants keep mic capture and AudioWorklets isolated from third-party page CSPs.",
  },
  {
    id: "p8",
    name: "swyx",
    handle: "@swyx",
    time: "18h",
    permalink: "https://x.com/swyx/status/189900889900",
    text: "ADHD capture rule: if saving an interesting tweet takes more than one spoken phrase, the thought is already gone.",
  },
  {
    id: "p9",
    name: "Kokoro Voice Lab",
    handle: "@kokorotts",
    time: "1d",
    permalink: "https://x.com/kokorotts/status/189900990011",
    text: "82M-parameter local acoustic synthesis hits real-time RTF on consumer hardware with clean phoneme timing for claymation lip-sync.",
  },
];

function createBrowserKvStore(): KeyValueStore {
  return {
    async get(key) {
      try {
        const raw = localStorage.getItem(key);
        return raw ? (JSON.parse(raw) as unknown) : undefined;
      } catch {
        return undefined;
      }
    },
    async set(key, value) {
      try {
        localStorage.setItem(key, JSON.stringify(value));
      } catch {
        /* ignore quota errors */
      }
    },
  };
}

export function BrowserBuddyPage() {
  const hostRef = useRef<HTMLDivElement | null>(null);
  const [highlightedUrl, setHighlightedUrl] = useState<string | null>(null);

  useEffect(() => {
    const prevTitle = document.title;
    document.title = "BrowserBuddy — Clay Mouth Companion | Avatar Flow";
    return () => {
      document.title = prevTitle;
    };
  }, []);

  useEffect(() => {
    const host = hostRef.current;
    if (!host) return;

    const kv = createBrowserKvStore();
    const runtime = new RuntimeClient("");
    const engine = new AvatarEngine();
    const speaker = new Speaker(runtime, engine, (c) => {
      widget.setBubble(c.text, { actionLink: pendingAction });
    });

    const timersMap = new Map<string, ReturnType<typeof setTimeout>>();
    const history: Array<{ role: "user" | "buddy"; text: string }> = [];
    const mem = createMemoryBridge(runtime, kv);
    let pendingAction: { label: string; url: string } | undefined;

    const webAlarms = {
      create(name: string, info: { when: number }) {
        const prev = timersMap.get(name);
        if (prev) clearTimeout(prev);
        const delay = Math.max(200, info.when - Date.now());
        timersMap.set(
          name,
          setTimeout(() => {
            timersMap.delete(name);
            void (async () => {
              const r = await scheduler.fire(name);
              if (!r) return;
              const line = reminderAnnouncement(r);
              pendingAction = undefined;
              await syncTimerPill();
              engine.handle({ type: "EMOTION", emotion: r.kind === "timer" ? "impressed" : "curious", intensity: 0.85 });
              widget.setBubble(line);
              try {
                await speaker.say(line, `alarm-${r.id}`, { chime: true });
              } catch {
                speaker.playChime();
              }
            })();
          }, delay),
        );
      },
      clear(name: string) {
        const t = timersMap.get(name);
        if (t) {
          clearTimeout(t);
          timersMap.delete(name);
        }
      },
    };

    const scheduler = new ReminderScheduler(new ReminderStore(kv), webAlarms, () => Date.now(), true);

    const brain = new BuddyBrain({
      now: () => Date.now(),
      reminders: scheduler,
      captureContext: async () =>
        extractSiteContext(document, window.location.href, new Date(), {
          innerHeight: window.innerHeight,
          selectionText: window.getSelection()?.toString(),
          scrollY: window.scrollY,
          docHeight: document.documentElement.scrollHeight,
        }),
      saveNote: (note, emb) => mem.saveNote(note, emb),
      recallNotes: (q, limit) => mem.recallNotes(q, limit),
      chat: (req) => runtime.chat({ ...req, history: history.slice(-6) }),
    });
    brain.start();
    void scheduler.restore().then(({ overdue }) => {
      for (const r of overdue) {
        void scheduler.fire(`buddy-reminder:${r.id}`);
      }
      return syncTimerPill();
    });

    async function syncTimerPill(): Promise<void> {
      const pending = await scheduler.listPending();
      const next = pending.find((r) => (r.kind ?? "reminder") === "timer") ?? null;
      widget.setTimer(next ? { label: next.message || "Timer", fireAt: next.fireAt } : null);
    }

    let micCtx: AudioContext | null = null;
    let micStream: MediaStream | null = null;
    let micNode: AudioWorkletNode | null = null;
    let listening = false;
    let disposed = false;

    const stopListening = () => {
      listening = false;
      widget.setListening(false);
      if (micNode) {
        micNode.port.onmessage = null;
        micNode.disconnect();
        micNode = null;
      }
      micStream?.getTracks().forEach((t) => t.stop());
      micStream = null;
      if (micCtx) {
        void micCtx.close();
        micCtx = null;
      }
    };

    const respondToUtterance = async (text: string) => {
      if (disposed) return;
      widget.setListening(false);
      const turn = await brain.handleUtterance(text);
      if (!turn || disposed) return;
      history.push({ role: "user", text }, { role: "buddy", text: turn.spoken });
      while (history.length > 12) history.shift();
      await syncTimerPill();
      pendingAction = turn.actionLink;
      engine.handle({ type: "EMOTION", emotion: turn.emotion, intensity: turn.intensity });
      try {
        await speaker.say(turn.spoken, turn.turnId);
      } catch {
        widget.setBubble(turn.spoken, { actionLink: turn.actionLink });
      }
      if (listening && !disposed) {
        engine.handle({ type: "LISTENING", active: true });
      }
    };

    const toggleMic = async () => {
      if (listening) {
        stopListening();
        return;
      }
      try {
        const stream = await navigator.mediaDevices.getUserMedia({
          audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true, autoGainControl: true },
        });
        if (disposed) {
          stream.getTracks().forEach((t) => t.stop());
          return;
        }
        const ac = new AudioContext({ sampleRate: 16_000 });
        await ac.audioWorklet.addModule(new URL("../sensors/audio/buddy-capture.worklet.ts", import.meta.url));
        const src = ac.createMediaStreamSource(stream);
        const node = new AudioWorkletNode(ac, BUDDY_CAPTURE_PROCESSOR, { numberOfInputs: 1, numberOfOutputs: 0 });
        const detector = new UtteranceDetector();
        node.port.onmessage = (ev: MessageEvent<Float32Array>) => {
          for (const e of detector.push(ev.data)) {
            if (e.type === "speech_start") {
              if (speaker.speaking) {
                speaker.interrupt();
                brain.interrupt();
              }
              widget.setListening(true);
            } else if (e.type === "speech_end") {
              void runtime
                .asr(e.pcm)
                .then((r) => (r.text.trim() ? respondToUtterance(r.text.trim()) : widget.setListening(listening)))
                .catch(() => widget.setBubble("My local brain is napping. Wake it up with pnpm dev."));
            }
          }
        };
        src.connect(node);
        micCtx = ac;
        micStream = stream;
        micNode = node;
        listening = true;
        widget.setListening(true);
      } catch {
        stopListening();
        widget.setBubble("I can't hear you! Allow the microphone and try again.");
      }
    };

    const widget = mountComicMouthOverlay({
      host,
      root: host,
      engine,
      clock: () => speaker.ctx.currentTime,
      onToggleMic: () => void toggleMic(),
      onOpenUrl: (url) => {
        const target = document.querySelector(`[data-post-url="${CSS.escape(url)}"]`);
        if (target) {
          target.scrollIntoView({ behavior: "smooth", block: "center" });
          setHighlightedUrl(url);
          setTimeout(() => setHighlightedUrl((cur) => (cur === url ? null : cur)), 2400);
        } else {
          window.open(url, "_blank", "noopener,noreferrer");
        }
      },
    });

    const onKey = (e: KeyboardEvent) => {
      if (e.altKey && !e.ctrlKey && !e.metaKey && e.key.toLowerCase() === "b") {
        e.preventDefault();
        void toggleMic();
      }
    };
    window.addEventListener("keydown", onKey);
    void syncTimerPill();

    return () => {
      disposed = true;
      window.removeEventListener("keydown", onKey);
      stopListening();
      for (const t of timersMap.values()) clearTimeout(t);
      timersMap.clear();
      speaker.interrupt();
      widget.dispose();
    };
  }, []);

  return (
    <main className={styles.stage}>
      <div className={styles.hint}>Click the clay mouth or press Alt+B to talk · Scroll &amp; say &ldquo;Remember this post&rdquo;</div>
      <section className={styles.feed} aria-label="Sample feed context">
        {SAMPLE_FEED.map((p) => (
          <article
            key={p.id}
            data-testid="tweet"
            data-post-url={p.permalink}
            data-buddy-post={p.id}
            className={`${styles.post} ${highlightedUrl === p.permalink ? styles.postHighlight : ""}`}
          >
            <div className={styles.postHead}>
              <div data-testid="User-Name">
                <span className={styles.author}>{p.name}</span>
                <span className={styles.handle}>{p.handle}</span>
              </div>
              <a href={p.permalink} className={styles.timeLink} target="_blank" rel="noopener noreferrer">
                {p.time}
              </a>
            </div>
            <p data-testid="tweetText" className={styles.body}>
              {p.text}
            </p>
          </article>
        ))}
      </section>
      <div ref={hostRef} className={styles.mouthHost} />
    </main>
  );
}
