/**
 * PeerConnection setup (Requirements 18.5, 31.1, 31.5).
 *
 * The offer contains exactly one video section (receive only), one audio section (send and receive) and
 * one `events` DataChannel. No WebGL/WebGPU context is created here.
 */
import { ChannelReceiver, ChannelSender, type ChannelMessage, type Logger } from "@avatar-flow/core";
import type { SdpDescription } from "./api";

export const EVENTS_CHANNEL_LABEL = "events";
export const ICE_GATHER_TIMEOUT_MS = 3_000;

export interface RtcOptions {
  micStream: MediaStream;
  onVideoStream: (s: MediaStream) => void;
  onAudioStream: (s: MediaStream) => void;
  onPeerState: (s: RTCPeerConnectionState) => void;
  onChannelOpen: (sender: ChannelSender) => void;
  onChannelClose?: () => void;
  onMessage: (m: ChannelMessage) => void;
  log: Logger;
  now?: () => number;
  /** Test seam. */
  createPeer?: () => RTCPeerConnection;
}

export interface RtcConnection {
  readonly pc: RTCPeerConnection;
  readonly receiver: ChannelReceiver;
  createOffer(): Promise<SdpDescription>;
  applyAnswer(answer: SdpDescription): Promise<void>;
  close(): void;
}

function waitForIce(pc: RTCPeerConnection, timeoutMs: number): Promise<void> {
  if (pc.iceGatheringState === "complete") return Promise.resolve();
  return new Promise((resolve) => {
    const done = () => {
      clearTimeout(timer);
      pc.removeEventListener("icegatheringstatechange", onChange);
      resolve();
    };
    const onChange = () => {
      if (pc.iceGatheringState === "complete") done();
    };
    const timer = setTimeout(done, timeoutMs);
    pc.addEventListener("icegatheringstatechange", onChange);
  });
}

export function createRtcConnection(opts: RtcOptions): RtcConnection {
  const pc = opts.createPeer ? opts.createPeer() : new RTCPeerConnection();
  const now = opts.now ?? (() => Date.now());

  // Section order: video (recv), audio (send and recv), data.
  pc.addTransceiver("video", { direction: "recvonly" });
  const micTrack = opts.micStream.getAudioTracks()[0];
  if (micTrack) {
    pc.addTransceiver(micTrack, { direction: "sendrecv", streams: [opts.micStream] });
  } else {
    pc.addTransceiver("audio", { direction: "sendrecv" });
  }

  const receiver = new ChannelReceiver((m) => opts.onMessage(m), opts.log);
  const channel = pc.createDataChannel(EVENTS_CHANNEL_LABEL, { ordered: true });
  channel.onopen = () => {
    opts.onChannelOpen(new ChannelSender((json) => channel.send(json), now, opts.log));
  };
  channel.onclose = () => opts.onChannelClose?.();
  channel.onmessage = (ev: MessageEvent) => {
    if (typeof ev.data === "string") receiver.receive(ev.data);
    else opts.log.error("INVALID_MESSAGE", { type: "unknown", error: "non-text DataChannel message" });
  };

  pc.ontrack = (ev) => {
    const stream = ev.streams[0] ?? new MediaStream([ev.track]);
    if (ev.track.kind === "video") opts.onVideoStream(stream);
    else if (ev.track.kind === "audio") opts.onAudioStream(stream);
  };
  pc.onconnectionstatechange = () => opts.onPeerState(pc.connectionState);

  return {
    pc,
    receiver,
    async createOffer() {
      await pc.setLocalDescription(await pc.createOffer());
      await waitForIce(pc, ICE_GATHER_TIMEOUT_MS);
      const d = pc.localDescription;
      if (!d) throw new Error("no local description");
      return { sdp: d.sdp, type: "offer" };
    },
    async applyAnswer(answer) {
      await pc.setRemoteDescription({ type: "answer", sdp: answer.sdp });
    },
    close() {
      channel.onopen = channel.onclose = channel.onmessage = null;
      pc.ontrack = null;
      pc.onconnectionstatechange = null;
      try {
        channel.close();
      } catch {
        /* already closed */
      }
      pc.close();
    },
  };
}
