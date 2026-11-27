/**
 * Runs the effects of one FSM step in order. `snapshot` is always the last effect, so React state and the
 * FX_Bus see the state after every other effect has been dispatched. One failing effect never stops the rest.
 */
import type { ChannelSender, FsmEffect, FsmSnapshot, Logger, TurnRequest, WorkspaceBridge } from "@avatar-flow/core";

export interface EffectExecutorDeps {
  sender: ChannelSender;
  bridge: WorkspaceBridge;
  log: Logger;
  /** Requests a webcam keyframe upload (34.9). Failures are discarded. */
  requestKeyframe: () => void | Promise<void>;
  /** Latest snapshot to React state and the FX_Bus. */
  onSnapshot: (s: FsmSnapshot) => void;
  /** Optional hook to enrich a TurnRequest before it is sent over the DataChannel. */
  transformTurnRequest?: (req: TurnRequest) => TurnRequest;
}

export class EffectExecutor {
  constructor(private readonly d: EffectExecutorDeps) {}

  /** `turnId` is the outstanding turn after the step; it scopes `sync_clause_index` commands. */
  run(effects: readonly FsmEffect[], turnId: string | null): void {
    for (const fx of effects) {
      try {
        this.one(fx, turnId);
      } catch (e) {
        this.d.log.error("EFFECT_FAILED", { effect: fx.e, error: e instanceof Error ? e.message : String(e) });
      }
    }
  }

  private one(fx: FsmEffect, turnId: string | null): void {
    const d = this.d;
    switch (fx.e) {
      case "turn_request":
        d.sender.emit("turn_request", d.transformTurnRequest ? d.transformTurnRequest(fx.req) : fx.req);
        return;
      case "set_mood":
        d.sender.emit("workspace_command", fx.cmd);
        return;
      case "workspace":
        d.bridge.submit(fx.cmd, turnId);
        return;
      case "keyframe_request":
        void Promise.resolve()
          .then(d.requestKeyframe)
          .catch(() => undefined);
        return;
      case "error":
        d.log.error("FSM_ERROR", { code: fx.code });
        return;
      case "snapshot":
        d.sender.emit("fsm_snapshot", fx.snapshot);
        d.onSnapshot(fx.snapshot);
        return;
    }
  }
}
