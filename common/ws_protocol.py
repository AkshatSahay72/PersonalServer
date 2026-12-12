#!/usr/bin/env python3
"""
Pure-Stdlib RFC 6455 WebSocket Protocol Helper
==============================================
Lightweight, zero-external-dependency WebSocket handshake, framing, and
full-duplex connection wrapper for PersonalServer Live Call / CCTV streams.
"""

import base64
import hashlib
import os
import socket
import struct
import threading
from typing import Dict, Optional, Tuple


WS_GUID = "258EAFA5-E914-47DA-95CA-C5AB0DC85B11"

OP_CONT = 0x0
OP_TEXT = 0x1
OP_BINARY = 0x2
OP_CLOSE = 0x8
OP_PING = 0x9
OP_PONG = 0xA


def compute_accept_key(client_key: str) -> str:
    """Computes the RFC 6455 Sec-WebSocket-Accept header value."""
    digest = hashlib.sha1((client_key.strip() + WS_GUID).encode("ascii")).digest()
    return base64.b64encode(digest).decode("ascii")


def is_websocket_upgrade(headers) -> bool:
    """Returns True if HTTP headers request a WebSocket upgrade."""
    if not headers:
        return False
    upgrade = (headers.get("Upgrade") or "").lower()
    conn = (headers.get("Connection") or "").lower()
    key = (headers.get("Sec-WebSocket-Key") or "").strip()
    return ("websocket" in upgrade) and ("upgrade" in conn) and bool(key)


def perform_server_handshake(headers, wfile) -> bool:
    """Sends HTTP 101 Switching Protocols response for an incoming WebSocket upgrade."""
    key = (headers.get("Sec-WebSocket-Key") or "").strip()
    if not key:
        return False
    accept = compute_accept_key(key)
    resp = (
        "HTTP/1.1 101 Switching Protocols\r\n"
        "Upgrade: websocket\r\n"
        "Connection: Upgrade\r\n"
        f"Sec-WebSocket-Accept: {accept}\r\n"
        "Cache-Control: no-store\r\n"
        "\r\n"
    ).encode("ascii")
    wfile.write(resp)
    wfile.flush()
    return True


def connect_ws_client(
    host: str,
    port: int,
    path: str,
    headers: Optional[Dict[str, str]] = None,
    timeout: float = 6.0,
) -> socket.socket:
    """Opens a TCP socket and completes an RFC 6455 client WebSocket handshake."""
    sock = socket.create_connection((host, int(port)), timeout=timeout)
    sock.settimeout(timeout)
    key = base64.b64encode(os.urandom(16)).decode("ascii")
    req_lines = [
        f"GET {path} HTTP/1.1",
        f"Host: {host}:{port}",
        "Upgrade: websocket",
        "Connection: Upgrade",
        f"Sec-WebSocket-Key: {key}",
        "Sec-WebSocket-Version: 13",
    ]
    if headers:
        for k, v in headers.items():
            if k.lower() not in ("host", "upgrade", "connection", "sec-websocket-key", "sec-websocket-version"):
                req_lines.append(f"{k}: {v}")
    req_lines.append("")
    req_lines.append("")
    sock.sendall("\r\n".join(req_lines).encode("utf-8"))

    buf = b""
    while b"\r\n\r\n" not in buf:
        chunk = sock.recv(4096)
        if not chunk:
            sock.close()
            raise ConnectionError("WebSocket handshake closed by remote host")
        buf += chunk
        if len(buf) > 16384:
            sock.close()
            raise ConnectionError("WebSocket handshake response too large")

    header_block = buf.split(b"\r\n\r\n", 1)[0].decode("latin-1")
    status_line = header_block.splitlines()[0] if header_block else ""
    if " 101 " not in status_line:
        sock.close()
        raise ConnectionError(f"WebSocket upgrade rejected: {status_line}")
    return sock


def _recv_exact(sock: socket.socket, n: int) -> bytes:
    buf = bytearray()
    while len(buf) < n:
        chunk = sock.recv(n - len(buf))
        if not chunk:
            raise EOFError("WebSocket EOF")
        buf.extend(chunk)
    return bytes(buf)


def read_ws_frame(sock: socket.socket, max_payload: int = 8 * 1024 * 1024) -> Tuple[int, bytes]:
    """Reads a single WebSocket frame (handles fragmentation up to max_payload)."""
    collected = bytearray()
    first_opcode = None

    while True:
        hdr = _recv_exact(sock, 2)
        b1, b2 = hdr[0], hdr[1]
        fin = (b1 & 0x80) != 0
        opcode = b1 & 0x0F
        masked = (b2 & 0x80) != 0
        length = b2 & 0x7F

        if length == 126:
            length = struct.unpack(">H", _recv_exact(sock, 2))[0]
        elif length == 127:
            length = struct.unpack(">Q", _recv_exact(sock, 8))[0]

        if length > max_payload or (len(collected) + length) > max_payload:
            raise ValueError(f"WebSocket frame exceeds max payload ({length})")

        mask_key = _recv_exact(sock, 4) if masked else None
        payload = _recv_exact(sock, length) if length else b""
        if masked and payload:
            payload = bytes(b ^ mask_key[i & 3] for i, b in enumerate(payload))

        if opcode in (OP_CLOSE, OP_PING, OP_PONG):
            return opcode, payload

        if first_opcode is None:
            first_opcode = opcode
        collected.extend(payload)
        if fin:
            return first_opcode, bytes(collected)


def encode_ws_frame(opcode: int, payload: bytes = b"", mask: bool = False) -> bytes:
    """Encodes a single RFC 6455 WebSocket frame."""
    b1 = 0x80 | (opcode & 0x0F)
    length = len(payload)
    mask_bit = 0x80 if mask else 0x00

    if length < 126:
        header = struct.pack("BB", b1, mask_bit | length)
    elif length < 65536:
        header = struct.pack(">BBH", b1, mask_bit | 126, length)
    else:
        header = struct.pack(">BBQ", b1, mask_bit | 127, length)

    if mask:
        mkey = os.urandom(4)
        masked_payload = bytes(b ^ mkey[i & 3] for i, b in enumerate(payload))
        return header + mkey + masked_payload
    return header + payload


class WebSocketConn:
    """Thread-safe RFC 6455 WebSocket connection wrapper."""

    def __init__(self, sock: socket.socket, is_client: bool = False):
        self.sock = sock
        self.is_client = is_client
        self._write_lock = threading.Lock()
        self.closed = False
        try:
            self.sock.setsockopt(socket.IPPROTO_TCP, socket.TCP_NODELAY, 1)
        except Exception:
            pass

    def send_text(self, text: str):
        self._send(OP_TEXT, text.encode("utf-8"))

    def send_binary(self, data: bytes):
        self._send(OP_BINARY, data)

    def send_pong(self, data: bytes = b""):
        self._send(OP_PONG, data)

    def send_close(self):
        try:
            self._send(OP_CLOSE, b"")
        except Exception:
            pass
        self.closed = True

    def _send(self, opcode: int, payload: bytes):
        if self.closed:
            return
        frame = encode_ws_frame(opcode, payload, mask=self.is_client)
        with self._write_lock:
            self.sock.sendall(frame)

    def recv(self) -> Tuple[int, bytes]:
        return read_ws_frame(self.sock)

    def close(self):
        self.closed = True
        try:
            self.sock.close()
        except Exception:
            pass
