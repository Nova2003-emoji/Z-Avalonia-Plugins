/**
 * Minimal RFC 6455 WebSocket client used only when Node has no global WebSocket
 * (Node 20 without --experimental-websocket). Supports exactly what CDP needs:
 * ws:// and wss://, text frames, masking, fragmentation, ping/pong and close.
 */

import { connect as netConnect } from "node:net";
import { connect as tlsConnect } from "node:tls";
import { randomBytes, createHash } from "node:crypto";

const WS_GUID = "258EAFA5-E914-47DA-95CA-C5AB0DC85B11";

function decodeFrames(buffer, onFrame) {
  let offset = 0;
  while (buffer.length - offset >= 2) {
    const b0 = buffer[offset];
    const b1 = buffer[offset + 1];
    const fin = (b0 & 0x80) !== 0;
    const opcode = b0 & 0x0f;
    let length = b1 & 0x7f;
    let cursor = offset + 2;
    if (length === 126) {
      if (buffer.length - cursor < 2) break;
      length = buffer.readUInt16BE(cursor);
      cursor += 2;
    } else if (length === 127) {
      if (buffer.length - cursor < 8) break;
      const big = buffer.readBigUInt64BE(cursor);
      length = Number(big);
      cursor += 8;
    }
    const masked = (b1 & 0x80) !== 0;
    const maskLen = masked ? 4 : 0;
    if (buffer.length - cursor < maskLen + length) break;
    let payload = buffer.subarray(cursor + maskLen, cursor + maskLen + length);
    if (masked) {
      const mask = buffer.subarray(cursor, cursor + maskLen);
      payload = Buffer.from(payload.map((byte, i) => byte ^ mask[i % 4]));
    }
    offset = cursor + maskLen + length;
    onFrame({ fin, opcode, payload });
  }
  return buffer.subarray(offset);
}

function encodeFrame(opcode, payload) {
  const data = Buffer.isBuffer(payload) ? payload : Buffer.from(payload);
  const mask = randomBytes(4);
  let header;
  if (data.length < 126) {
    header = Buffer.alloc(2);
    header[1] = 0x80 | data.length;
  } else if (data.length < 65536) {
    header = Buffer.alloc(4);
    header[1] = 0x80 | 126;
    header.writeUInt16BE(data.length, 2);
  } else {
    header = Buffer.alloc(10);
    header[1] = 0x80 | 127;
    header.writeBigUInt64BE(BigInt(data.length), 2);
  }
  header[0] = 0x80 | opcode;
  const masked = Buffer.alloc(data.length);
  for (let i = 0; i < data.length; i += 1) masked[i] = data[i] ^ mask[i % 4];
  return Buffer.concat([header, mask, masked]);
}

/**
 * Open a websocket and return an object exposing the subset of the WHATWG
 * WebSocket API the CDP client relies on.
 */
