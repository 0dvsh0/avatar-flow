// Behavioural and HR interview track: the competency lexicon, the STAR-style question bank and
// Competency selection for the verbal interview. Static data and pure functions only: no clock,
// random source, I/O or global mutable state. No text here is derived from any Job_Description.
//
// The verbal interview asks no technical questions. A Job_Description only decides which
// behaviours matter most for the role (for example "stakeholders" -> Communication,
// "fast-paced" -> Adaptability); the HR round (motivation, goals, values) is always asked.

import type { Competency } from "./matchSkills.js";
import { normalizeJdText } from "./normalize.js";
import type { QuestionSet } from "./questionBank.js";
import type { Seniority } from "./skillLexicon.js";

export const BEHAVIOURAL_LEXICON_VERSION = "1.0.0";

/** Which stage of the verbal interview asks about the competency. */
export type InterviewRound = "behavioural" | "hr";

export interface BehaviouralEntry {
  /** 1..64 chars from [a-z0-9-]; also used as the Competency `category` (the question-bank key). */
  readonly id: string;
  readonly label: string;
  readonly round: InterviewRound;
  /** Lowercase JD phrases. A trailing `*` matches any word ending ("collaborat*"). */
  readonly aliases: readonly string[];
  readonly questions: Readonly<Record<Seniority, readonly [string, string]>>;
  /** STAR follow-up probes used when an answer is incomplete. */
  readonly followUps: readonly [string, string];
}

const e = (entry: BehaviouralEntry): BehaviouralEntry => entry;

