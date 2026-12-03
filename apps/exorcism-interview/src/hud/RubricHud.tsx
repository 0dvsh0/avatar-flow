import type { AppPanelProps, FsmSnapshot, ScenarioGraph } from "@avatar-flow/core";
import { useMemo, useState, useSyncExternalStore } from "react";
import { workspaceStore } from "../workspace/store.js";
import { buildHudModel, type HudModel, type InterviewMode } from "./hudModel.js";
import "./RubricHud.css";

/** Optional host data the Hud reads from `session` (or from the matching props). */
export interface HudSession {
  graph?: ScenarioGraph | null;
  interviewMode?: InterviewMode | null;
}

export interface RubricHudProps extends AppPanelProps<FsmSnapshot | null, unknown> {
  graph?: ScenarioGraph | null;
  interviewMode?: InterviewMode | null;
}

function sessionOf(session: unknown): HudSession {
  return typeof session === "object" && session !== null ? (session as HudSession) : {};
}

/** Presentational view: renders straight from the model, so a new snapshot shows on the next render (Req 12.3). */
export function RubricHudView({ model, defaultCollapsed = false }: { model: HudModel; defaultCollapsed?: boolean }) {
  const [collapsed, setCollapsed] = useState(defaultCollapsed);
  return (
    <section className="rh-root" aria-label="Interview rubric" data-collapsed={collapsed ? "true" : "false"}>
      <div className="rh-header">
        <span className="rh-stat">
          <span className="rh-key">Stage</span> <span data-testid="rh-stage">{model.stageLabel}</span>
        </span>
        <span className="rh-stat">
          <span className="rh-key">Time left</span> <span data-testid="rh-remaining">{model.remainingText}</span>
        </span>
        <button
          type="button"
          className="rh-toggle"
          aria-expanded={!collapsed}
          onClick={() => setCollapsed((c) => !c)}
        >
          {collapsed ? "Show rubric" : "Hide rubric"}
        </button>
      </div>
      {collapsed ? null : (
        <div className="rh-body" role="status" aria-live="polite">
          <div className="rh-meta">
            <span className="rh-stat">
              <span className="rh-key">Tension</span> <span data-testid="rh-tension">{model.tensionText}</span>
            </span>
            <span className="rh-stat">
              <span className="rh-key">Interview mode</span> <span data-testid="rh-mode">{model.interviewModeText}</span>
            </span>
            <span className="rh-stat">
              <span className="rh-key">Verified</span> {model.verifiedCount}/{model.totalCount}
            </span>
          </div>
          <ul className="rh-nodes">
            {model.nodes.map((n) => (
              <li key={n.id} className="rh-node" data-node={n.id} data-status={n.status}>
                <span className="rh-glyph" aria-hidden="true">
                  {n.glyph}
                </span>
                <span className="rh-label">{n.label}</span>
                <span className="rh-required" data-required={n.required ? "true" : "false"}>
                  {n.requiredText}
                </span>
                <span className="rh-status">{n.statusText}</span>
              </li>
            ))}
          </ul>
          {model.rejected.length > 0 ? (
            <ul className="rh-rejected" aria-label="Rejected rubric updates">
              {model.rejected.map((r, i) => (
                <li key={i} className="rh-reject" data-code={r.code}>
                  Rejected: <code>{r.code}</code>
                  {r.nodeId !== null ? (
                    <>
                      {" "}
                      (node <code>{r.nodeId}</code>)
                    </>
                  ) : null}
                </li>
              ))}
            </ul>
          ) : null}
        </div>
      )}
    </section>
  );
}

/** Rubric_HUD (Requirement 12). Normal flow only; creates no canvas or GPU context. */
export function Hud(props: RubricHudProps) {
  const ws = useSyncExternalStore(workspaceStore.subscribe, workspaceStore.getSnapshot, workspaceStore.getSnapshot);
  const session = sessionOf(props.session);
  const graph = props.graph ?? session.graph ?? null;
  const interviewMode = props.interviewMode ?? session.interviewMode ?? null;
  const snapshot = props.snapshot;
  const stateId = snapshot?.state_id;
  const remainingMs = stateId !== undefined ? (ws.timers[stateId]?.remainingMs ?? null) : null;
  const model = useMemo(
    () => buildHudModel(snapshot, graph, { remainingMs, interviewMode }),
    [snapshot, graph, remainingMs, interviewMode],
  );
  return <RubricHudView model={model} />;
}
