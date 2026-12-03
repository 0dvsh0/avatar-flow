// BrowserBuddy (App 2): a Manifest V3 extension on the shared skeleton. This barrel exposes the pure,
// browser-independent parts (router, tools, brain) for tests, tooling and the compliance scripts.
export { BuddyBrain, buddyGraph, limitWords, MAX_SPOKEN_WORDS, type BuddyTurn } from "./brain.js";
export { buddyPersona } from "./persona.js";
export { routeUtterance, ToolCallSchema, type ToolCall } from "./router/intent.js";
export { parseDuration, describeDuration } from "./tools/duration.js";
export {
  planReminder,
  ReminderScheduler,
  ReminderStore,
  MemoryStore,
  alarmTime,
  reminderAnnouncement,
  type Reminder,
  type PlanResult,
} from "./tools/reminders.js";
export { convertTime, parseTimeQuery, resolveZone, timeNow } from "./tools/timezone.js";
export { webSearch, checkOpenSource, githubRepoOf, crisp, type Fetch } from "./tools/search.js";
export { extractPage, toJson, toMarkdown, pickRelevant, type PageDump } from "./tools/scrape.js";
export { cleanText, cleanLine, safeUrl } from "./tools/sanitize.js";
export { executeTool, type ToolDeps, type ToolOutcome } from "./tools/execute.js";
export { SPIRIT_FACE } from "./ui/spirit.js";
export { UtteranceDetector } from "./ext/vad.js";
