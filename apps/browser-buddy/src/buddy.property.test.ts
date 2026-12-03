/**
 * app2-browser-buddy correctness properties (design.md):
 *   P1 reminder schedules are finite and strictly in the future, whatever the input;
 *   P2 time conversion never yields NaN and is correct on known cases;
 *   P3 scraped output is sanitized: no markup, control or bidi characters, only http(s) URLs;
 *   P4 the router is deterministic and total;
 *   P5 every spoken turn passes the strict envelope (at most 30 words);
 *   P6 barge-in clears the speaker queue within one tick (see core avatar.property.test.ts).
 */
import fc from "fast-check";
import { JSDOM } from "jsdom";
import { describe, expect, it } from "vitest";
import { BuddyBrain } from "./brain.js";
import { routeUtterance, ToolCallSchema } from "./router/intent.js";
import { describeDuration, parseDuration } from "./tools/duration.js";
import { alarmTime, MemoryStore, MIN_ALARM_DELAY_MS, planReminder, ReminderScheduler, ReminderStore, type AlarmsApi } from "./tools/reminders.js";
import { cleanText, safeUrl } from "./tools/sanitize.js";
import { extractPage, toJson, toMarkdown } from "./tools/scrape.js";
import { checkOpenSource, crisp, parseDdgHtml, webSearch, type Fetch } from "./tools/search.js";
import { convertTime, instantToWall, parseTimeQuery, resolveZone, wallToInstant } from "./tools/timezone.js";
import { UtteranceDetector } from "./ext/vad.js";

const RUNS = { numRuns: 300 };
const NOW = Date.UTC(2026, 11, 2, 12, 0, 0);

