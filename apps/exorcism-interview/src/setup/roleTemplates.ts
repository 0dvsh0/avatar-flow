import type { Seniority } from "../compiler/skillLexicon.js";

export interface RoleTemplate {
  readonly id: string;
  readonly label: string;
  readonly seniority: Seniority;
  readonly jd: string;
}

/**
 * Preset roles for the behavioural + HR interview. The text describes how the person works with
 * others, because the verbal interview probes behaviours, motivation and values, not tech stacks.
 */
export const ROLE_TEMPLATES: readonly RoleTemplate[] = [
  {
    id: "software-engineer",
    label: "Software Engineer",
    seniority: "mid",
    jd: "Job Title: Software Engineer\nYou will collaborate with product managers, designers and other engineers in a fast-paced team. We look for someone who takes ownership of features end to end, communicates clearly with stakeholders, handles disagreement with respect, and stays calm under pressure when production incidents happen. You prioritize well when deadlines collide and you are eager to learn from feedback.",
  },
  {
    id: "senior-engineer",
    label: "Senior Engineer",
    seniority: "senior",
    jd: "Job Title: Senior Software Engineer\nAs a senior engineer you lead projects across teams, mentor and coach other engineers, and influence technical decisions without formal authority. You communicate trade-offs to stakeholders, resolve conflict between people and teams, own outcomes end to end, and adapt quickly when priorities change in an ambiguous environment.",
  },
  {
    id: "engineering-lead",
    label: "Engineering Lead",
    seniority: "staff",
    jd: "Job Title: Engineering Team Lead\nYou lead and grow a team of engineers: hiring, coaching, mentoring and giving honest feedback. You align stakeholders with different priorities, negotiate scope and deadlines, lead people through organizational change, and keep the team focused on customers. Our values are ownership, transparency and inclusion.",
  },
  {
    id: "graduate",
    label: "Graduate / Fresher",
    seniority: "junior",
    jd: "Job Title: Graduate Software Engineer\nOur graduate program is for curious people who love to learn and grow. You will work closely with a supportive team, pair with mentors, take initiative on small projects, explain your work clearly, and learn from feedback. We value teamwork, curiosity and a positive attitude when plans change.",
  },
  {
    id: "product-manager",
    label: "Product Manager",
    seniority: "mid",
    jd: "Job Title: Product Manager\nYou will own the roadmap for a customer-facing product, prioritize ruthlessly between competing requests, and say no with empathy. You communicate with customers, executives and engineers, build consensus across functions, resolve disagreements, and adapt when the market shifts. We look for strong ownership and a passion for user needs.",
  },
];
