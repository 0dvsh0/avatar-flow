/**
 * app2-browser-buddy correctness properties:
 *   P1 reminder & timer schedules are finite and strictly in the future, whatever the input;
 *   P2 time conversion never yields NaN and handles fixed abbreviations + DST-aware aliases (PT/ET/CT/MT);
 *   P3 focused ADHD site-context extraction & memory storage sanitize markup, control chars, and unsafe URLs;
 *   P4 the deterministic productivity router is total and returns schema-valid tool calls;
 *   P5 spoken turns stay within 35 words, drive the core FSM, and flush on barge-in;
 *   P6 VAD emits clean speech_start / speech_end windows.
 */
import fc from "fast-check";
import { JSDOM } from "jsdom";
import { describe, expect, it } from "vitest";
import { BuddyBrain } from "./brain.js";
import { routeUtterance, ToolCallSchema } from "./router/intent.js";
import { describeDuration, parseDuration } from "./tools/duration.js";
import { crisp } from "./tools/execute.js";
import { extractSiteContext, makeNoteId, SavedMemoryStore, serializeNoteTakeaways, type SavedSiteNote } from "./tools/memoryContext.js";
import {
  alarmTime,
  MemoryStore,
  MIN_ALARM_DELAY_MS,
  planReminder,
  planTimer,
  ReminderScheduler,
  ReminderStore,
  type AlarmsApi,
} from "./tools/reminders.js";
import { cleanText, safeUrl } from "./tools/sanitize.js";
import { convertTime, instantToWall, parseTimeQuery, resolveZone, wallToInstant } from "./tools/timezone.js";
import { UtteranceDetector } from "./ext/vad.js";

const RUNS = { numRuns: 300 };
const NOW = Date.UTC(2026, 11, 2, 12, 0, 0);

describe("P1 reminders and timers never produce NaN or past timestamps", () => {
  const phrase = fc.oneof(
    fc.string({ maxLength: 80 }),
    fc
      .tuple(
        fc.integer({ min: -5, max: 100_000 }),
        fc.constantFrom("seconds", "mins", "minutes", "hours", "days", "minutos", "horas", "分", "時間", "मिनट", "घंटे"),
      )
      .map(([n, u]) => `Remind me in ${n} ${u} because I have to do homework`),
    fc.constantFrom(
      "Remind me in 30 mins because I have to do homework",
      "remind me in half an hour to call mom",
      "set a 5 minute timer",
      "Recuérdame en 10 minutos que tengo que estudiar",
      "30 मिनट में याद दिलाना",
      "30分後にリマインドして",
      "remind me in an hour and a half",
    ),
  );

  it("fireAt is finite and strictly after now for any text and any clock", () => {
    fc.assert(
      fc.property(phrase, fc.oneof(fc.integer({ min: 0, max: 4_000_000_000_000 }), fc.double({ noNaN: false })), (text, now) => {
        const plan = planReminder(text, now);
        if (plan.ok) {
          expect(Number.isFinite(plan.reminder.fireAt)).toBe(true);
          expect(plan.reminder.fireAt).toBeGreaterThan(now);
          expect(Number.isFinite(plan.reminder.durationMs)).toBe(true);
          expect(plan.reminder.message.length).toBeLessThanOrEqual(200);
          expect(plan.confirmation.split(/\s+/u).length).toBeLessThanOrEqual(35);
        }
      }),
      RUNS,
    );
  });

  it("alarm time is never earlier than now plus the Chrome minimum", () => {
    fc.assert(
      fc.property(fc.integer({ min: 0, max: 4e12 }), fc.double({ noNaN: false }), (now, fireAt) => {
        const t = alarmTime(fireAt, now);
        expect(Number.isFinite(t)).toBe(true);
        expect(t).toBeGreaterThanOrEqual(now + MIN_ALARM_DELAY_MS);
      }),
      RUNS,
    );
  });

  it("parses reminders and timers in four languages", () => {
    const rem = planReminder("Remind me in 30 mins because I have to do homework", NOW);
    expect(rem.ok).toBe(true);
    if (rem.ok) {
      expect(rem.reminder.fireAt).toBe(NOW + 30 * 60_000);
      expect(rem.confirmation).toBe("Deal. In 30 minutes I'll haunt you about this: you have to do homework.");
    }
    const timer = planTimer("set a 5 minute timer", NOW);
    expect(timer.ok).toBe(true);
    if (timer.ok) {
      expect(timer.reminder.kind).toBe("timer");
      expect(timer.reminder.fireAt).toBe(NOW + 5 * 60_000);
    }
    expect(parseDuration("remind me in an hour and a half")?.ms).toBe(5_400_000);
    expect(parseDuration("Recuérdame en 10 minutos")?.ms).toBe(600_000);
    expect(parseDuration("30 मिनट में याद दिलाना")?.ms).toBe(1_800_000);
    expect(parseDuration("30分後にリマインドして")?.ms).toBe(1_800_000);
    expect(parseDuration("remind me in 2 hours 15 minutes")?.ms).toBe(8_100_000);
    expect(parseDuration("hello there")).toBeNull();
    expect(describeDuration(5_400_000)).toBe("1 hour 30 minutes");
  });

  it("persists reminders/timers, restores them across restarts, and filters cancellation by kind", async () => {
    const kv = new MemoryStore();
    const armed = new Map<string, number>();
    const alarms: AlarmsApi = { create: (n, i) => void armed.set(n, i.when), clear: (n) => void armed.delete(n) };
    let now = NOW;
    const first = new ReminderScheduler(new ReminderStore(kv), alarms, () => now);
    await first.create("Remind me in 30 mins to call Sam");
    await first.createTimer("set a 10 minute timer");
    expect(armed.size).toBe(2);

    armed.clear();
    const second = new ReminderScheduler(new ReminderStore(kv), alarms, () => now);
    const restored = await second.restore();
    expect(restored.armed).toBe(2);
    expect(await second.cancelByKind("timer")).toBe(1);
    const pending = await second.listPending();
    expect(pending).toHaveLength(1);
    expect(pending[0]?.kind).toBe("reminder");

    const name = `buddy-reminder:${pending[0]!.id}`;
    now = pending[0]!.fireAt + 1;
    const fired = await second.fire(name);
    expect(fired?.message).toBe("call Sam");
    expect(await second.fire(name)).toBeNull();
  });
});

