# Design: app2-browser-buddy

```
side panel: mic -> UtteranceDetector -> RuntimeClient.asr -> BuddyBrain -> Speaker (AudioContext) -> AvatarEngine
                                         |                      |
                                         |                      +-- core FSM (startFsm/step), parseEnvelope (<=30 words)
                                         +-- routeUtterance -> executeTool -> reminders | timezone | search | scrape | chat
service worker: chrome.alarms -> ReminderScheduler.fire -> offscreen TTS playback + overlay clause + notification
content script: Shadow DOM canvas + mountAvatar(SPIRIT_FACE) + extractPage on request
```

## Decisions

- **Persistence.** `chrome.storage.local` behind a `KeyValueStore` interface. SQLite WASM would add megabytes for a handful of rows; the interface lets the Runtime's SQLite back it later.
- **Search with no setup.** DuckDuckGo HTML needs no key and is the best general source, but it can be blocked, so the chain falls back to the Instant Answer API and Wikipedia. GitHub's API settles license questions on repository pages deterministically. A self-hosted SearXNG URL in settings goes first.
- **Reminder latency.** Chrome enforces a 30 s minimum alarm delay; shorter reminders are armed at 30 s.
- **Where the FSM runs.** The same `step` function as App 1, driven locally: the final transcript is a DUPLEX_AUDIO perception, the tool reply is validated as a Turn_Envelope, playback events close the turn. The scenario graph `browser-buddy.scenario.json` passes `validate-graphs`.
- **Scraping reach.** The content script reads only on request; browser pages, the Chrome Web Store and PDFs are unreadable and the Buddy says so.
- **Runtime coupling.** Only `/buddy/asr`, `/buddy/tts`, `/buddy/chat`. Without the Runtime, reminders, time, search and scraping still work and replies are text.

## Correctness properties

1. **Reminders never NaN or past.** For any text and any clock (including NaN, negative, huge) a planned reminder has finite `fireAt > now`, a finite duration, a message of at most 200 chars and a confirmation within 30 words; alarm time is at least now + 30 s.
2. **Persistence round trip.** After a restart, pending reminders are re-armed, each fires exactly once, and the store is empty afterwards.
3. **Time conversion.** `3 PM PST -> IST` is `4:30 AM IST (next day)`; DST follows the date for IANA zones; wall time round-trips through any zone; no input yields NaN or throws.
4. **Sanitized scrape.** Output text, headings, titles, Markdown and JSON contain no tags, event handlers, control or bidi characters; links are http(s) without credentials; the live document is untouched; markup fuzzing never breaks the extractor.
5. **Deterministic routing.** `route(x) == route(x)`, every call passes `ToolCallSchema`, and the documented examples route to the documented tools in all four languages.
6. **Spoken turns.** Any utterance yields a reply of at most 30 words that passed the strict envelope; barge-in closes the outstanding FSM turn.
7. **Barge-in flush.** Same property as core P2, exercised through `Speaker.interrupt`.
8. **Manifest.** MV3, minimum permissions, host permissions limited to the Runtime and the search/license APIs, no remote code.
