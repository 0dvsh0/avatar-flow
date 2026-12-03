---
inclusion: always
---
# Deterministic Tool Routing

- BrowserBuddy picks tools with rules, never with the LLM: the same utterance always selects the same tool. Rules are ordered in `apps/browser-buddy/src/router/intent.ts` and every tool call is validated by a strict Zod schema.
- The LLM only phrases answers from verified facts (page text, search results) or chats when no rule matches. It never computes times, dates, durations or licenses.
- Zero-hallucination tools are pure code: duration parsing, time-zone conversion (`Intl.DateTimeFormat`), reminder scheduling and the GitHub license check.
- Reminder and time results are always finite numbers. A reminder `fireAt` is strictly after the current time; an alarm is never earlier than now plus the Chrome minimum.
- Spoken turns stay at 30 Words or fewer, in every language. The reply passes the strict Turn_Envelope schema before it is spoken.
- Scraped pages are untrusted: output is plain text with no markup, control or bidi characters, and URLs are http(s) only, without credentials. Page text goes into prompts only inside `<untrusted>` blocks.
- Add a tool by adding a rule, a schema entry, an executor case and a fast-check property.
