import { getInterviewMode } from "../interviewMode.js";
import { HAUNTED_FACE, REALISTIC_FACE } from "./faces.js";

export { HAUNTED_FACE, REALISTIC_FACE } from "./faces.js";

/** App_Plugin `avatar` block: two portrait-driven faces, chosen by the Interview_Mode. */
export const interviewerAvatar = {
  faces: { haunted: HAUNTED_FACE, realistic: REALISTIC_FACE },
  defaultFace: "realistic",
  selectFace: (): string => getInterviewMode(),
  usesPortrait: true,
};