export const BEHAVIOURAL_LEXICON: readonly BehaviouralEntry[] = [
  e({
    id: "communication",
    label: "Communication",
    round: "behavioural",
    aliases: ["communicat*", "stakeholder*", "articulat*", "written", "verbal", "explain*", "storytelling", "documentation", "presentation*"],
    questions: {
      junior: [
        "Tell me about a time you had to explain something complicated to someone without your background.",
        "Describe a time a misunderstanding caused a problem. What did you do about it?",
      ],
      mid: [
        "Tell me about a time you had to get people with different priorities aligned on one plan.",
        "Describe a time you had to deliver bad news to a teammate or stakeholder.",
      ],
      senior: [
        "Tell me about a time the way you communicated changed the outcome of a project.",
        "Describe a time you won support for a decision through a written proposal or document.",
      ],
      staff: [
        "Tell me about a time you had to communicate a hard decision across several teams.",
        "Describe how you got leadership to back an idea they were skeptical of at first.",
      ],
    },
    followUps: ["How did you check that they actually understood you?", "What would you say differently if you did it again?"],
  }),
  e({
    id: "teamwork",
    label: "Teamwork & Collaboration",
    round: "behavioural",
    aliases: ["collaborat*", "team player", "teamwork", "cross-functional", "cross functional", "work closely", "partner with", "pair programming", "peers"],
    questions: {
      junior: [
        "Tell me about a group project where things did not go smoothly. What was your part in it?",
        "Describe a time you helped a teammate who was stuck.",
      ],
      mid: [
        "Tell me about a time you worked closely with another team to get something shipped.",
        "Describe a time a teammate was not pulling their weight. What did you do?",
      ],
      senior: [
        "Tell me about a time you made a cross-functional group work better together.",
        "Describe a time you depended on a team you had no authority over.",
      ],
      staff: [
        "Tell me about a time you brought several teams together around one shared goal.",
        "Describe a collaboration between teams that failed, and what you learned from it.",
      ],
    },
    followUps: ["What did you personally do, as opposed to the team?", "How did the others react, and how did it end?"],
  }),
  e({
    id: "ownership",
    label: "Ownership & Accountability",
    round: "behavioural",
    aliases: ["ownership", "own", "owns", "accountab*", "end-to-end", "end to end", "self-starter", "initiative", "proactive*", "autonom*"],
    questions: {
      junior: [
        "Tell me about something you took responsibility for without being asked.",
        "Describe a mistake you made. How did you handle it?",
      ],
      mid: [
        "Tell me about a time you owned a problem end to end, even though it was not strictly your job.",
        "Describe a time you missed a deadline or a commitment. What happened next?",
      ],
      senior: [
        "Tell me about a time you took ownership of a project or situation that was going badly.",
        "Describe a decision you made that turned out to be wrong. How did you own it?",
      ],
      staff: [
        "Tell me about a time you took accountability for something outside your official scope.",
        "Describe a failure in your area that affected other people, and how you handled it.",
      ],
    },
    followUps: ["What was the result, in concrete terms?", "What did you change afterwards so it would not happen again?"],
  }),
  e({
    id: "conflict-resolution",
    label: "Conflict Resolution",
    round: "behavioural",
    aliases: ["conflict*", "disagree*", "negotiat*", "difficult conversation*", "push back", "pushback", "consensus", "diplomac*", "diplomatic"],
    questions: {
      junior: [
        "Tell me about a time you disagreed with someone on a project. How did you handle it?",
        "Describe a time you got criticism you did not agree with.",
      ],
      mid: [
        "Tell me about a disagreement with a colleague about how to do something. How was it resolved?",
        "Describe a tense conversation at work that you managed to turn around.",
      ],
      senior: [
        "Tell me about a time you disagreed with your manager. What did you do?",
        "Describe a conflict between two people on your team that you helped resolve.",
      ],
      staff: [
        "Tell me about a time you pushed back on a senior leader's decision.",
        "Describe a long-running conflict between teams and how you helped settle it.",
      ],
    },
    followUps: ["How did you make sure the other person felt heard?", "Looking back, would you handle it the same way?"],
  }),
  e({
    id: "adaptability",
    label: "Adaptability",
    round: "behavioural",
    aliases: ["fast-paced", "fast paced", "ambigu*", "adapt*", "flexib*", "startup", "changing priorities", "dynamic environment", "pivot*"],
    questions: {
      junior: [
        "Tell me about a time plans changed suddenly. How did you adjust?",
        "Describe a time you had to learn something new very quickly.",
      ],
      mid: [
        "Tell me about a time priorities shifted while you were in the middle of your work.",
        "Describe a time you had to make progress with very unclear requirements.",
      ],
      senior: [
        "Tell me about a time you led other people through a big change.",
        "Describe a time you had to move forward despite a lot of ambiguity.",
      ],
      staff: [
        "Tell me about a time the strategy changed and you had to reset your team's direction.",
        "Describe how you handled a reorganization or a major shift in priorities.",
      ],
    },
    followUps: ["What was hardest about the change for you?", "What did you do to keep the people around you on track?"],
  }),
  e({
    id: "problem-solving",
    label: "Problem Solving Under Pressure",
    round: "behavioural",
    aliases: ["problem solving", "problem-solving", "pressure", "incident*", "on-call", "on call", "crisis", "troubleshoot*", "resilien*"],
    questions: {
      junior: [
        "Tell me about a time you solved a problem under time pressure.",
        "Describe a time you were really stuck. How did you get unstuck?",
      ],
      mid: [
        "Tell me about the most stressful situation you have handled at work.",
        "Describe a time something broke at the worst possible moment. What did you do first?",
      ],
      senior: [
        "Tell me about a high-pressure moment where you had to make a call with incomplete information.",
        "Describe a crisis you helped resolve, and how you kept people calm.",
      ],
      staff: [
        "Tell me about the toughest crisis you have led people through.",
        "Describe a time you had to choose between two bad options under pressure.",
      ],
    },
    followUps: ["How did you decide what to do first?", "How did you keep your own stress in check?"],
  }),
  e({
    id: "leadership",
    label: "Leadership & Influence",
    round: "behavioural",
    aliases: ["lead", "leads", "leading", "leader*", "mentor*", "coach*", "influenc*", "people management", "inspire*"],
    questions: {
      junior: [
        "Tell me about a time you took the lead, even without a title.",
        "Describe a time you helped someone else learn or improve.",
      ],
      mid: [
        "Tell me about a time you mentored someone or helped them grow.",
        "Describe an initiative you led from an idea to a result.",
      ],
      senior: [
        "Tell me about someone you helped grow into a much stronger contributor.",
        "Describe a time you influenced people who did not report to you.",
      ],
      staff: [
        "Tell me about a time you changed how an organization works.",
        "Describe how you have developed other leaders around you.",
      ],
    },
    followUps: ["How did you know it was working?", "What did that person or team say about it afterwards?"],
  }),
  e({
    id: "prioritization",
    label: "Prioritization & Time Management",
    round: "behavioural",
    aliases: ["prioriti*", "time management", "deadline*", "multiple projects", "multitask*", "organized", "organised", "juggl*", "trade-off*", "tradeoff*"],
    questions: {
      junior: [
        "Tell me about a time you had too much to do. How did you decide what came first?",
        "Describe how you stayed organized while juggling several tasks at once.",
      ],
      mid: [
        "Tell me about a time you had to say no to a request. How did you handle it?",
        "Describe a time two important deadlines collided. What did you do?",
      ],
      senior: [
        "Tell me about a time you cut scope to hit an important date.",
        "Describe how you decided what your team would not work on.",
      ],
      staff: [
        "Tell me about a time you reset priorities for several teams.",
        "Describe a trade-off between short-term delivery and long-term health that you made.",
      ],
    },
    followUps: ["Who did you involve in that decision?", "What did you give up, and was it the right call?"],
  }),
  e({
    id: "customer-focus",
    label: "Customer Focus",
    round: "behavioural",
    aliases: ["customer*", "client*", "user-centric", "user experience", "empath*", "end users", "user needs"],
    questions: {
      junior: [
        "Tell me about a time you went out of your way to help a user or customer.",
        "Describe a time feedback from a user changed your work.",
      ],
      mid: [
        "Tell me about a time you pushed for something because it was right for the user.",
        "Describe a time you dealt with an unhappy customer or stakeholder.",
      ],
      senior: [
        "Tell me about a time customer insight changed your team's plan.",
        "Describe a time you balanced what customers asked for with what they actually needed.",
      ],
      staff: [
        "Tell me about a time you shifted a product or team strategy because of customers.",
        "Describe how you keep a large group connected to the people it serves.",
      ],
    },
    followUps: ["How did you know it made a difference for them?", "What would you do differently next time?"],
  }),
  e({
    id: "learning-mindset",
    label: "Learning & Growth Mindset",
    round: "behavioural",
    aliases: ["learn*", "growth mindset", "curious", "curiosity", "feedback", "upskill*", "self-improvement", "continuous improvement"],
    questions: {
      junior: [
        "Tell me about the hardest thing you have taught yourself.",
        "Describe a piece of feedback that changed how you work.",
      ],
      mid: [
        "Tell me about a skill you deliberately improved over the last year.",
        "Describe a failure that taught you something important.",
      ],
      senior: [
        "Tell me about a time you were wrong about something important and changed your mind.",
        "Describe how you keep growing after years in your field.",
      ],
      staff: [
        "Tell me about a belief you held strongly that you later changed.",
        "Describe how you build a culture of learning around you.",
      ],
    },
    followUps: ["How did you put what you learned into practice?", "What are you working on improving right now?"],
  }),
  // HR round: asked in every verbal interview, after the behavioural round.
  e({
    id: "motivation-fit",
    label: "Motivation & Role Fit",
    round: "hr",
    aliases: ["mission", "passion*", "motivat*"],
    questions: {
      junior: ["What made you apply for this role?", "What draws you to this kind of work and this team?"],
      mid: ["Why are you looking for a change right now?", "What about this role fits what you want to do next?"],
      senior: ["Why this role, and why at this point in your career?", "What would make you turn this offer down?"],
      staff: ["What kind of impact do you want to have in your next role?", "Why does the problem this company works on matter to you?"],
    },
    followUps: ["What would make this job a great fit for you a year from now?", "What would you want to find out about us before deciding?"],
  }),
  e({
    id: "career-goals",
    label: "Career Goals",
    round: "hr",
    aliases: ["career growth", "career development", "career path"],
    questions: {
      junior: ["Where do you see yourself in two or three years?", "What kind of work do you want to get really good at?"],
      mid: ["What does your next career step look like to you?", "What skills do you want to build in your next role?"],
      senior: [
        "Where do you want your career to go next: deeper expertise, leading people, or something else?",
        "What would make the next few years a success for you?",
      ],
      staff: ["How do you want your role to grow over the next few years?", "What do you want to be known for in your next organization?"],
    },
    followUps: ["What are you doing today to get there?", "How would this role help you get there?"],
  }),
  e({
    id: "values-work-style",
    label: "Values & Work Style",
    round: "hr",
    aliases: ["values", "culture", "integrity", "inclusive", "inclusion", "work style", "remote", "hybrid"],
    questions: {
      junior: ["Describe the kind of team where you do your best work.", "How do you like to receive feedback?"],
      mid: ["What does a great manager do for you?", "Tell me about a workplace culture you thrived in, or one you did not."],
      senior: [
        "What values do you look for in a team, and how do you protect them?",
        "Tell me about a time company goals clashed with your values. What did you do?",
      ],
      staff: ["What kind of culture do you try to create around you?", "Tell me about a time you stood up for a principle at work."],
    },
    followUps: ["Can you give me a real example of that?", "What would be a red flag for you in a new team?"],
  }),
];

