/**
 * Receiver wiring: maps validated Channel_Messages from the Runtime to FSM inputs and Workspace_Bridge
 * calls. Pure routing; no state of its own.
 */
import {
  parseEnvelopeJson,
  type ChannelMessage,
  type FsmInput,
  type Logger,
  type PerceptionAdapter,
  type PerceptionEvent,
  type TurnEnvelopePayload,
  type WorkspaceBridge,
} from "@avatar-flow/core";

export interface ChannelRouterDeps {
  perception: PerceptionAdapter;
  bridge: WorkspaceBridge;
  /** Id of the outstanding turn, used to scope `sync_clause_index` commands. */
  currentTurnId: () => string | null;
  /** Receives drained Perception_Events in order. */
  onPerception: (events: PerceptionEvent[]) => void;
  /** Receives FSM inputs in order. */
  onInput: (input: FsmInput) => void;
  log: Logger;
}

/** Builds the `envelope` FSM input from a `turn_envelope` payload (error or envelope JSON). */
export function envelopeInput(p: TurnEnvelopePayload): FsmInput {
  if ("error_code" in p) {
    return {
      t: "envelope",
      turnId: p.turn_id,
      result: { error: p.error_code, fallbackSpoken: p.fallback_spoken },
      duplicateRubricKeys: [],
      visualInjectionFlag: false,
    };
  }
  const { result, duplicateRubricKeys } = parseEnvelopeJson(p.envelope_json);
  return {
    t: "envelope",
    turnId: p.turn_id,
    result,
    ...(result.ok ? { envelope: result.value } : {}),
    duplicateRubricKeys,
    visualInjectionFlag: p.visual_injection_flag,
  };
}

/** Routes one validated message. Never throws. */
export function routeChannelMessage(m: ChannelMessage, d: ChannelRouterDeps): void {
  switch (m.type) {
    case "perception_event": {
      d.perception.enqueue(m.payload);
      const events = d.perception.drain();
      if (events.length > 0) d.onPerception(events);
      return;
    }
    case "vocal_telemetry": {
      const { ts_ms, ...rest } = m.payload;
      d.perception.pushTelemetry({ ts_ms, ...rest });
      return;
    }
    case "turn_envelope":
      d.onInput(envelopeInput(m.payload));
      return;
    case "playback_event":
      // The bridge sees playback first so clause-synchronized commands release before the FSM reacts.
      d.bridge.onPlayback(m.payload);
      d.onInput({ t: "playback", event: m.payload });
      return;
    case "workspace_command":
      d.bridge.submit(m.payload, d.currentTurnId());
      return;
    case "error":
      d.log.error("RUNTIME_ERROR", { code: m.payload.code, turn_id: m.payload.turn_id });
      return;
    default:
      // turn_request, fsm_snapshot, workspace_ack and metrics flow Client -> Runtime or are informational.
      return;
  }
}
