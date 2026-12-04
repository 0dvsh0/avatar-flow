/**
 * BuddyBrain: BrowserBuddy's turn loop on the shared core FSM skeleton.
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
import { executeTool, type ActionLink, type ActiveTimerInfo, type ToolDeps } from "./tools/execute.js";

export const MAX_SPOKEN_WORDS = 35;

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
  actionLink?: ActionLink;
  activeTimer?: ActiveTimerInfo;
  flagged: boolean;
}

export function limitWords(text: string, max = MAX_SPOKEN_WORDS): string {
  const words = text.trim().split(/\s+/u).filter(Boolean);
  if (words.length <= max) return words.join(" ");
  return words.slice(0, max).join(" ");
}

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

    const call = routeUtterance(text);
    const outcome = await executeTool(call, this.deps, text);
    const spoken = fitEnvelope(outcome.spoken);

    const envelope = parseEnvelope({ spoken_text: spoken, target_emotion: outcome.emotion, intensity: outcome.intensity });
    if (req) {
      this.apply({ t: "envelope", turnId, result: envelope, ...(envelope.ok ? { envelope: envelope.value } : {}), duplicateRubricKeys: [], visualInjectionFlag: false });
      this.apply({ t: "playback", event: { kind: "clause_started", turn_id: turnId, clause_index: 0, text: spoken } });
    }
    return {
      turnId,
      call,
      spoken,
      emotion: outcome.emotion,
      intensity: outcome.intensity,
      lang: outcome.lang,
      ...(outcome.actionLink ? { actionLink: outcome.actionLink } : {}),
      ...(outcome.activeTimer ? { activeTimer: outcome.activeTimer } : {}),
      flagged,
    };
  }

  proactive(spoken: string): { spoken: string } {
    return { spoken: fitEnvelope(spoken) };
  }

  interrupt(): void {
    if (this.started && this.lastTurnId && this.state.outstanding) {
      this.apply({ t: "playback", event: { kind: "interrupted", turn_id: this.lastTurnId, last_clause_index: 0 } });
    }
  }

  playbackEnded(): void {
    if (this.started && this.lastTurnId && this.state.outstanding) {
      this.apply({ t: "playback", event: { kind: "turn_playback_ended", turn_id: this.lastTurnId, last_clause_index: 0 } });
    }
  }
}
