import WebSocket from 'ws';
import type { DanmakuClientHandle, RawDanmakuEvent } from './bilibiliDanmaku';

/**
 * 极简 Tars (JCE) 编解码器：仅实现虎牙弹幕注册、心跳与公屏消息 (uri=1400) 所需子集
 */
class TarsWriter {
  private chunks: Buffer[] = [];

  private writeHead(type: number, tag: number): void {
    if (tag < 15) {
      this.chunks.push(Buffer.from([(tag << 4) | type]));
    } else {
      this.chunks.push(Buffer.from([0xf0 | type, tag]));
    }
  }

  writeInt64(tag: number, value: number | bigint): void {
    const v = BigInt(value);
    if (v === 0n) {
      this.writeHead(12, tag); // zero tag
      return;
    }
    if (v >= -128n && v <= 127n) {
      this.writeHead(0, tag);
      const b = Buffer.alloc(1);
      b.writeInt8(Number(v), 0);
      this.chunks.push(b);
    } else if (v >= -32768n && v <= 32767n) {
      this.writeHead(1, tag);
      const b = Buffer.alloc(2);
      b.writeInt16BE(Number(v), 0);
      this.chunks.push(b);
    } else if (v >= -2147483648n && v <= 2147483647n) {
      this.writeHead(2, tag);
      const b = Buffer.alloc(4);
      b.writeInt32BE(Number(v), 0);
      this.chunks.push(b);
    } else {
      this.writeHead(3, tag);
      const b = Buffer.alloc(8);
      b.writeBigInt64BE(v, 0);
      this.chunks.push(b);
    }
  }

  writeString(tag: number, value: string): void {
    const strBuf = Buffer.from(value, 'utf-8');
    if (strBuf.length <= 255) {
      this.writeHead(6, tag);
      this.chunks.push(Buffer.from([strBuf.length]), strBuf);
    } else {
      this.writeHead(7, tag);
      const len = Buffer.alloc(4);
      len.writeUInt32BE(strBuf.length, 0);
      this.chunks.push(len, strBuf);
    }
  }

  writeBytes(tag: number, value: Buffer): void {
    this.writeHead(13, tag);
    this.writeHead(0, 0);
    this.writeInt64(0, value.length);
    this.chunks.push(value);
  }

  toBuffer(): Buffer {
    return Buffer.concat(this.chunks);
  }
}

const MAX_TARS_COLLECTION_ITEMS = 1024;
const MAX_TARS_DEPTH = 16;

class TarsReader {
  private buf: Buffer;
  public pos = 0;

  constructor(buf: Buffer) {
    this.buf = buf;
  }

  private ensureAvailable(bytes: number): void {
    if (bytes < 0 || this.pos + bytes > this.buf.length) {
      throw new RangeError('Tars frame out of bounds');
    }
  }

  hasMore(): boolean {
    return this.pos < this.buf.length;
  }

  readHead(): { type: number; tag: number } {
    this.ensureAvailable(1);
    const b = this.buf.readUInt8(this.pos++);
    const type = b & 0x0f;
    let tag = (b >> 4) & 0x0f;
    if (tag === 15) {
      this.ensureAvailable(1);
      tag = this.buf.readUInt8(this.pos++);
    }
    return { type, tag };
  }

  readInt(type: number): number {
    if (type === 12) return 0;
    if (type === 0) {
      this.ensureAvailable(1);
      return this.buf.readInt8(this.pos++);
    }
    if (type === 1) {
      this.ensureAvailable(2);
      const v = this.buf.readInt16BE(this.pos);
      this.pos += 2;
      return v;
    }
    if (type === 2) {
      this.ensureAvailable(4);
      const v = this.buf.readInt32BE(this.pos);
      this.pos += 4;
      return v;
    }
    if (type === 3) {
      this.ensureAvailable(8);
      const v = this.buf.readBigInt64BE(this.pos);
      this.pos += 8;
      return Number(v);
    }
    this.skipField(type);
    return 0;
  }

