import json

from avatar_runtime.protocol.schemas import MAX_CHANNEL_MESSAGE_BYTES
from avatar_runtime.protocol.sender import ChannelReceiver, ChannelSender


class Log:
    def __init__(self):
        self.events = []

    def error(self, message, **fields):
        self.events.append((message, fields))


ACK = {"command_id": "c1", "status": "applied"}


def make():
    out, log = [], Log()
    return ChannelSender(out.append, lambda: 1234.7, log), out, log


def test_key_order_seq_and_ts():
    s, out, _ = make()
    assert s.emit("workspace_ack", ACK).ok
    assert s.emit("workspace_ack", ACK).ok
    assert list(json.loads(out[0]).keys()) == ["v", "type", "seq", "ts_ms", "payload"]
    assert [json.loads(m)["seq"] for m in out] == [1, 2]
    assert json.loads(out[0])["ts_ms"] == 1234


def test_invalid_payload_consumes_no_seq():
    s, out, log = make()
    r = s.emit("workspace_ack", {"command_id": "c1", "status": "applied", "extra": 1})
    assert (r.ok, r.code) == (False, "INVALID_MESSAGE")
    assert out == [] and log.events[0][0] == "INVALID_MESSAGE"
    s.emit("workspace_ack", ACK)
    assert json.loads(out[0])["seq"] == 1


def test_too_large_consumes_no_seq():
    s, out, log = make()
    r = s.emit("error", {"code": "X", "message": "a" * MAX_CHANNEL_MESSAGE_BYTES})
    assert (r.ok, r.code) == (False, "MESSAGE_TOO_LARGE")
    assert out == [] and log.events[0][0] == "MESSAGE_TOO_LARGE"
    s.emit("error", {"code": "X"})
    assert json.loads(out[0])["seq"] == 1


def test_size_limit_counts_utf8_bytes():
    s, out, _ = make()
    # 3-byte characters: under the limit in characters, over it in bytes.
    r = s.emit("error", {"code": "X", "message": "€" * 30_000})
    assert r.code == "MESSAGE_TOO_LARGE"


def test_receiver_monotonic_and_invalid_count():
    s, out, _ = make()
    s.emit("workspace_ack", ACK)
    s.emit("workspace_ack", ACK)
    got, log = [], Log()
    r = ChannelReceiver(got.append, log)
    r.receive(out[1])
    r.receive(out[0])  # seq 1 after 2: out of order
    r.receive(out[1])  # duplicate
    r.receive("not json")
    r.receive(json.dumps({"v": 1, "type": "bogus", "seq": 9, "ts_ms": 0, "payload": {}}))
    assert len(got) == 1 and got[0]["seq"] == 2
    assert r.invalid_count == 4
    assert [e[0] for e in log.events] == [
        "SEQ_OUT_OF_ORDER",
        "SEQ_OUT_OF_ORDER",
        "INVALID_MESSAGE",
        "INVALID_MESSAGE",
    ]