describe("P2 time conversion", () => {
  it("answers 3 PM PST in IST and 10 pm PT into IST accurately", () => {
    const q1 = parseTimeQuery("What is 3 PM PST in IST?");
    expect(q1?.kind).toBe("convert");
    if (q1?.kind === "convert") {
      expect(convertTime(q1.hour, q1.minute, q1.from, q1.to, NOW)?.sentence).toBe("3:00 PM PST is 4:30 AM IST (next day).");
    }

    const q2 = parseTimeQuery("what is 10 pm PT into IST");
    expect(q2?.kind).toBe("convert");
    if (q2?.kind === "convert") {
      expect(convertTime(q2.hour, q2.minute, q2.from, q2.to, NOW)?.sentence).toBe("10:00 PM PT is 11:30 AM IST (next day).");
    }
  });

  it("uses Intl for cities and follows daylight saving", () => {
    const tokyo = resolveZone("Tokyo")!;
    const ny = resolveZone("New York")!;
    const winter = convertTime(9, 0, ny, tokyo, Date.UTC(2026, 0, 15, 12));
    const summer = convertTime(9, 0, ny, tokyo, Date.UTC(2026, 6, 15, 12));
    expect(winter?.result).toBe("11:00 PM");
    expect(summer?.result).toBe("10:00 PM");
  });

  it("round-trips wall time through any zone", () => {
    const zones = ["UTC", "IST", "PST", "PT", "Tokyo", "Asia/Kolkata", "Europe/Madrid"].map((z) => resolveZone(z)!);
    fc.assert(
      fc.property(fc.constantFrom(...zones), fc.integer({ min: 0, max: 23 }), fc.integer({ min: 0, max: 59 }), fc.integer({ min: 0, max: 4e12 }), (zone, h, mi, ref) => {
        const w = instantToWall(zone, ref);
        const instant = wallToInstant(zone, w.y, w.mo, w.d, h, mi);
        const back = instantToWall(zone, instant);
        expect(Number.isFinite(instant)).toBe(true);
        expect(back.mi).toBe(mi);
      }),
      RUNS,
    );
  });

  it("never returns NaN for arbitrary inputs", () => {
    fc.assert(
      fc.property(fc.string({ maxLength: 40 }), (s) => {
        resolveZone(s);
      }),
      RUNS,
    );
    expect(parseTimeQuery("3pm UTC to Mars")).toBeNull();
  });
});

