import { readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import {
  CHANNEL_TYPES,
  ChannelMessageSchema,
  ChannelReceiver,
  ChannelSender,
  MAX_CHANNEL_MESSAGE_BYTES,
  channelJsonSchema,
  type ChannelMessage,
} from "./channel.js";

const fixtureDir = join(dirname(fileURLToPath(import.meta.url)), "../../golden/channel-fixtures");
function load(kind: "valid" | "invalid"): Array<[string, unknown]> {
  const dir = join(fixtureDir, kind);
  return readdirSync(dir)
    .filter((f) => f.endsWith(".json"))
    .map((f) => [f, JSON.parse(readFileSync(join(dir, f), "utf8")) as unknown]);
}

function logger() {
  const events: Array<{ event: string; fields: Record<string, unknown> }> = [];
  return { events, error: (event: string, fields: Record<string, unknown>) => events.push({ event, fields }) };
}

const errorPayload = { code: "TTS_FAILED", turn_id: "t1", clause_index: 0 };

describe("Channel_Fixture_Set", () => {
  it.each(load("valid"))("accepts valid fixture %s", (_name, msg) => {
    expect(ChannelMessageSchema.safeParse(msg).success).toBe(true);
  });
  it.each(load("invalid"))("rejects invalid fixture %s", (_name, msg) => {
    expect(ChannelMessageSchema.safeParse(msg).success).toBe(false);
  });
  it("covers all ten message types with a valid fixture", () => {
    const types = new Set(load("valid").map(([, m]) => (m as { type: string }).type));
    expect([...types].sort()).toEqual([...CHANNEL_TYPES].sort());
  });
});

describe("ChannelSender", () => {
  it("numbers messages from 1 in steps of 1 and stamps ts_ms from the clock", () => {
    const sent: string[] = [];
    const sender = new ChannelSender((j) => sent.push(j), () => 1234.9);
    expect(sender.emit("error", errorPayload)).toEqual({ ok: true });
    expect(sender.emit("error", errorPayload)).toEqual({ ok: true });
    const msgs = sent.map((j) => JSON.parse(j) as ChannelMessage);
    expect(msgs.map((m) => m.seq)).toEqual([1, 2]);
    expect(msgs[0]?.ts_ms).toBe(1234);
    expect(Object.keys(msgs[0] as object)).toEqual(["v", "type", "seq", "ts_ms", "payload"]);
  });

  it("rejects oversize messages, logs MESSAGE_TOO_LARGE and consumes no seq", () => {
    const sent: string[] = [];
    const log = logger();
    const sender = new ChannelSender((j) => sent.push(j), () => 0, log);
    const big = { code: "X", message: "a".repeat(MAX_CHANNEL_MESSAGE_BYTES) };
    expect(sender.emit("error", big)).toEqual({ ok: false, code: "MESSAGE_TOO_LARGE" });
    expect(sent).toEqual([]);
    expect(log.events[0]?.event).toBe("MESSAGE_TOO_LARGE");
    sender.emit("error", errorPayload);
    expect((JSON.parse(sent[0] as string) as ChannelMessage).seq).toBe(1);
  });

  it("measures the limit in UTF-8 bytes, not characters", () => {
    const sent: string[] = [];
    const sender = new ChannelSender((j) => sent.push(j), () => 0);
    // 3-byte characters: 30,000 chars = 90,000 bytes but well under 65,536 characters.
    expect(sender.emit("error", { code: "X", message: "€".repeat(30_000) })).toEqual({
      ok: false,
      code: "MESSAGE_TOO_LARGE",
    });
  });

  it("accepts a message of exactly the limit", () => {
    const sent: string[] = [];
    const sender = new ChannelSender((j) => sent.push(j), () => 0);
    const probe = JSON.stringify({ v: 1, type: "error", seq: 1, ts_ms: 0, payload: { code: "X", message: "" } });
    const pad = MAX_CHANNEL_MESSAGE_BYTES - probe.length;
    expect(sender.emit("error", { code: "X", message: "a".repeat(pad) })).toEqual({ ok: true });
    expect(new TextEncoder().encode(sent[0] as string).length).toBe(MAX_CHANNEL_MESSAGE_BYTES);
  });

  it("rejects an invalid payload without consuming seq", () => {
    const sent: string[] = [];
    const sender = new ChannelSender((j) => sent.push(j), () => 0);
    expect(sender.emit("error", { nope: 1 })).toEqual({ ok: false, code: "INVALID_MESSAGE" });
    sender.emit("error", errorPayload);
    expect((JSON.parse(sent[0] as string) as ChannelMessage).seq).toBe(1);
  });
});

describe("ChannelReceiver", () => {
  const msg = (seq: number) => JSON.stringify({ v: 1, type: "error", seq, ts_ms: 0, payload: errorPayload });

  it("delivers valid messages with increasing seq, allowing gaps", () => {
    const got: ChannelMessage[] = [];
    const rx = new ChannelReceiver((m) => got.push(m), logger());
    rx.receive(msg(1));
    rx.receive(msg(5));
    expect(got.map((m) => m.seq)).toEqual([1, 5]);
    expect(rx.invalidCount).toBe(0);
  });

  it("drops duplicate and lower seq, counts them and logs expected and received", () => {
    const got: ChannelMessage[] = [];
    const log = logger();
    const rx = new ChannelReceiver((m) => got.push(m), log);
    rx.receive(msg(3));
    rx.receive(msg(3));
    rx.receive(msg(2));
    expect(got).toHaveLength(1);
    expect(rx.invalidCount).toBe(2);
    expect(log.events[0]?.fields).toMatchObject({ expected: 4, received: 3 });
  });

  it("drops schema failures, logs type or unknown, and keeps lastSeq unchanged", () => {
    const got: ChannelMessage[] = [];
    const log = logger();
    const rx = new ChannelReceiver((m) => got.push(m), log);
    rx.receive("not json");
    rx.receive(JSON.stringify({ v: 1, type: "error", seq: 7, ts_ms: 0, payload: {} }));
    rx.receive(msg(1));
    expect(rx.invalidCount).toBe(2);
    expect(log.events.map((e) => e.fields.type)).toEqual(["unknown", "error"]);
    expect(got).toHaveLength(1);
  });
});

describe("channelJsonSchema", () => {
  it("has one branch per message type, each closed to unknown keys", () => {
    const branches = (channelJsonSchema as { oneOf: Array<Record<string, unknown>> }).oneOf;
    expect(branches).toHaveLength(CHANNEL_TYPES.length);
    for (const b of branches) expect(b.additionalProperties).toBe(false);
  });
});
