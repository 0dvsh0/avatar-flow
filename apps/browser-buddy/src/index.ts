// BrowserBuddy (App 2): avatar-only ADHD productivity companion barrel.
export { BuddyBrain, buddyGraph, limitWords, MAX_SPOKEN_WORDS, type BuddyTurn } from "./brain.js";
export { buddyPersona } from "./persona.js";
export { routeUtterance, ToolCallSchema, type ToolCall, type ToolName } from "./router/intent.js";
export { parseDuration, describeDuration } from "./tools/duration.js";
export {
  planReminder,
  planTimer,
  ReminderScheduler,
  ReminderStore,
  MemoryStore,
  alarmTime,
  reminderAnnouncement,
  timerAnnouncement,
  timerConfirmation,
  type KeyValueStore,
  type Reminder,
  type PlanResult,
} from "./tools/reminders.js";
export { convertTime, parseTimeQuery, resolveZone, timeNow } from "./tools/timezone.js";
export {
  extractSiteContext,
  SavedMemoryStore,
  noteActionLabel,
  serializeNoteForEmbedding,
  serializeNoteTakeaways,
  makeNoteId,
  type FocusedSiteContext,
  type SavedSiteNote,
} from "./tools/memoryContext.js";
export { cleanText, cleanLine, safeUrl } from "./tools/sanitize.js";
export { crisp, executeTool, type ActionLink, type ActiveTimerInfo, type ToolDeps, type ToolOutcome } from "./tools/execute.js";
export { SPIRIT_FACE } from "./ui/spirit.js";
export { mountComicMouthOverlay, type ComicMouthController, type ComicMouthOptions } from "./ui/comicOverlay.js";
export { createMemoryBridge, type MemoryBridge } from "./ext/memoryBridge.js";
export { RuntimeClient, type MemorySearchHit } from "./ext/runtimeClient.js";
export { Speaker, type SpokenClause } from "./ext/speaker.js";
export { UtteranceDetector } from "./ext/vad.js";