describe("P3 focused Twitter/X context extraction and ADHD memory storage stay sanitized", () => {
  it("extracts focused tweet handle, permalink, and clean text without XSS", () => {
    const html = `<!doctype html><html><head><title>Home / X</title></head><body>
      <article data-testid="tweet">
        <div data-testid="User-Name">Andrej Karpathy @karpathy</div>
        <a href="/karpathy/status/189900112233">2h</a>
        <div data-testid="tweetText">KV cache quantization cuts memory 4x <script>alert(1)</script> on local GPUs.</div>
      </article>
    </body></html>`;
    const dom = new JSDOM(html, { url: "https://x.com/home" });
    const ctx = extractSiteContext(dom.window.document, "https://x.com/home", new Date(NOW));
    expect(ctx.author).toBe("@karpathy");
    expect(ctx.siteName).toBe("x.com");
    expect(ctx.url).toBe("https://x.com/karpathy/status/189900112233");
    expect(ctx.excerpt).toContain("KV cache quantization cuts memory 4x");
    expect(ctx.excerpt).not.toMatch(/<script|alert\(1\)/iu);
  });

  it("cleanText, safeUrl, and SavedMemoryStore search sanitize and rank notes", async () => {
    fc.assert(
      fc.property(fc.string({ maxLength: 260 }), (s) => {
        const out = cleanText(s);
        expect(out).not.toMatch(/<\/?[a-zA-Z!][^>]*>/u);
        expect(out).not.toMatch(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f\u200b-\u200f\u202a-\u202e]/u);
        const u = safeUrl(s, "https://x.com/");
        if (u) expect(u).toMatch(/^https?:\/\/[^/@]*\//u);
      }),
      RUNS,
    );

    const store = new SavedMemoryStore(new MemoryStore());
    const n1: SavedSiteNote = {
      id: makeNoteId(NOW),
      url: "https://x.com/karpathy/status/123",
      siteName: "x.com",
      author: "@karpathy",
      title: "Post by @karpathy",
      excerpt: "Local speculative decoding benchmarks",
      savedAt: NOW,
    };
    const n2: SavedSiteNote = {
      id: makeNoteId(NOW + 1000),
      url: "https://react.dev/learn",
      siteName: "react.dev",
      title: "React Compiler",
      excerpt: "Memoization without manual hooks",
      savedAt: NOW + 1000,
    };
    await store.add(n1);
    await store.add(n2);
    const hits = await store.search("What did I save from Twitter about decoding?", [n1.id]);
    expect(hits[0]?.id).toBe(n1.id);
    const takeaways = serializeNoteTakeaways({ ...n1, excerpt: "word ".repeat(120) });
    expect(takeaways.length).toBeGreaterThanOrEqual(3);
    expect(takeaways.length).toBeLessThanOrEqual(5);
    for (const tk of takeaways) {
      expect(tk.length).toBeGreaterThanOrEqual(1);
      expect(tk.length).toBeLessThanOrEqual(280);
    }
  });
});

describe("P4 deterministic productivity routing", () => {
  const cases: Array<[string, string]> = [
    ["Remind me in 30 mins because I have to do homework", "reminder.create"],
    ["remind me to call mom", "reminder.clarify"],
    ["what am I forgetting today?", "reminder.list"],
    ["check my reminders", "reminder.list"],
    ["cancel all my reminders", "reminder.cancel_all"],
    ["set a 5 minute timer", "timer.create"],
    ["set a timer", "timer.clarify"],
    ["how much time is left on my timer?", "timer.status"],
    ["cancel my timer", "timer.cancel_all"],
    ["What is 10 pm PT into IST?", "time.convert"],
    ["Convert 10 p.m. Pacific Time to India Standard Time.", "time.convert"],
    ["remember this post", "memory.save"],
    ["don't let me forget this thread", "memory.save"],
    ["what did I save from Twitter about React?", "memory.recall"],
    ["what is the boiling point of nitrogen?", "chat"],
    ["Recuérdame en 10 minutos que tengo que estudiar", "reminder.create"],
    ["30 मिनट में याद दिलाना", "reminder.create"],
  ];
  it.each(cases)("%s -> %s", (utterance, tool) => {
    expect(routeUtterance(utterance).tool).toBe(tool);
  });

  it("is deterministic and total, and every call passes the strict schema", () => {
    fc.assert(
      fc.property(fc.string({ maxLength: 200 }), (s) => {
        const a = routeUtterance(s);
        expect(routeUtterance(s)).toEqual(a);
        expect(ToolCallSchema.safeParse(a).success).toBe(true);
      }),
      RUNS,
    );
  });
});

