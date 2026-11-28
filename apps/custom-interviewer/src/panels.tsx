import type { AppPanelProps, FsmSnapshot } from "@avatar-flow/core";
import { useSyncExternalStore } from "react";
import { Hud as RubricHud, type RubricHudProps } from "./hud/RubricHud.js";
import { getInterviewMode, subscribeInterviewMode, type InterviewMode } from "./interviewMode.js";
import { Workspace as InterviewWorkspace } from "./workspace/InterviewWorkspace.js";
import "./panels.css";

export function useInterviewMode(): InterviewMode {
  return useSyncExternalStore(subscribeInterviewMode, getInterviewMode, getInterviewMode);
}

/** Human-readable stage name from an FSM state id, e.g. `LIVE_CODING_SABOTAGE` -> `live coding sabotage`. */
export function stageText(stateId: string | undefined): string {
  return stateId ? stateId.replace(/_/g, " ").toLowerCase() : "not started";
}

export function announcementText(mode: InterviewMode, stateId: string | undefined): string {
  return `Interview mode: ${mode}. Interview stage: ${stageText(stateId)}.`;
}

/** ARIA live region announcing Interview_Mode and Interview_Stage changes (Req 19.5). */
export function InterviewAnnouncer({ mode, stateId }: { mode: InterviewMode; stateId: string | undefined }) {
  return (
    <div className="sw-visually-hidden" role="status" aria-live="polite" aria-atomic="true">
      {announcementText(mode, stateId)}
    </div>
  );
}

type PanelProps = AppPanelProps<FsmSnapshot | null, unknown>;

export function Workspace(props: PanelProps) {
  const mode = useInterviewMode();
  return (
    <div className="sw-panel" data-interview-mode={mode}>
      <InterviewAnnouncer mode={mode} stateId={props.snapshot?.state_id} />
      <InterviewWorkspace {...props} />
    </div>
  );
}

export function Hud(props: RubricHudProps) {
  const mode = useInterviewMode();
  return <RubricHud {...props} interviewMode={props.interviewMode ?? mode} />;
}