const BY_ID: ReadonlyMap<string, BehaviouralEntry> = new Map(BEHAVIOURAL_LEXICON.map((x) => [x.id, x]));

/** Behavioural fill order per Seniority_Level, used when the Job_Description names too few behaviours. */
export const BEHAVIOURAL_DEFAULTS: Readonly<Record<Seniority, readonly string[]>> = {
  junior: ["teamwork", "learning-mindset", "problem-solving", "communication", "ownership"],
  mid: ["ownership", "teamwork", "conflict-resolution", "problem-solving", "communication"],
  senior: ["leadership", "conflict-resolution", "ownership", "communication", "prioritization"],
  staff: ["leadership", "communication", "conflict-resolution", "adaptability", "ownership"],
};

/** HR round competencies in the order they are asked. */
export const HR_ROUND_IDS = ["motivation-fit", "career-goals", "values-work-style"] as const;

export function getBehaviouralEntry(id: string): BehaviouralEntry | undefined {
  return BY_ID.get(id);
}

/** Question set keyed like the technical Question_Bank (`category` = competency id). */
export function behaviouralQuestionSet(id: string, seniority: Seniority): QuestionSet | undefined {
  const entry = BY_ID.get(id);
  if (!entry) return undefined;
  return { questions: entry.questions[seniority], followUps: entry.followUps };
}

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function aliasPattern(alias: string): string {
  const stem = alias.endsWith("*");
  const body = (stem ? alias.slice(0, -1) : alias).split(/[\s-]+/).map(escapeRegExp).join("[\\s-]+");
  return stem ? `${body}[\\p{L}-]*` : body;
}

