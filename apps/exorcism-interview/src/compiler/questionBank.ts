// Versioned Question_Bank: question prompts and follow-up probes keyed by
// Skill_Lexicon category and Seniority_Level (Req 7.7).
// Every category/level has at least 2 questions and 2 follow-ups, each <= 200 characters.
// Static data only. No text here is derived from any Job_Description.

import { behaviouralQuestionSet } from "./behavioural.js";
import type { Seniority, SkillCategory } from "./skillLexicon.js";

export const QUESTION_BANK_VERSION = "1.0.0";
export const QUESTION_MAX_CHARS = 200;

export interface QuestionSet {
  questions: readonly string[];
  followUps: readonly string[];
}

export type QuestionBank = Readonly<Record<SkillCategory, Readonly<Record<Seniority, QuestionSet>>>>;

export const QUESTION_BANK: QuestionBank = {
  frontend: {
    junior: {
      questions: [
        "Explain how you would build a simple form that validates input and shows errors to the user.",
        "What is the difference between a component's props and its state?",
      ],
      followUps: [
        "What would you change if the form needed to work with a keyboard only?",
        "Where would you keep that state if two sibling components needed it?",
      ],
    },
    mid: {
      questions: [
        "A page feels slow after a new feature shipped. How do you find out why and fix it?",
        "How do you structure state in a medium-sized single-page app?",
      ],
      followUps: [
        "Which measurement would convince you the fix actually worked?",
        "When would you move state out of a component into a shared store?",
      ],
    },
    senior: {
      questions: [
        "How would you design a component library shared by several product teams?",
        "Describe your approach to rendering performance and bundle size for a large web app.",
      ],
      followUps: [
        "How do you handle breaking changes for teams that cannot upgrade right away?",
        "What budget would you enforce in CI, and what happens when it is exceeded?",
      ],
    },
    staff: {
      questions: [
        "How would you set the frontend architecture direction for several teams over the next two years?",
        "How do you decide between a micro-frontend split and a single shared codebase?",
      ],
      followUps: [
        "How would you measure whether the architecture is helping teams ship?",
        "What organizational conditions would make you reverse that decision?",
      ],
    },
  },
  backend: {
    junior: {
      questions: [
        "Walk me through what happens when a client sends a request to a REST endpoint you wrote.",
        "How would you handle an error from a database call inside an API handler?",
      ],
      followUps: [
        "Which status code would you return, and why?",
        "What should the client see, and what should only appear in logs?",
      ],
    },
    mid: {
      questions: [
        "How would you design a paginated endpoint that stays correct while data is being inserted?",
        "Describe how you would make a slow endpoint faster.",
      ],
      followUps: [
        "What are the trade-offs of cursor pagination compared to offset pagination?",
        "How would you prove the bottleneck before changing anything?",
      ],
    },
    senior: {
      questions: [
        "How would you design an idempotent payment-style API that clients may retry?",
        "When would you split a service out of a monolith, and when would you not?",
      ],
      followUps: [
        "How do you store and expire idempotency keys safely?",
        "How would you handle data that both services used to share?",
      ],
    },
    staff: {
      questions: [
        "How would you plan a migration of a critical service to a new architecture with no downtime?",
        "How do you define service boundaries and ownership across many teams?",
      ],
      followUps: [
        "What is your rollback plan if the migration goes wrong halfway?",
        "How do you keep those boundaries from eroding over time?",
      ],
    },
  },
  data: {
    junior: {
      questions: [
        "Explain the difference between an inner join and a left join with a small example.",
        "How would you find duplicate rows in a table?",
      ],
      followUps: [
        "What happens to rows with no match in each case?",
        "How would you then remove the duplicates safely?",
      ],
    },
    mid: {
      questions: [
        "How would you design the tables for an orders system with customers, products and returns?",
        "A query that used to be fast is now slow. How do you investigate?",
      ],
      followUps: [
        "Which constraints and indexes would you add, and why?",
        "How do you read a query plan to spot the problem?",
      ],
    },
    senior: {
      questions: [
        "How would you design a reliable daily data pipeline that tolerates late and duplicate records?",
        "How do you choose between a relational store, a document store and a warehouse?",
      ],
      followUps: [
        "How do you make a failed run safe to retry?",
        "What access patterns would push you toward each option?",
      ],
    },
    staff: {
      questions: [
        "How would you build a company-wide data platform strategy that serves analytics and product teams?",
        "How do you govern data quality and schema changes across many producers?",
      ],
      followUps: [
        "How do you measure whether the platform is trusted by its users?",
        "What happens when a producer breaks a contract without warning?",
      ],
    },
  },
  mobile: {
    junior: {
      questions: [
        "Explain the lifecycle of a screen in a mobile app and why it matters.",
        "How would you display a list of items loaded from a server?",
      ],
      followUps: [
        "What can go wrong if work continues after the screen is closed?",
        "How would you show loading and error states to the user?",
      ],
    },
    mid: {
      questions: [
        "How would you make an app usable when the network is slow or unavailable?",
        "How do you find and fix a memory leak in a mobile app?",
      ],
      followUps: [
        "How do you resolve conflicts when the device comes back online?",
        "Which tools would you use to confirm the leak is gone?",
      ],
    },
    senior: {
      questions: [
        "How would you architect a mobile app so several teams can work on it without blocking each other?",
        "How do you reduce app startup time and battery use?",
      ],
      followUps: [
        "How would you enforce module boundaries over time?",
        "What would you measure on real devices rather than in a simulator?",
      ],
    },
    staff: {
      questions: [
        "How would you plan a cross-platform strategy for a product with large iOS and Android teams?",
        "How do you design a release process that limits the damage of a bad mobile release?",
      ],
      followUps: [
        "What would make you choose native code over a shared codebase?",
        "How do you handle users who stay on old versions for months?",
      ],
    },
  },
  infrastructure: {
    junior: {
      questions: [
        "What is a container, and how does it differ from a virtual machine?",
        "How would you check why a service on a Linux server is not responding?",
      ],
      followUps: [
        "Why is a container image usually smaller and faster to start?",
        "Which logs and commands would you look at first?",
      ],
    },
    mid: {
      questions: [
        "Describe a CI/CD pipeline you would set up for a web service.",
        "How would you manage configuration and secrets across environments?",
      ],
      followUps: [
        "How would the pipeline stop a bad build from reaching production?",
        "How do you rotate a secret without downtime?",
      ],
    },
    senior: {
      questions: [
        "How would you design deployments with zero downtime and fast rollback?",
        "What would you monitor and alert on for a critical production service?",
      ],
      followUps: [
        "How do you handle a database migration in that setup?",
        "How do you keep alerts useful and avoid alert fatigue?",
      ],
    },
    staff: {
      questions: [
        "How would you design a multi-region platform with defined recovery objectives?",
        "How do you manage cloud cost and reliability trade-offs across many teams?",
      ],
      followUps: [
        "How would you test that recovery plan regularly?",
        "Which signals tell you a cost-saving change is hurting reliability?",
      ],
    },
  },
  testing: {
    junior: {
      questions: [
        "What makes a good unit test, and what makes a bad one?",
        "How would you test a function that returns the total price of a shopping cart?",
      ],
      followUps: [
        "How do you keep a test from breaking on unrelated changes?",
        "Which edge cases would you add first?",
      ],
    },
    mid: {
      questions: [
        "How do you decide what to cover with unit, integration and end-to-end tests?",
        "A test fails only some of the time. How do you handle it?",
      ],
      followUps: [
        "What is the cost of leaning too heavily on end-to-end tests?",
        "How do you tell a flaky test from a real race condition?",
      ],
    },
    senior: {
      questions: [
        "How would you build a test strategy for a service with many external dependencies?",
        "How do you test code that depends on time, randomness or concurrency?",
      ],
      followUps: [
        "When would you choose contract tests over mocks?",
        "How do you keep those tests deterministic in CI?",
      ],
    },
    staff: {
      questions: [
        "How would you raise quality across several teams without slowing delivery?",
        "How do you decide which quality metrics are worth tracking?",
      ],
      followUps: [
        "How do you avoid teams gaming those metrics?",
        "What would you stop doing if the test suite became too slow?",
      ],
    },
  },
  security: {
    junior: {
      questions: [
        "What is SQL injection, and how do you prevent it?",
        "Why should you never store passwords in plain text?",
      ],
      followUps: [
        "What does a parameterized query do differently?",
        "What should you use instead, and why is it slow on purpose?",
      ],
    },
    mid: {
      questions: [
        "How would you implement login and session handling for a web application?",
        "Explain cross-site scripting and how you would defend against it.",
      ],
      followUps: [
        "How do you protect session tokens from theft?",
        "What is the difference between output encoding and input validation here?",
      ],
    },
    senior: {
      questions: [
        "How would you run a threat model for a new service that handles customer data?",
        "How do you design authorization so permissions stay correct as the product grows?",
      ],
      followUps: [
        "Which threat would you prioritize first, and why?",
        "How do you test that a permission check cannot be bypassed?",
      ],
    },
    staff: {
      questions: [
        "How would you build a security program that developers actually follow?",
        "How would you lead the response to a serious breach in a production system?",
      ],
      followUps: [
        "How do you balance security controls against developer speed?",
        "What would you change afterwards so it cannot recur?",
      ],
    },
  },
  generalist: {
    junior: {
      questions: [
        "Tell me about a bug you found and how you tracked it down.",
        "How do you approach a problem you have never solved before?",
      ],
      followUps: [
        "What did you try first, and what did you learn from it?",
        "When do you decide to ask for help?",
      ],
    },
    mid: {
      questions: [
        "Describe a feature you built from start to finish and the decisions you made.",
        "How do you review a teammate's code?",
      ],
      followUps: [
        "What would you do differently if you built it again?",
        "How do you give feedback that is useful and kind?",
      ],
    },
    senior: {
      questions: [
        "Describe a technical decision with real trade-offs that you led.",
        "How do you mentor engineers and raise the quality of a team's work?",
      ],
      followUps: [
        "What evidence did you use to choose between the options?",
        "How do you know the mentoring is working?",
      ],
    },
    staff: {
      questions: [
        "Describe a time you changed the technical direction of an organization.",
        "How do you influence teams that do not report to you?",
      ],
      followUps: [
        "How did you handle people who disagreed with you?",
        "How did you measure the outcome?",
      ],
    },
  },
};

/**
 * Question set for a technical Skill_Lexicon category, or for a behavioural/HR competency id
 * (behavioural Competencies use their own id as `category`).
 */
export function getQuestionSet(category: SkillCategory | string, seniority: Seniority): QuestionSet | undefined {
  const technical = (QUESTION_BANK as Readonly<Record<string, Readonly<Record<Seniority, QuestionSet>>>>)[category];
  return technical ? technical[seniority] : behaviouralQuestionSet(category, seniority);
}
