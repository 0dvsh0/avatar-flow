/**
 * BuddyBrain: BrowserBuddy's turn loop on the shared skeleton.
 *
 * Every utterance runs through the same core FSM as App 1 (`startFsm` / `step`): the final
 * transcript is a DUPLEX_AUDIO perception, the FSM emits a Turn_Request, the deterministic router
 * and tools produce the reply, the reply is validated by the strict Turn_Envelope schema (at most 30
 * spoken words), and the envelope and playback events are fed back. A barge-in is an `interrupted`
 * playback event, so the FSM state and the avatar queue flush stay consistent.
 */
import {
  parseEnvelope,
  parseScenarioGraph,
  initialFsmState,
  screenInjection,
  startFsm,
  step,
  type Emotion,
  type FsmEffect,
  type FsmState,
  type ScenarioGraph,
  type SpokenLanguage,
} from "@avatar-flow/core";
import { buddyPersona } from "./persona.js";
import scenarioJson from "./browser-buddy.scenario.json";
import { routeUtterance, type ToolCall } from "./router/intent.js";
import { executeTool, type ToolDeps } from "./tools/execute.js";

export const MAX_SPOKEN_WORDS = 30;

const parsed = parseScenarioGraph(scenarioJson);
if (!parsed.ok) throw new Error(`browser-buddy scenario invalid: ${parsed.errors.map((e) => e.path).join(", ")}`);
export const buddyGraph: ScenarioGraph = parsed.graph;

export interface BuddyTurn {
  turnId: string;
  call: ToolCall;
  spoken: string;
  emotion: Emotion;
  intensity: number;
  lang: SpokenLanguage;
  detail?: string;
  /** The transcript matched a prompt-injection pattern; tools still run, but nothing is trusted. */
  flagged: boolean;
}

export function limitWords(text: string, max = MAX_SPOKEN_WORDS): string {
  const words = text.trim().split(/\s+/u).filter(Boolean);
  if (words.length <= max) return words.join(" ");
  return words.slice(0, max).join(" ");
}

/** Japanese and other unspaced scripts: the Envelope counts characters via `countWords`; stay safe by length. */
function fitEnvelope(spoken: string): string {
  let text = limitWords(spoken);
  for (let i = 0; i < 8; i++) {
    const r = parseEnvelope({ spoken_text: text, target_emotion: "neutral", intensity: 0 });
    if (r.ok) return r.value.spoken_text;
    text = [...text].slice(0, Math.floor([...text].length * 0.8)).join("");
    if (!text) break;
  }
  return "Okay.";
}

export class BuddyBrain {
  private state: FsmState = initialFsmState();
  private started = false;
  private turnSeq = 0;
  private lastTurnId: string | null = null;

  constructor(
    private readonly deps: ToolDeps,
    private readonly clock: () => number = deps.now,
  ) {}

  get fsm(): Readonly<FsmState> {
    return this.state;
  }

  start(): void {
    const r = startFsm(buddyGraph, buddyPersona, "", this.clock());
    if (!r.ok) throw new Error(`browser-buddy graph failed validation: ${r.findings.map((f) => f.code).join(", ")}`);
    this.state = r.state;
    this.started = true;
  }

  private apply(input: Parameters<typeof step>[2]): FsmEffect[] {
    const out = step(buddyGraph, this.state, input);
    this.state = out.state;
    return out.effects;
  }

  /** One user turn. Resolves with the validated reply to speak. */
  async handleUtterance(transcript: string): Promise<BuddyTurn | null> {
    if (!this.started) this.start();
    const text = transcript.trim().slice(0, 600);
    if (!text) return null;
    const now = this.clock();
    const flagged = screenInjection(text).flagged;
    const effects = this.apply({
      t: "perception",
      now,
      event: { kind: "DUPLEX_AUDIO", ts: Math.max(0, Math.round(now)), source: "browser-buddy", priority: "high", transcript: text, is_final: true, start_ms: 0, end_ms: 0 },
    });
    const req = effects.find((e): e is Extract<FsmEffect, { e: "turn_request" }> => e.e === "turn_request");
    const turnId = req?.req.turn_id ?? `local-${++this.turnSeq}`;
    this.lastTurnId = turnId;

    const call = routeUtterance(text, this.deps.lastPage() !== null);
    const outcome = await executeTool(call, this.deps, text);
    const spoken = fitEnvelope(outcome.spoken);

    const envelope = parseEnvelope({ spoken_text: spoken, target_emotion: outcome.emotion, intensity: outcome.intensity });
    if (req) {
      this.apply({ t: "envelope", turnId, result: envelope, ...(envelope.ok ? { envelope: envelope.value } : {}), duplicateRubricKeys: [], visualInjectionFlag: false });
      this.apply({ t: "playback", event: { kind: "clause_started", turn_id: turnId, clause_index: 0, text: spoken } });
    }
    return { turnId, call, spoken, emotion: outcome.emotion, intensity: outcome.intensity, lang: outcome.lang, ...(outcome.detail ? { detail: outcome.detail } : {}), flagged };
  }

  /** Speech for a reminder that woke the Buddy (no user turn). */
  proactive(spoken: string): { spoken: string } {
    return { spoken: fitEnvelope(spoken) };
  }

  /** The user spoke over the Buddy (Barge_In). */
  interrupt(): void {
    if (this.started && this.lastTurnId && this.state.outstanding) {
      this.apply({ t: "playback", event: { kind: "interrupted", turn_id: this.lastTurnId, last_clause_index: 0 } });
    }
  }

  /** Playback of the last turn finished. */
  playbackEnded(): void {
    if (this.started && this.lastTurnId && this.state.outstanding) {
      this.apply({ t: "playback", event: { kind: "turn_playback_ended", turn_id: this.lastTurnId, last_clause_index: 0 } });
    }
  }
}