  readString(type: number): string {
    if (type === 6) {
      this.ensureAvailable(1);
      const len = this.buf.readUInt8(this.pos++);
      this.ensureAvailable(len);
      const s = this.buf.subarray(this.pos, this.pos + len).toString('utf-8');
      this.pos += len;
      return s;
    }
    if (type === 7) {
      this.ensureAvailable(4);
      const len = this.buf.readUInt32BE(this.pos);
      this.pos += 4;
      this.ensureAvailable(len);
      const s = this.buf.subarray(this.pos, this.pos + len).toString('utf-8');
      this.pos += len;
      return s;
    }
    this.skipField(type);
    return '';
  }

  readBytes(type: number): Buffer {
    if (type === 13) {
      const sub = this.readHead();
      const len = this.readInt(sub.type);
      this.ensureAvailable(len);
      const out = this.buf.subarray(this.pos, this.pos + len);
      this.pos += len;
      return out;
    }
    this.skipField(type);
    return Buffer.alloc(0);
  }

  skipField(type: number, depth = 0): void {
    if (depth > MAX_TARS_DEPTH) {
      throw new RangeError('Tars struct nesting exceeded maximum depth');
    }
    switch (type) {
      case 0: this.ensureAvailable(1); this.pos += 1; break;
      case 1: this.ensureAvailable(2); this.pos += 2; break;
      case 2: this.ensureAvailable(4); this.pos += 4; break;
      case 3: this.ensureAvailable(8); this.pos += 8; break;
      case 4: this.ensureAvailable(4); this.pos += 4; break;
      case 5: this.ensureAvailable(8); this.pos += 8; break;
      case 6: {
        this.ensureAvailable(1);
        const len = this.buf.readUInt8(this.pos++);
        this.ensureAvailable(len);
        this.pos += len;
        break;
      }
      case 7: {
        this.ensureAvailable(4);
        const len = this.buf.readUInt32BE(this.pos);
        this.pos += 4;
        this.ensureAvailable(len);
        this.pos += len;
        break;
      }
      case 8: {
        const countHead = this.readHead();
        const count = this.readInt(countHead.type);
        if (count < 0 || count > MAX_TARS_COLLECTION_ITEMS) {
          throw new RangeError('Tars map size out of bounds');
        }
        for (let i = 0; i < count * 2; i++) {
          const h = this.readHead();
          this.skipField(h.type, depth + 1);
        }
        break;
      }
      case 9: {
        const countHead = this.readHead();
        const count = this.readInt(countHead.type);
        if (count < 0 || count > MAX_TARS_COLLECTION_ITEMS) {
          throw new RangeError('Tars list size out of bounds');
        }
        for (let i = 0; i < count; i++) {
          const h = this.readHead();
          this.skipField(h.type, depth + 1);
        }
        break;
      }
      case 10: {
        while (this.hasMore()) {
          const h = this.readHead();
          if (h.type === 11) break;
          this.skipField(h.type, depth + 1);
        }
        break;
      }
      case 11:
      case 12:
        break;
      case 13: {
        const sub = this.readHead();
        const len = this.readInt(sub.type);
        this.ensureAvailable(len);
        this.pos += len;
        break;
      }
      default:
        throw new RangeError(`Unknown Tars field type: ${type}`);
    }
  }
}

function buildHuyaRegisterPacket(uid: string): Buffer {
  // 虎牙 WebSocket 组注册请求：command type = 16，包含 live:<uid> 和 chat:<uid>
  const groups = [`live:${uid}`, `chat:${uid}`];
  const rawListHeader = Buffer.from([0x19, 0x00, groups.length]);
  const rawListItems = Buffer.concat(
    groups.map((g) => {
      const s = Buffer.from(g, 'utf-8');
      return Buffer.concat([Buffer.from([0x06, s.length]), s]);
    })
  );
  const payload = Buffer.concat([rawListHeader, rawListItems]);
  const wrap = new TarsWriter();
  wrap.writeInt64(0, 16);
  wrap.writeBytes(1, payload);
  return wrap.toBuffer();
}

function buildHuyaHeartbeatPacket(): Buffer {
  // command type = 20 (EWebSocketCommandType.EWSCmdC2S_HeartBeat)
  const w = new TarsWriter();
  w.writeInt64(0, 20);
  return w.toBuffer();
}

