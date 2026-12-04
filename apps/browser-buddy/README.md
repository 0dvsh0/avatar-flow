# BrowserBuddy (App 2)

A **disembodied sculpted clay mouth** ADHD productivity companion floating over Twitter/X and every webpage. No chat panel and no text boxes: voice in, a clay speech bubble above the mouth out.

## Features
- **Procedural GLSL clay mouth (`CLAY_MOUTH_FACE`)**: real-time WebGL2 shader with red clay lips, a black cavity, crooked ivory teeth and full 8-viseme lip sync.
- **Clay speech bubble**: a lumpy hand-pressed blob drawn as inline SVG in the mouth's own colours (red clay rim, deep clay underside, ivory body, black text). Flat fills and hard offset shadows only, no gradients. Text contrast is at least 7:1, the timer pill 5.9:1 (`src/ui/clayBubble.test.ts` checks this).
- **Cartoon voice**: Kokoro's playful `am_puck` voice (the Runtime's `toon` profile) played 11% faster and higher, with a slow clay "wobble" and a little bloop when a reply starts (`src/ui/toonVoice.ts`). It is Valak's runaway mouth: the same haunted claymation, played for laughs, with spooky puns.
- **Timers and reminders**: persistent `chrome.alarms` plus fast countdowns under 30 s, with a chime and a spoken alert in 4 languages (`en`, `es`, `hi`, `ja`). Times are computed in code, never by the LLM.
- **Twitter/X site-context memory**: say *"Remember this post"* while scrolling to save the focused post, selection and URL to `chrome.storage.local` and the local SQLite `all-MiniLM-L6-v2` memory. Later ask *"What did I save from Twitter?"* from any tab.
- **Time-zone math and local Q&A**: exact conversions (*"What is 10 pm PT in IST?"*) and short answers from the local `Qwen3.5-4B` (`/buddy/chat`).

## Test the extension in Chrome
1. Start the local Runtime (it serves ASR, TTS and the LLM on `http://127.0.0.1:8001`):
   ```powershell
   pnpm dev
   ```
   Wait until `http://127.0.0.1:8001/health` shows `"ready": true`.
2. Build the unpacked extension:
   ```powershell
   pnpm --filter @avatar-flow/app-browser-buddy build
   ```
3. Open `chrome://extensions`, turn on **Developer mode** (top right), click **Load unpacked** and pick `apps/browser-buddy/dist`. After a rebuild, click the reload icon on the BrowserBuddy card and refresh open tabs.
4. Open any `http(s)` page, for example `https://x.com` or `https://en.wikipedia.org`. The clay mouth appears bottom-right. It does not run on `chrome://` pages or the Chrome Web Store.
5. Click the mouth (or press `Alt+B`). The first time, a tab asks for microphone access: click **Allow**, then click the mouth again. The bubble turns black and says *"I'm all ears. Well, all mouth."*
6. Try these:
   - *"Set a 10 second timer"*: a countdown pill appears and the mouth announces when it ends.
   - *"Remind me in 1 minute to drink water"*
   - *"What is 10 pm PT in IST?"*
   - Scroll to a post and say *"Remember this post"*, then later *"What did I save?"* and click the link pill in the bubble.
   - Any question, like *"What is a black hole?"*, for a local LLM answer with a joke.
7. Talk while it is speaking to interrupt it (barge-in).
8. Drag the mouth to move it.

**Troubleshooting**
- *"My local brain is napping"*: the Runtime is not reachable; check step 1.
- No mouth on the page: reload the tab after loading or reloading the extension.
- No voice: the offscreen document plays audio; look at its console from the extension card (*Inspect views: offscreen.html*).
- Change `Alt+B` at `chrome://extensions/shortcuts`.

## Web showcase (no install)
Run `pnpm dev` and open `http://127.0.0.1:5173/app/browser-buddy`. It is the same overlay, brain and voice over a sample feed.
