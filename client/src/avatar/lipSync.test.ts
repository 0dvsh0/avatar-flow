import { AvatarEngine, type ChannelMessage } from "@avatar-flow/core";
import { describe, expect, it } from "vitest";
import { AvatarLipSync, PLAYOUT_LATENCY_S } from "./lipSync";

const base = { v: 1 as const, seq: 1, ts: 0 };
const msg = (type: string, payload: unknown) => ({ ...base, type, payload }) as unknown as ChannelMessage;

describe("AvatarLipSync", () => {
  it("schedules a clause on the audio clock and flushes it on interrupted", () => {
    let now = 10;
    const engine = new AvatarEngine();
    const lip = new AvatarLipSync(engine, () => now);
    lip.handleMessage(msg("playback_event", { kind: "clause_started", turn_id: "t1", clause_index: 0, text: "Hola, ¿cómo estás hoy?" }));
    expect(engine.scheduler.pending).toBeGreaterThan(3);
    now = 10 + PLAYOUT_LATENCY_S + 0.2;
    const speaking = engine.tick(now);
    engine.tick(now + 0.1);
    expect(speaking.visemes.length).toBe(8);
    lip.handleMessage(msg("playback_event", { kind: "interrupted", turn_id: "t1", last_clause_index: 0 }));
    expect(engine.scheduler.pending).toBe(0);
    expect(engine.current.visemes[0]).toBe(1);
  });

  it("drives the emotion target from a valid envelope only", () => {
    const engine = new AvatarEngine();
    const lip = new AvatarLipSync(engine, () => 0);
    lip.handleMessage(
      msg("turn_envelope", {
        turn_id: "t1",
        envelope_json: JSON.stringify({ spoken_text: "Fine.", target_emotion: "possessed", intensity: 1 }),
        visual_injection_flag: false,
      }),
    );
    for (let i = 1; i <= 120; i++) engine.tick(i / 60);
    expect(engine.current.emotion[3]).toBeGreaterThan(0.9); // rage
    lip.handleMessage(msg("turn_envelope", { turn_id: "t2", envelope_json: "{not json", visual_injection_flag: false }));
    for (let i = 121; i <= 180; i++) engine.tick(i / 60);
    expect(engine.current.emotion[3]).toBeGreaterThan(0.9);
  });
});