function parseHuyaMessageNotice(noticeBuf: Buffer): RawDanmakuEvent | null {
  try {
    const r = new TarsReader(noticeBuf);
    let author = '虎牙观众';
    let text = '';
    while (r.hasMore()) {
      const h = r.readHead();
      if (h.type === 11) break;
      if (h.tag === 0 && h.type === 10) {
        // tUserInfo struct 起始位置
        const start = r.pos;
        let depth = 1;
        while (r.hasMore() && depth > 0) {
          const sh = r.readHead();
          if (sh.type === 10) depth++;
          else if (sh.type === 11) depth--;
          else if (depth === 1 && sh.tag === 2 && (sh.type === 6 || sh.type === 7)) {
            author = r.readString(sh.type) || author;
          } else {
            r.skipField(sh.type);
          }
        }
        if (start >= 0 && !author) author = '虎牙观众';
      } else if (h.tag === 3 && (h.type === 6 || h.type === 7)) {
        text = r.readString(h.type).trim();
      } else {
        r.skipField(h.type);
      }
    }
    if (!text) return null;
    return { author, text, color: '#ffffff', timestamp: Date.now() };
  } catch {
    return null;
  }
}

export function connectHuyaDanmaku(
  roomId: string,
  extra: Record<string, string> | undefined,
  onDanmaku: (msg: RawDanmakuEvent) => void,
  onStatus: (status: 'connected' | 'unavailable' | 'closed', reason?: string) => void
): DanmakuClientHandle {
  const uid = extra?.uid || roomId;
  if (!uid || !/^\d+$/.test(uid)) {
    onStatus('unavailable', '缺少虎牙房间 UID');
    return { close: () => {} };
  }

  let ws: WebSocket | null = null;
  let heartbeat: NodeJS.Timeout | null = null;
  let closedByUser = false;

  try {
    ws = new WebSocket('wss://cdnws.api.huya.com/', {
      headers: {
        Origin: 'https://www.huya.com',
        'User-Agent': 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 Chrome/131.0.0.0 Safari/537.36',
      },
    });

    ws.on('open', () => {
      if (closedByUser) {
        ws?.terminate();
        return;
      }
      ws?.send(buildHuyaRegisterPacket(uid));
      heartbeat = setInterval(() => {
        if (ws?.readyState === WebSocket.OPEN) {
          ws.send(buildHuyaHeartbeatPacket());
        }
      }, 60_000);
      onStatus('connected');
    });

    ws.on('message', (data: WebSocket.RawData) => {
      if (closedByUser) return;
      try {
        const buf = Buffer.isBuffer(data) ? data : Buffer.from(data as ArrayBuffer);
        const r = new TarsReader(buf);
        let cmdType = 0;
        let dataBuf: Buffer | null = null;
        while (r.hasMore()) {
          const h = r.readHead();
          if (h.tag === 0) cmdType = r.readInt(h.type);
          else if (h.tag === 1 && h.type === 13) dataBuf = r.readBytes(h.type);
          else r.skipField(h.type);
        }
        // cmdType === 7 为 WSPushMessage
        if (cmdType !== 7 || !dataBuf || dataBuf.length === 0) return;

        const pr = new TarsReader(dataBuf);
        let uri = 0;
        let msgBuf: Buffer | null = null;
        while (pr.hasMore()) {
          const h = pr.readHead();
          if (h.tag === 1) uri = pr.readInt(h.type);
          else if (h.tag === 2 && h.type === 13) msgBuf = pr.readBytes(h.type);
          else pr.skipField(h.type);
        }
        if (uri === 1400 && msgBuf) {
          const parsed = parseHuyaMessageNotice(msgBuf);
          if (parsed) onDanmaku(parsed);
        }
      } catch {
        // 虎牙协议偶有结构变动，静默忽略异常帧不影响视频播放
      }
    });

    ws.on('error', () => {
      if (!closedByUser) onStatus('unavailable', '虎牙弹幕连接受限（不影响观看）');
    });

    ws.on('close', () => {
      if (heartbeat) clearInterval(heartbeat);
      if (!closedByUser) onStatus('closed');
    });
  } catch {
    if (!closedByUser) onStatus('unavailable', '虎牙弹幕初始化失败');
  }

  return {
    close: () => {
      closedByUser = true;
      if (heartbeat) clearInterval(heartbeat);
      if (ws) {
        ws.removeAllListeners('message');
        ws.removeAllListeners('open');
        ws.removeAllListeners('close');
        ws.on('error', () => {});
        ws.terminate();
        ws = null;
      }
    },
  };
}