export function makeTransport(url) {
  return new Promise((resolve, reject) => {
    let parsed;
    try {
      parsed = new URL(url);
    } catch {
      reject(new Error(`Invalid WebSocket URL: ${url}`));
      return;
    }
    const secure = parsed.protocol === "wss:" || parsed.protocol === "https:";
    const host = parsed.hostname.replace(/^\[|\]$/g, "");
    const port = Number(parsed.port || (secure ? 443 : 80));
    const key = randomBytes(16).toString("base64");
    const path = `${parsed.pathname || "/"}${parsed.search || ""}`;

    const socket = secure
      ? tlsConnect({ host, port, servername: host, rejectUnauthorized: false })
      : netConnect({ host, port });

    let buffer = Buffer.alloc(0);
    let handshakeDone = false;
    let settled = false;
    let fragments = [];
    const listeners = { open: [], message: [], error: [], close: [] };

    const emit = (type, event) => {
      for (const fn of listeners[type].slice()) {
        try {
          fn(event);
        } catch {
          /* ignore listener failures */
        }
      }
    };
    const failHandshake = (err) => {
      if (settled) return;
      settled = true;
      socket.destroy();
      reject(err);
    };
    let hasErrored = false;
    let closeEmitted = false;

    const ws = {
      url,
      readyState: 0,
      addEventListener(type, fn) {
        if (listeners[type]) listeners[type].push(fn);
      },
      removeEventListener(type, fn) {
        if (!listeners[type]) return;
        const idx = listeners[type].indexOf(fn);
        if (idx >= 0) listeners[type].splice(idx, 1);
      },
      send(data) {
        if (ws.readyState !== 1) throw new Error("WebSocket is not open");
        socket.write(encodeFrame(0x1, typeof data === "string" ? Buffer.from(data) : Buffer.from(data)));
      },
      close() {
        if (ws.readyState === 3) return;
        try {
          if (ws.readyState === 1) socket.write(encodeFrame(0x8, Buffer.alloc(0)));
        } catch {
          /* ignore */
        }
        ws.readyState = 2;
        socket.end();
        setTimeout(() => socket.destroy(), 250).unref?.();
      },
    };

    const fireClose = () => {
      if (closeEmitted) return;
      closeEmitted = true;
      ws.readyState = 3;
      emit("close", { type: "close" });
    };

    socket.setNoDelay(true);
    socket.on("connect", () => {
      const lines = [
        `GET ${path} HTTP/1.1`,
        `Host: ${parsed.host}`,
        "Upgrade: websocket",
        "Connection: Upgrade",
        `Sec-WebSocket-Key: ${key}`,
        "Sec-WebSocket-Version: 13",
        "User-Agent: ZCode-Browser-Harness/0.1",
      ];
      socket.write(`${lines.join("\r\n")}\r\n\r\n`);
    });

    socket.on("data", (chunk) => {
      buffer = Buffer.concat([buffer, chunk]);
      if (!handshakeDone) {
        const sep = buffer.indexOf("\r\n\r\n");
        if (sep === -1) return;
        const head = buffer.subarray(0, sep).toString("latin1");
        buffer = buffer.subarray(sep + 4);
        const statusLine = head.split("\r\n")[0] ?? "";
        const status = Number(/ (\d{3}) /.exec(statusLine)?.[1] ?? 0);
        if (status !== 101) {
          failHandshake(new Error(`WebSocket handshake failed (${statusLine || "no status"})`));
          return;
        }
        const acceptMatch = /sec-websocket-accept:\s*(\S+)/i.exec(head);
        const expected = createHash("sha1").update(key + WS_GUID).digest("base64");
        if (acceptMatch && acceptMatch[1] !== expected) {
          failHandshake(new Error("WebSocket handshake failed: bad Sec-WebSocket-Accept"));
          return;
        }
        handshakeDone = true;
        settled = true;
        ws.readyState = 1;
        emit("open", { type: "open" });
      }
      if (buffer.length > 0) {
        buffer = decodeFrames(buffer, (frame) => {
          if (frame.opcode === 0x8) {
            fireClose();
            socket.end();
            return;
          }
          if (frame.opcode === 0x9) {
            socket.write(encodeFrame(0xa, frame.payload));
            return;
          }
          if (frame.opcode === 0xa) return;
          fragments.push(frame.payload);
          if (frame.fin) {
            const data = Buffer.concat(fragments).toString("utf8");
            fragments = [];
            emit("message", { type: "message", data });
          }
        });
      }
    });

    socket.on("error", (err) => {
      if (!handshakeDone) {
        failHandshake(err);
        return;
      }
      if (!hasErrored) {
        hasErrored = true;
        emit("error", { type: "error", error: err, message: err.message });
      }
      fireClose();
    });

    socket.on("close", () => {
      if (!handshakeDone) {
        failHandshake(new Error("Connection closed during WebSocket handshake"));
        return;
      }
      fireClose();
    });

    socket.once("error", () => {});
    socket.on("timeout", () => socket.destroy());
    resolve(ws);
  });
}
