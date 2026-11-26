"""Outbound socket audit: the Runtime_Process_Tree may connect only to Local_Addresses (Req 3.10).

Run on WSL2 Linux while the Runtime starts and a Session is active:
    python -m bench.socket_audit --runtime-pid PID [--duration 60] [--interval 0.5] [--extra-local CIDR ...]

Samples /proc/net/{tcp,tcp6,udp,udp6} for sockets owned by the tree. A remote address counts as local when it
is loopback, link-local, unspecified, assigned to this host's interfaces, the default gateway (WSL2 host), or
inside an ``--extra-local`` CIDR. Pass: no sampled connection has any other remote address.
Short-lived connections between samples can be missed, so keep the interval small and start the audit before
the Runtime starts when possible.
"""
from __future__ import annotations

import argparse
import ipaddress
import socket
import struct
import subprocess
import sys
import time
from pathlib import Path

from ._common import Check, finish, process_tree

TCP_ACTIVE = {"01", "02", "03"}  # ESTABLISHED, SYN_SENT, SYN_RECV


def decode_addr(hex_addr: str, v6: bool) -> str:
    raw = bytes.fromhex(hex_addr)
    if v6:  # four little-endian 32-bit words
        words = struct.unpack("<4I", raw)
        raw = struct.pack(">4I", *words)
        addr = ipaddress.IPv6Address(raw)
        return str(addr.ipv4_mapped or addr)
    return str(ipaddress.IPv4Address(raw[::-1]))


def parse_proc_net(text: str, v6: bool, tcp: bool) -> list[tuple[str, int, str, int, int]]:
    """Rows of (local_ip, local_port, remote_ip, remote_port, inode) for outbound sockets."""
    rows = []
    for line in text.splitlines()[1:]:
        f = line.split()
        if len(f) < 10:
            continue
        lip, lport = f[1].split(":")
        rip, rport = f[2].split(":")
        remote = decode_addr(rip, v6)
        if tcp and f[3] not in TCP_ACTIVE:
            continue
        if int(rport, 16) == 0 or ipaddress.ip_address(remote).is_unspecified:
            continue  # listening or unconnected
        rows.append((decode_addr(lip, v6), int(lport, 16), remote, int(rport, 16), int(f[9])))
    return rows


def socket_inodes(pids: set[int]) -> set[int]:
    inodes = set()
    for pid in pids:
        try:
            for fd in Path(f"/proc/{pid}/fd").iterdir():
                try:
                    target = fd.readlink().as_posix()
                except OSError:
                    continue
                if target.startswith("socket:["):
                    inodes.add(int(target[8:-1]))
        except OSError:
            continue
    return inodes


def local_networks(extra: list[str]) -> list[ipaddress._BaseNetwork]:
    nets: list[ipaddress._BaseNetwork] = [ipaddress.ip_network("127.0.0.0/8"), ipaddress.ip_network("::1/128")]
    try:
        out = subprocess.run(["ip", "-o", "addr"], capture_output=True, text=True, timeout=10).stdout
        for line in out.splitlines():
            parts = line.split()
            if "inet" in parts or "inet6" in parts:
                addr = parts[parts.index("inet" if "inet" in parts else "inet6") + 1].split("/")[0]
                nets.append(ipaddress.ip_network(addr))
        route = subprocess.run(["ip", "route", "show", "default"], capture_output=True, text=True, timeout=10).stdout.split()
        if "via" in route:
            nets.append(ipaddress.ip_network(route[route.index("via") + 1]))
    except (OSError, ValueError, subprocess.SubprocessError):
        print("note: could not read interfaces or routes; falling back to hostname resolution")
        try:
            nets.append(ipaddress.ip_network(socket.gethostbyname(socket.gethostname())))
        except (OSError, ValueError):
            pass
    nets.extend(ipaddress.ip_network(c) for c in extra)
    return nets


def is_local(addr: str, nets: list[ipaddress._BaseNetwork]) -> bool:
    ip = ipaddress.ip_address(addr)
    if ip.is_loopback or ip.is_link_local or ip.is_unspecified:
        return True
    return any(ip.version == n.version and ip in n for n in nets)


def sample(pids: set[int]) -> set[tuple[str, int, str]]:
    """Distinct (remote_ip, remote_port, proto) held by the tree right now."""
    inodes = socket_inodes(pids)
    found: set[tuple[str, int, str]] = set()
    for name, v6, tcp in (("tcp", False, True), ("tcp6", True, True), ("udp", False, False), ("udp6", True, False)):
        try:
            text = Path(f"/proc/net/{name}").read_text()
        except OSError:
            continue
        for _, _, rip, rport, inode in parse_proc_net(text, v6, tcp):
            if inode in inodes:
                found.add((rip, rport, name))
    return found


def main(argv: list[str] | None = None) -> int:
    p = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    p.add_argument("--runtime-pid", type=int, required=True)
    p.add_argument("--duration", type=float, default=60.0, help="seconds to sample")
    p.add_argument("--interval", type=float, default=0.5)
    p.add_argument("--extra-local", action="append", default=[], help="additional CIDR to treat as local")
    args = p.parse_args(argv)

    if not Path("/proc/net/tcp").exists():
        return finish("Outbound socket audit", [Check("platform", False, "needs Linux /proc; run inside WSL2")])
    nets = local_networks(args.extra_local)
    print("local networks:", ", ".join(str(n) for n in nets))
    seen: set[tuple[str, int, str]] = set()
    deadline = time.monotonic() + args.duration
    while time.monotonic() < deadline:
        seen |= sample(process_tree(args.runtime_pid))
        time.sleep(args.interval)
    foreign = sorted(c for c in seen if not is_local(c[0], nets))
    for ip, port, proto in sorted(seen):
        print(f"  {proto} -> {ip}:{port} {'local' if is_local(ip, nets) else 'NOT LOCAL'}")
    return finish(
        "Outbound socket audit",
        [Check("only Local_Addresses contacted (Req 3.10)", not foreign, "none" if not foreign else ", ".join(f"{i}:{p}/{t}" for i, p, t in foreign))],
    )


if __name__ == "__main__":
    sys.exit(main())
