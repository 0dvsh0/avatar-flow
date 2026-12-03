# Requirements: app2-browser-buddy

BrowserBuddy replaces Explainer Buddy: a floating luminous GLSL spirit as a Manifest V3 Chrome extension (page overlay + side panel) on the same core FSM, strict envelope and multilingual viseme skeleton.

1. **Deterministic router.** Each utterance maps to exactly one validated tool call by ordered rules in English, Spanish, Hindi/Hinglish and Japanese. The LLM never selects tools or computes facts; it phrases answers from verified facts or chats when no rule matches.
2. **Proactive voice reminders.**
   1. "Remind me in 30 mins because I have to do homework" parses the relative duration and the message, stores the reminder in `chrome.storage.local`, arms a `chrome.alarms` alarm and confirms by voice.
   2. When the alarm fires, the Buddy wakes up and speaks the reminder (offscreen audio, overlay lip-sync, notification fallback).
   3. `fireAt` is finite and strictly after now; alarms are never earlier than now plus 30 s; reminders survive browser restarts and overdue ones are spoken at startup; each reminder fires once.
3. **Instant utility.** Time-zone questions ("What is 3 PM PST in IST?") are answered by pure code with `Intl.DateTimeFormat`: abbreviations use fixed offsets, cities and IANA ids follow daylight saving. Results never contain NaN.
4. **Live web search.** Keyless providers in order: optional SearXNG, DuckDuckGo HTML, DuckDuckGo Instant Answer, Wikipedia. "Find out if this project is open source" uses the GitHub license API on repository pages. Answers are one or two sentences within 30 words. The extension performs the requests; the Runtime stays local-only.
5. **Full-page scraping.** "Scrape this full page" runs Readability and a DOM extractor in the content script: text, headings, tables, links and metadata. Page Q&A and summaries use the scraped text; one-click Markdown and JSON export.
6. **Voice.** Mic -> energy VAD -> Runtime `/buddy/asr` (whisper.cpp, language auto) -> brain -> `/buddy/tts` (language-routed) -> AudioContext playback. Speaking over the Buddy is a Barge_In and flushes audio and visemes at once. `/buddy/*` accepts `chrome-extension://` origins only (plus the shell origin).
7. **Spirit.** The Buddy is rendered by `SPIRIT_FACE` through the same `avatar-gl` renderer, floats, blinks, tracks the cursor and lip-syncs with the shared 8-viseme rig. The overlay lives in a closed Shadow DOM and pauses when the tab is hidden.
8. **Security.** Scraped output is plain text without markup, control or bidi characters; URLs are http(s) without credentials. Page text enters prompts only in `<untrusted>` blocks. Extension messages are strict Zod schemas. The manifest requests only needed permissions and allows no remote code.
9. **Spoken turns** stay at 30 Words or fewer and pass the strict Turn_Envelope schema.
