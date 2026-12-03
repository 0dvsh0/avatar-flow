# BrowserBuddy (App 2)

A cute, luminous floating GLSL spirit as a Manifest V3 Chrome extension (overlay + side panel). It runs on the same
skeleton as the interviewer: the core FSM (`startFsm` / `step`), the strict Turn_Envelope schema (at most 30 spoken
words), the 8-viseme scheduler and spring-damper rig, and the Runtime's local CPU voice stack.

## Capabilities

| Say | What happens | Where |
|---|---|---|
| "Remind me in 30 mins because I have to do homework" | parsed, confirmed by voice, stored, `chrome.alarms` wakes the Buddy to speak it | `tools/duration.ts`, `tools/reminders.ts`, `ext/background.ts` |
| "What is 3 PM PST in IST?" | pure-code conversion with `Intl.DateTimeFormat` | `tools/timezone.ts` |
| "Find out if this project is open source" | GitHub license API on repo pages, otherwise open web search | `tools/search.ts` |
| "Scrape this full page" | Readability + DOM extractor, then page Q&A, summary, Markdown/JSON export | `tools/scrape.ts` |

The router (`router/intent.ts`) is deterministic: the same words always select the same tool. The local LLM only phrases
answers from verified facts or chats when no rule matches.

## Build and load

```
pnpm --filter @avatar-flow/app-browser-buddy build
```

Then open `chrome://extensions`, enable Developer mode, choose "Load unpacked" and select `apps/browser-buddy/dist`.
Start the Runtime (`runtime/`) for voice. Reminders, time conversion, search and scraping work without it.

## Storage and permissions

Reminders persist in `chrome.storage.local`. Host permissions cover only the local Runtime, DuckDuckGo, Wikipedia and the
GitHub API. Nothing else leaves the browser, and no closed-source API is used.