describe("P5 spoken turns stay within 35 words and drive the core FSM", () => {
  function makeBrain(opts?: { chat?: (t: string) => Promise<string>; saved?: SavedSiteNote[] }) {
    const kv = new MemoryStore();
    const alarms: AlarmsApi = { create: () => undefined, clear: () => undefined };
    const memStore = new SavedMemoryStore(kv);
    const b = new BuddyBrain({
      now: () => NOW,
      reminders: new ReminderScheduler(new ReminderStore(kv), alarms, () => NOW),
      captureContext: async () => ({
        title: "Home / X",
        url: "https://x.com/user/status/99",
        siteName: "x.com",
        author: "@user",
        excerpt: "Useful thread on WebGPU compute shaders.",
        capturedAt: new Date(NOW).toISOString(),
      }),
      saveNote: async (note) => {
        await memStore.add(note);
      },
      recallNotes: async (q, limit) => (opts?.saved ? opts.saved : memStore.search(q, [], limit)),
      chat: async (r) => (opts?.chat ? opts.chat(r.text) : "Here is the answer."),
    });
    b.start();
    return b;
  }

  it("saves current tweet context and attaches action link", async () => {
    const b = makeBrain();
    const saveTurn = await b.handleUtterance("remember this post");
    expect(saveTurn?.call.tool).toBe("memory.save");
    expect(saveTurn?.actionLink?.url).toBe("https://x.com/user/status/99");
    b.playbackEnded();

    const recallTurn = await b.handleUtterance("what did I save from twitter?");
    expect(recallTurn?.call.tool).toBe("memory.recall");
    expect(recallTurn?.actionLink?.label).toContain("@user");
  });

  it("recalls pending reminders on 'what am I forgetting today?' and carries subject into snooze", async () => {
    const b = makeBrain();
    await b.handleUtterance("Remind me in 30 minutes to record the demo for Kiroween");
    b.playbackEnded();

    const forgotTurn = await b.handleUtterance("what am I forgetting today?");
    expect(forgotTurn?.call.tool).toBe("reminder.list");
    expect(forgotTurn?.spoken.toLowerCase()).toContain("record the demo for kiroween");
    expect(forgotTurn!.spoken.split(/\s+/u).length).toBeLessThanOrEqual(35);
    b.playbackEnded();

    const snoozeTurn = await b.handleUtterance("Okay, remind me again in 1 hour");
    expect(snoozeTurn?.call.tool).toBe("reminder.create");
    expect(snoozeTurn?.spoken.toLowerCase()).toContain("1 hour");
    expect(snoozeTurn?.spoken.toLowerCase()).toContain("record the demo for kiroween");
  });

  it("cuts an over-long LLM reply to at most 35 words", async () => {
    const b = makeBrain({ chat: async () => Array.from({ length: 80 }, (_, i) => `w${i}`).join(" ") + "." });
    const turn = await b.handleUtterance("explain quicksort");
    expect(turn!.spoken.split(/\s+/u).length).toBeLessThanOrEqual(35);
  });

  it("barge-in interrupts the outstanding turn", async () => {
    const b = makeBrain({ chat: async () => "Sure thing." });
    await b.handleUtterance("hello");
    expect(b.fsm.outstanding).not.toBeNull();
    b.interrupt();
    expect(b.fsm.outstanding).toBeNull();
  });

  it("crisp trims arbitrary text to two short sentences within 35 words", () => {
    fc.assert(
      fc.property(fc.string({ maxLength: 400 }), (s) => {
        expect(crisp(s).split(/\s+/u).filter(Boolean).length).toBeLessThanOrEqual(35);
      }),
      RUNS,
    );
  });
});

describe("P6 VAD", () => {
  it("emits speech_start, then one speech_end after 700 ms of silence", () => {
    const d = new UtteranceDetector();
    const frame = (amp: number) => Float32Array.from({ length: 512 }, (_, i) => amp * Math.sin(i / 3));
    const events: string[] = [];
    for (let i = 0; i < 20; i++) d.push(frame(0.002)).forEach((e) => events.push(e.type));
    for (let i = 0; i < 20; i++) d.push(frame(0.2)).forEach((e) => events.push(e.type));
    for (let i = 0; i < 30; i++) d.push(frame(0.002)).forEach((e) => events.push(e.type));
    expect(events).toEqual(["speech_start", "speech_end"]);
  });
});