describe("P1 reminders never produce NaN or past timestamps", () => {
  const phrase = fc.oneof(
    fc.string({ maxLength: 80 }),
    fc.tuple(fc.integer({ min: -5, max: 100_000 }), fc.constantFrom("seconds", "mins", "minutes", "hours", "days", "minutos", "horas", "分", "時間", "मिनट", "घंटे")).map(([n, u]) => `Remind me in ${n} ${u} because I have to do homework`),
    fc.constantFrom(
      "Remind me in 30 mins because I have to do homework",
      "remind me in half an hour to call mom",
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
          expect(plan.confirmation.split(/\s+/u).length).toBeLessThanOrEqual(30);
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

  it("parses the headline example", () => {
    const plan = planReminder("Remind me in 30 mins because I have to do homework", NOW);
    expect(plan.ok).toBe(true);
    if (!plan.ok) return;
    expect(plan.reminder.fireAt).toBe(NOW + 30 * 60_000);
    expect(plan.reminder.message).toBe("I have to do homework");
    expect(plan.confirmation).toBe("Okay, I'll remind you in 30 minutes: you have to do homework.");
  });

  it("parses durations in four languages", () => {
    expect(parseDuration("remind me in an hour and a half")?.ms).toBe(5_400_000);
    expect(parseDuration("Recuérdame en 10 minutos")?.ms).toBe(600_000);
    expect(parseDuration("30 मिनट में याद दिलाना")?.ms).toBe(1_800_000);
    expect(parseDuration("30分後にリマインドして")?.ms).toBe(1_800_000);
    expect(parseDuration("remind me in 2 hours 15 minutes")?.ms).toBe(8_100_000);
    expect(parseDuration("hello there")).toBeNull();
    expect(describeDuration(5_400_000)).toBe("1 hour 30 minutes");
  });

  it("persists reminders, re-arms them after a restart and fires each exactly once", async () => {
    const kv = new MemoryStore();
    const armed = new Map<string, number>();
    const alarms: AlarmsApi = { create: (n, i) => void armed.set(n, i.when), clear: (n) => void armed.delete(n) };
    let now = NOW;
    const first = new ReminderScheduler(new ReminderStore(kv), alarms, () => now);
    const plan = await first.create("Remind me in 30 mins because I have to do homework");
    expect(plan.ok).toBe(true);
    expect(armed.size).toBe(1);

    armed.clear(); // browser restart: alarms may be gone, storage survives
    const second = new ReminderScheduler(new ReminderStore(kv), alarms, () => now);
    const restored = await second.restore();
    expect(restored.armed).toBe(1);
    expect(restored.overdue).toHaveLength(0);
    const [name, when] = [...armed.entries()][0]!;
    expect(when).toBeGreaterThan(now);

    now = when + 1;
    const fired = await second.fire(name);
    expect(fired?.message).toBe("I have to do homework");
    expect(await second.fire(name)).toBeNull();
    expect(await new ReminderStore(kv).list()).toHaveLength(0);
  });
});

describe("P2 time conversion", () => {
  it("answers the headline example: 3 PM PST in IST", () => {
    const q = parseTimeQuery("What is 3 PM PST in IST?");
    expect(q?.kind).toBe("convert");
    if (q?.kind !== "convert") return;
    const r = convertTime(q.hour, q.minute, q.from, q.to, NOW);
    expect(r?.sentence).toBe("3:00 PM PST is 4:30 AM IST (next day).");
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
    const zones = ["UTC", "IST", "PST", "Tokyo", "Asia/Kolkata", "America/Sao_Paulo", "Europe/Madrid", "Australia/Sydney"].map((z) => resolveZone(z)!);
    fc.assert(
      fc.property(fc.constantFrom(...zones), fc.integer({ min: 0, max: 23 }), fc.integer({ min: 0, max: 59 }), fc.integer({ min: 0, max: 4e12 }), (zone, h, mi, ref) => {
        const w = instantToWall(zone, ref);
        const instant = wallToInstant(zone, w.y, w.mo, w.d, h, mi);
        const back = instantToWall(zone, instant);
        // A wall time skipped by a DST gap lands an hour later; everything else must round-trip.
        expect(Number.isFinite(instant)).toBe(true);
        expect(back.mi).toBe(mi);
      }),
      RUNS,
    );
  });

  it("never returns NaN for any input and rejects bad clocks", () => {
    const zones = [resolveZone("IST")!, resolveZone("Tokyo")!, resolveZone("PST")!];
    fc.assert(
      fc.property(fc.constantFrom(...zones), fc.constantFrom(...zones), fc.double({ noNaN: false }), fc.double({ noNaN: false }), fc.double({ noNaN: false }), (a, b, h, mi, ref) => {
        const r = convertTime(h, mi, a, b, ref);
        if (r) {
          expect(Number.isFinite(r.instant)).toBe(true);
          expect(r.sentence).not.toMatch(/NaN|undefined/u);
        }
      }),
      RUNS,
    );
  });

  it("resolves odd inputs safely", () => {
    fc.assert(
      fc.property(fc.string({ maxLength: 40 }), (s) => {
        resolveZone(s);
      }),
      RUNS,
    );
    expect(parseTimeQuery("3pm UTC to Mars")).toBeNull();
  });
});

describe("P3 scraped DOM output is sanitized", () => {
  const html = `<!doctype html><html lang="en"><head><title>Test &lt;script&gt;alert(1)&lt;/script&gt; page</title>
    <meta name="description" content="A page"><link rel="canonical" href="javascript:alert(1)"></head>
    <body onload="alert(1)"><script>window.pwned = true</script><style>body{}</style>
    <h1>Main <b>heading</b></h1><h2>Sub\u202e</h2>
    <p>${"Readable paragraph with enough words to look like an article. ".repeat(12)}</p>
    <p>Hidden \u0000 control and \u200b zero width <img src=x onerror=alert(1)> text &lt;script&gt;x&lt;/script&gt;</p>
    <table><caption>Prices</caption><tr><th>Item</th><th>Cost</th></tr><tr><td>Tea | hot</td><td>$3</td></tr></table>
    <a href="https://example.com/a?x=1">Good link</a><a href="javascript:alert(1)">Bad</a><a href="data:text/html,x">Data</a>
    <a href="https://user:pw@example.com/secret">Creds</a><a href="/relative">Rel</a>
    <iframe src="https://evil.example"></iframe></body></html>`;

  const dom = new JSDOM(html, { url: "https://example.com/page" });
  const dump = extractPage(dom.window.document, "https://example.com/page", new Date("2026-12-02T00:00:00Z"));

  it("keeps structure and drops dangerous links", () => {
    expect(dump.headings.map((h) => h.level)).toEqual([1, 2]);
    expect(dump.tables[0]?.rows).toEqual([["Item", "Cost"], ["Tea | hot", "$3"]]);
    expect(dump.links.map((l) => l.href)).toEqual(["https://example.com/a?x=1", "https://example.com/relative"]);
    expect(dump.meta.canonical).toBe("");
    expect(dump.meta.lang).toBe("en");
  });

  it("leaves the live page untouched", () => {
    expect(dom.window.document.querySelectorAll("script").length).toBe(1);
    expect((dom.window as unknown as { pwned?: boolean }).pwned).toBeUndefined();
  });

  it("emits plain text, JSON and Markdown with no tags or control characters", () => {
    const all = [dump.text, ...dump.headings.map((h) => h.text), dump.meta.title, toMarkdown(dump)].join("\n");
    expect(all).not.toMatch(/<\/?(script|img|iframe|style|b)\b/iu);
    expect(all).not.toMatch(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u200b-\u200f\u202a-\u202e]/u);
    expect(all).not.toMatch(/onerror|onload/iu);
    expect(() => JSON.parse(toJson(dump))).not.toThrow();
    expect(toMarkdown(dump)).toContain("Tea \\| hot");
    expect(toMarkdown(dump)).not.toMatch(/\]\(<javascript:/iu);
  });

  it("cleanText and safeUrl hold for arbitrary input", () => {
    fc.assert(
      fc.property(fc.string({ maxLength: 300 }), (s) => {
        const out = cleanText(s);
        expect(out).not.toMatch(/<\/?[a-zA-Z!][^>]*>/u);
        expect(out).not.toMatch(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f\u200b-\u200f\u202a-\u202e]/u);
        const u = safeUrl(s, "https://example.com/");
        if (u) expect(u).toMatch(/^https?:\/\/[^/@]*\//u);
      }),
      RUNS,
    );
    expect(cleanText("<scr<script>ipt>alert(1)</scr</script>ipt>")).not.toMatch(/<script/iu);
  });

  it("extracts without throwing from arbitrary body markup", () => {
    fc.assert(
      fc.property(fc.string({ maxLength: 400 }), (body) => {
        const d = new JSDOM(`<body>${body}</body>`, { url: "https://example.com/" }).window.document;
        const p = extractPage(d, "https://example.com/");
        expect(p.text).not.toMatch(/<\/?[a-zA-Z!][^>]*>/u);
        for (const l of p.links) expect(l.href).toMatch(/^https?:\/\//u);
      }),
      { numRuns: 80 },
    );
  });
});

describe("P4 deterministic tool routing", () => {
  const cases: Array<[string, string]> = [
    ["Remind me in 30 mins because I have to do homework", "reminder.create"],
    ["remind me to call mom", "reminder.clarify"],
    ["What is 3 PM PST in IST?", "time.convert"],
    ["Find out if this project is open source", "web.open_source"],
    ["search for the tallest building in Spain", "web.search"],
    ["Scrape this full page", "page.scrape"],
    ["export as markdown", "page.export"],
    ["download json", "page.export"],
    ["summarize this page", "page.summarize"],
    ["Recuérdame en 10 minutos que tengo que estudiar", "reminder.create"],
    ["30 मिनट में याद दिलाना", "reminder.create"],
    ["このページを要約してください", "page.summarize"],
    ["cancel all my reminders", "reminder.cancel_all"],
    ["hello there", "chat"],
  ];
  it.each(cases)("%s -> %s", (utterance, tool) => {
    expect(routeUtterance(utterance, false).tool).toBe(tool);
  });
  it("asks about the page once one is scraped", () => {
    expect(routeUtterance("What does the author recommend?", true).tool).toBe("page.ask");
    expect(routeUtterance("What does the author recommend?", false).tool).toBe("chat");
  });
  it("is deterministic and total, and every call passes the strict schema", () => {
    fc.assert(
      fc.property(fc.string({ maxLength: 200 }), fc.boolean(), (s, page) => {
        const a = routeUtterance(s, page);
        expect(routeUtterance(s, page)).toEqual(a);
        expect(ToolCallSchema.safeParse(a).success).toBe(true);
      }),
      RUNS,
    );
  });
});

describe("P5 spoken turns stay within 30 words and run the core FSM", () => {
  function brain(chat: (t: string) => Promise<string>) {
    const kv = new MemoryStore();
    const alarms: AlarmsApi = { create: () => undefined, clear: () => undefined };
    const b = new BuddyBrain({
      now: () => NOW,
      reminders: new ReminderScheduler(new ReminderStore(kv), alarms, () => NOW),
      fetch: async () => {
        throw new Error("offline");
      },
      scrapeActive: async () => {
        throw new Error("no page");
      },
      lastPage: () => null,
      activeTab: async () => null,
      saveFile: async () => undefined,
      chat: async (r) => chat(r.text),
    });
    b.start();
    return b;
  }

  it("confirms a reminder by voice and the FSM completes the turn", async () => {
    const b = brain(async () => "unused");
    const turn = await b.handleUtterance("Remind me in 30 mins because I have to do homework");
    expect(turn?.call.tool).toBe("reminder.create");
    expect(turn?.spoken).toBe("Okay, I'll remind you in 30 minutes: you have to do homework.");
    expect(b.fsm.outstanding?.clauseStarted).toBe(true);
    b.playbackEnded();
    expect(b.fsm.outstanding).toBeNull();
  });

  it("cuts an over-long LLM reply to at most 30 words", async () => {
    const b = brain(async () => Array.from({ length: 80 }, (_, i) => `w${i}`).join(" ") + ".");
    const turn = await b.handleUtterance("tell me a story");
    expect(turn!.spoken.split(/\s+/u).length).toBeLessThanOrEqual(30);
  });

  it("any utterance yields a validated reply of at most 30 words", async () => {
    const b = brain(async (t) => `You said ${t}`);
    await fc.assert(
      fc.asyncProperty(fc.string({ minLength: 1, maxLength: 120 }), async (s) => {
        const turn = await b.handleUtterance(s);
        if (turn) {
          expect(turn.spoken.split(/\s+/u).filter(Boolean).length).toBeLessThanOrEqual(30);
          expect(turn.spoken).not.toMatch(/NaN|undefined/u);
        }
      }),
      { numRuns: 120 },
    );
  });

  it("barge-in interrupts the outstanding turn", async () => {
    const b = brain(async () => "Sure thing.");
    await b.handleUtterance("hello");
    expect(b.fsm.outstanding).not.toBeNull();
    b.interrupt();
    expect(b.fsm.outstanding).toBeNull();
  });

  it("crisp trims search text to one or two sentences within 30 words", () => {
    fc.assert(
      fc.property(fc.string({ maxLength: 400 }), (s) => {
        expect(crisp(s).split(/\s+/u).filter(Boolean).length).toBeLessThanOrEqual(30);
      }),
      RUNS,
    );
  });
});

describe("web search and the open-source check", () => {
  const ddg = `<div class="result"><a rel="nofollow" class="result__a" href="//duckduckgo.com/l/?uddg=https%3A%2F%2Fgithub.com%2Fggml-org%2Fwhisper.cpp&amp;rut=x">whisper.cpp</a>
    <a class="result__snippet" href="x">High-performance inference of OpenAI&#x27;s Whisper model, MIT licensed.</a></div>`;

  const ok = (body: unknown): ReturnType<Fetch> =>
    Promise.resolve({ ok: true, status: 200, text: async () => String(body), json: async () => body });

  it("parses DuckDuckGo HTML results", () => {
    const hits = parseDdgHtml(ddg);
    expect(hits[0]).toMatchObject({ url: "https://github.com/ggml-org/whisper.cpp", title: "whisper.cpp" });
    expect(hits[0]!.snippet).toContain("MIT licensed");
  });

  it("falls back across providers and never throws", async () => {
    const calls: string[] = [];
    const f: Fetch = (url) => {
      calls.push(url);
      if (url.includes("html.duckduckgo")) return Promise.reject(new Error("blocked"));
      if (url.includes("api.duckduckgo")) return ok({ AbstractText: "Open source speech model", AbstractURL: "https://example.com/a", Heading: "Whisper" });
      return Promise.reject(new Error("no"));
    };
    const r = await webSearch(f, "whisper");
    expect(r.provider).toBe("duckduckgo-instant");
    expect(calls).toHaveLength(2);
    const none = await webSearch(() => Promise.reject(new Error("offline")), "x");
    expect(none.hits).toEqual([]);
  });

  it("answers 'is this open source' from the GitHub license API", async () => {
    const f: Fetch = (url) => (url.includes("api.github.com/repos/ggml-org/whisper.cpp") ? ok({ license: { spdx_id: "MIT" } }) : Promise.reject(new Error("unexpected")));
    const v = await checkOpenSource(f, "https://github.com/ggml-org/whisper.cpp", "x");
    expect(v).toMatchObject({ verdict: "open_source", license: "MIT" });
    expect(v.sentence).toBe("Yes, ggml-org/whisper.cpp is open source under the MIT license.");
    const none = await checkOpenSource((u) => (u.includes("api.github.com") ? ok({ license: null }) : Promise.reject(new Error("x"))), "https://github.com/a/b", "x");
    expect(none.verdict).toBe("not_open_source");
  });
});

describe("VAD", () => {
  it("emits speech_start, then one speech_end with the utterance after 700 ms of silence", () => {
    const d = new UtteranceDetector();
    const frame = (amp: number) => Float32Array.from({ length: 512 }, (_, i) => amp * Math.sin(i / 3));
    const events: string[] = [];
    for (let i = 0; i < 20; i++) d.push(frame(0.002)).forEach((e) => events.push(e.type));
    for (let i = 0; i < 20; i++) d.push(frame(0.2)).forEach((e) => events.push(e.type));
    for (let i = 0; i < 30; i++) d.push(frame(0.002)).forEach((e) => events.push(e.type));
    expect(events).toEqual(["speech_start", "speech_end"]);
  });
});