const COMPILED: readonly { entry: BehaviouralEntry; pattern: RegExp }[] = BEHAVIOURAL_LEXICON.map((entry) => ({
  entry,
  pattern: new RegExp(`(?<![\\p{L}\\p{N}])(?:${entry.aliases.map(aliasPattern).join("|")})(?![\\p{L}\\p{N}])`, "giu"),
}));

export interface BehaviourMatch {
  id: string;
  score: number;
}

/** Occurrences of each behaviour's aliases in the JD, behavioural-round entries only, score > 0. */
export function matchBehaviours(jdText: string): BehaviourMatch[] {
  const text = normalizeJdText(typeof jdText === "string" ? jdText : "").toLowerCase();
  const out: BehaviourMatch[] = [];
  for (const { entry, pattern } of COMPILED) {
    if (entry.round !== "behavioural") continue;
    pattern.lastIndex = 0;
    const score = text.match(pattern)?.length ?? 0;
    if (score > 0) out.push({ id: entry.id, score });
  }
  return out.sort((a, b) => b.score - a.score || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
}

/** Number of behavioural and HR competencies for an interview length. */
export function roundSizes(lengthMin: number): { behavioural: number; hr: number } {
  const len = Number.isFinite(lengthMin) ? lengthMin : 20;
  return { behavioural: len <= 15 ? 2 : 3, hr: len >= 30 ? 3 : 2 };
}

function competency(entry: BehaviouralEntry, weight: number, generic: boolean, required: boolean): Competency {
  return { id: entry.id, label: entry.label, category: entry.id, sourcePhrase: "", weight, generic, required };
}

/**
 * Competencies for the verbal interview: the behavioural round first (the behaviours the JD
 * stresses most, filled from the seniority defaults), then the HR round. The Scenario_Graph puts
 * the first ceil(n/2) Competencies in CORE_PROBE and the rest in SYSTEM_DEEP_DIVE, and
 * `roundSizes` keeps the behavioural count at ceil(n/2), so each stage gets exactly one round.
 *
 * The first two behavioural Competencies and Motivation & Role Fit are required to pass.
 */
export function selectBehaviouralCompetencies(
  matches: readonly BehaviourMatch[],
  seniority: Seniority,
  lengthMin: number,
): Competency[] {
  const sizes = roundSizes(lengthMin);
  const picked: Competency[] = [];
  const used = new Set<string>();
  for (const m of matches) {
    if (picked.length >= sizes.behavioural) break;
    const entry = BY_ID.get(m.id);
    if (!entry || entry.round !== "behavioural" || used.has(entry.id)) continue;
    used.add(entry.id);
    picked.push(competency(entry, Math.min(5, 2 + Math.floor(m.score / 3)), false, false));
  }
  for (const id of BEHAVIOURAL_DEFAULTS[seniority] ?? BEHAVIOURAL_DEFAULTS.mid) {
    if (picked.length >= sizes.behavioural) break;
    const entry = BY_ID.get(id);
    if (!entry || used.has(id)) continue;
    used.add(id);
    picked.push(competency(entry, 2, true, false));
  }
  const behavioural = picked.map((c, i) => ({ ...c, required: i < 2 }));
  const hr = HR_ROUND_IDS.slice(0, sizes.hr).map((id) =>
    competency(BY_ID.get(id)!, id === "motivation-fit" ? 3 : 2, true, id === "motivation-fit"),
  );
  return [...behavioural, ...hr];
}
