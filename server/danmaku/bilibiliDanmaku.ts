import crypto from 'node:crypto';
import zlib from 'node:zlib';
import WebSocket from 'ws';
import { buildPlatformHeaders, proxyFetch } from '../proxy';

// B站 WBI 签名重排表
const MIXIN_KEY_ENC_TAB = [
  46, 47, 18, 2, 53, 8, 23, 32, 15, 50, 10, 31, 58, 3, 45, 35, 27, 43, 5, 49,
  33, 9, 42, 19, 29, 28, 14, 39, 12, 38, 41, 13, 37, 48, 7, 16, 24, 55, 40,
  61, 26, 17, 0, 1, 60, 51, 30, 4, 22, 25, 54, 21, 56, 59, 6, 63, 57, 62, 11,
  36, 20, 34, 44, 52,
];

function getMixinKey(orig: string): string {
  return MIXIN_KEY_ENC_TAB.map((n) => orig[n] || '').join('').slice(0, 32);
}

function signWbiParams(params: Record<string, string | number>, imgKey: string, subKey: string): string {
  const mixinKey = getMixinKey(imgKey + subKey);
  const wts = Math.round(Date.now() / 1000);
  const merged: Record<string, string> = { wts: String(wts) };
  for (const [k, v] of Object.entries(params)) {
    merged[k] = String(v).replace(/[!'()*]/g, '');
  }
  const query = Object.keys(merged)
    .sort()
    .map((k) => `${encodeURIComponent(k)}=${encodeURIComponent(merged[k])}`)
    .join('&');
  const wRid = crypto.createHash('md5').update(query + mixinKey).digest('hex');
  return `${query}&w_rid=${wRid}`;
}

async function fetchBilibiliWbiKeys(headers: Record<string, string>): Promise<{ imgKey: string; subKey: string } | null> {
  try {
    const resp = await proxyFetch('https://api.bilibili.com/x/web-interface/nav', {
      headers,
      timeoutMs: 8000,
    });
    if (!resp.ok) return null;
    const json = JSON.parse(await resp.text());
    const imgUrl: string = json?.data?.wbi_img?.img_url || '';
    const subUrl: string = json?.data?.wbi_img?.sub_url || '';
    if (!imgUrl || !subUrl) return null;
    const imgKey = imgUrl.slice(imgUrl.lastIndexOf('/') + 1, imgUrl.lastIndexOf('.'));
    const subKey = subUrl.slice(subUrl.lastIndexOf('/') + 1, subUrl.lastIndexOf('.'));
    return imgKey && subKey ? { imgKey, subKey } : null;
  } catch {
    return null;
  }
}

async function fetchBuvid3(): Promise<string> {
  try {
    const resp = await proxyFetch('https://api.bilibili.com/x/frontend/finger/spi', {
      headers: buildPlatformHeaders('bilibili'),
      timeoutMs: 6000,
    });
    if (!resp.ok) return '';
    const json = JSON.parse(await resp.text());
    return typeof json?.data?.b_3 === 'string' ? json.data.b_3 : '';
  } catch {
    return '';
  }
}

function extractCookieValue(cookie: string, name: string): string {
  const re = new RegExp(`(?:^|;\\s*)${name}=([^;]+)`);
  const match = cookie.match(re);
  return match ? match[1].trim() : '';
}

export interface RawDanmakuEvent {
  author: string;
  text: string;
  color: string;
  timestamp: number;
  msgId?: string;
}

export function isBilibiliDanmuCommand(cmd: string): boolean {
  return cmd === 'DANMU_MSG' || cmd.startsWith('DANMU_MSG:');
}

export function extractBilibiliDanmaku(msg: any): RawDanmakuEvent | null {
  const cmd = String(msg?.cmd || '');
  if (!isBilibiliDanmuCommand(cmd) || !Array.isArray(msg?.info)) {
    return null;
  }
  const text = String(msg.info[1] || '').trim();
  if (!text) return null;

  const author = String(msg.info[2]?.[1] || '观众');
  const colorInt = Number(msg.info[0]?.[3] ?? 0xffffff);
  const color = `#${(colorInt & 0xffffff).toString(16).padStart(6, '0')}`;

  let msgId: string | undefined;
  const extraRaw = msg.info[0]?.[15]?.extra;
  if (typeof extraRaw === 'string' && extraRaw) {
    try {
      const extraObj = JSON.parse(extraRaw);
      if (extraObj?.id_str) {
        msgId = `bili:${String(extraObj.id_str)}`;
      }
    } catch {
      // 忽略 extra JSON 解析异常
    }
  }
  if (!msgId && typeof msg.info[9]?.ct === 'string' && msg.info[9].ct) {
    msgId = `bili:ct:${msg.info[9].ct}`;
  }
  if (!msgId) {
    const ts = Number(msg.info[0]?.[4]);
    if (Number.isFinite(ts) && ts > 0) {
      const uid = msg.info[2]?.[0] ?? author;
      msgId = `bili:${uid}:${ts}:${text}`;
    }
  }

  return { author, text, color, timestamp: Date.now(), msgId };
}

export interface DanmakuClientHandle {
  close: () => void;
}

function encodePacket(op: number, body: string | Buffer): Buffer {
  const bodyBuf = typeof body === 'string' ? Buffer.from(body, 'utf-8') : body;
  const header = Buffer.alloc(16);
  header.writeUInt32BE(16 + bodyBuf.length, 0);
  header.writeUInt16BE(16, 4);
  header.writeUInt16BE(1, 6);
  header.writeUInt32BE(op, 8);
  header.writeUInt32BE(1, 12);
  return Buffer.concat([header, bodyBuf]);
}

const MAX_DECOMPRESS_BYTES = 1024 * 1024; // 单帧最大解压 1MB，防止 Zlib/Brotli 压缩炸弹
const MAX_PACKETS_PER_FRAME = 256;

export function decodeBilibiliPackets(buf: Buffer, depth = 0): Array<{ op: number; body: Buffer }> {
  if (depth > 1) return [];
  const results: Array<{ op: number; body: Buffer }> = [];
  let offset = 0;
  while (offset + 16 <= buf.length && results.length < MAX_PACKETS_PER_FRAME) {
    const packetLen = buf.readUInt32BE(offset);
    const headerLen = buf.readUInt16BE(offset + 4);
    const protoVer = buf.readUInt16BE(offset + 6);
    const op = buf.readUInt32BE(offset + 8);
    if (headerLen < 16 || packetLen < headerLen || offset + packetLen > buf.length) break;

    const payload = buf.subarray(offset + headerLen, offset + packetLen);
    if (protoVer === 2) {
      try {
        const inflated = zlib.inflateSync(payload, { maxOutputLength: MAX_DECOMPRESS_BYTES });
        results.push(...decodeBilibiliPackets(inflated, depth + 1));
      } catch {
        // 忽略损坏或超限压缩包
      }
    } else if (protoVer === 3) {
      try {
        const inflated = zlib.brotliDecompressSync(payload, { maxOutputLength: MAX_DECOMPRESS_BYTES });
        results.push(...decodeBilibiliPackets(inflated, depth + 1));
      } catch {
        // 忽略损坏或超限压缩包
      }
    } else {
      results.push({ op, body: payload });
    }
    offset += packetLen;
  }
  return results;
}

export function connectBilibiliDanmaku(
  roomId: string,
  cookie: string | undefined,
  onDanmaku: (msg: RawDanmakuEvent) => void,
  onStatus: (status: 'connected' | 'unavailable' | 'closed', reason?: string) => void
): DanmakuClientHandle {
  let ws: WebSocket | null = null;
  let heartbeat: NodeJS.Timeout | null = null;
  let closedByUser = false;

  const start = async () => {
    try {
      const headers = buildPlatformHeaders('bilibili', undefined, roomId);
      let effectiveCookie = cookie?.trim() || '';
      let buvid3 = extractCookieValue(effectiveCookie, 'buvid3');
      if (!buvid3) {
        buvid3 = await fetchBuvid3();
        if (buvid3) {
          effectiveCookie = effectiveCookie ? `${effectiveCookie}; buvid3=${buvid3}` : `buvid3=${buvid3}`;
        }
      }
      if (effectiveCookie) headers.Cookie = effectiveCookie;
      const uid = Number(extractCookieValue(effectiveCookie, 'DedeUserID')) || 0;

      let wsHost = 'broadcastlv.chat.bilibili.com';
      let wsPort = 443;
      let token = '';

      try {
        const wbi = await fetchBilibiliWbiKeys(headers);
        const query = wbi
          ? signWbiParams({ id: roomId, type: 0 }, wbi.imgKey, wbi.subKey)
          : `id=${encodeURIComponent(roomId)}&type=0`;
        const resp = await proxyFetch(
          `https://api.live.bilibili.com/xlive/web-room/v1/index/getDanmuInfo?${query}`,
          { headers, timeoutMs: 8000 }
        );
        if (resp.ok) {
          const json = JSON.parse(await resp.text());
          if (json.code === 0 && json.data) {
            token = json.data.token || '';
            const hostItem = json.data.host_list?.[0];
            if (hostItem?.host) {
              wsHost = hostItem.host;
              wsPort = hostItem.wss_port || 443;
            }
          }
        }
      } catch {
        // 使用默认域名继续尝试
      }

      if (closedByUser) return;

      ws = new WebSocket(`wss://${wsHost}:${wsPort}/sub`, {
        headers: {
          'User-Agent': headers['User-Agent'],
          Origin: 'https://live.bilibili.com',
        },
      });

      ws.on('open', () => {
        if (closedByUser) {
          ws?.terminate();
          return;
        }
        const authPayload = JSON.stringify({
          uid,
          roomid: Number(roomId),
          protover: 3,
          buvid: buvid3 || undefined,
          platform: 'web',
          type: 2,
          ...(token ? { key: token } : {}),
        });
        ws?.send(encodePacket(7, authPayload));
        heartbeat = setInterval(() => {
          if (ws?.readyState === WebSocket.OPEN) {
            ws.send(encodePacket(2, '[object Object]'));
          }
        }, 30_000);
        onStatus('connected');
      });

      ws.on('message', (data: WebSocket.RawData) => {
        if (closedByUser) return;
        const buf = Buffer.isBuffer(data) ? data : Buffer.from(data as ArrayBuffer);
        const packets = decodeBilibiliPackets(buf);
        for (const pkt of packets) {
          if (pkt.op !== 5) continue;
          try {
            const msg = JSON.parse(pkt.body.toString('utf-8'));
            const evt = extractBilibiliDanmaku(msg);
            if (evt) {
              onDanmaku(evt);
            }
          } catch {
            // 忽略非 JSON 包
          }
        }
      });

      ws.on('error', () => {
        if (!closedByUser) onStatus('unavailable', 'B站弹幕连接受限');
      });

      ws.on('close', () => {
        if (heartbeat) clearInterval(heartbeat);
        if (!closedByUser) onStatus('closed');
      });
    } catch {
      if (!closedByUser) onStatus('unavailable', 'B站弹幕初始化失败');
    }
  };

  void start();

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

/**
 * 使用已登录 B站 Cookie (SESSDATA + bili_jct) 原生发送直播弹幕
 */
export async function sendBilibiliDanmaku(
  realRoomId: string,
  content: string,
  cookie: string | undefined
): Promise<{ ok: boolean; message?: string }> {
  const cleanMsg = content.trim();
  if (!cleanMsg) return { ok: false, message: '弹幕内容不能为空' };
  if (cleanMsg.length > 30) return { ok: false, message: 'B站单条弹幕请控制在 30 字以内' };

  const rawCookie = cookie?.trim() || '';
  const sessData = extractCookieValue(rawCookie, 'SESSDATA');
  const biliJct = extractCookieValue(rawCookie, 'bili_jct');
  if (!sessData || !biliJct) {
    return { ok: false, message: '请先扫码登录 B站 账号（或填入含 SESSDATA 与 bili_jct 的 Cookie）' };
  }

  const headers = buildPlatformHeaders('bilibili', undefined, realRoomId, {
    Cookie: rawCookie,
    'Content-Type': 'application/x-www-form-urlencoded',
  });

  const body = new URLSearchParams({
    bubble: '0',
    msg: cleanMsg,
    color: '16777215',
    mode: '1',
    fontsize: '25',
    rnd: String(Math.floor(Date.now() / 1000)),
    roomid: realRoomId,
    csrf: biliJct,
    csrf_token: biliJct,
  }).toString();

  try {
    const resp = await proxyFetch('https://api.live.bilibili.com/msg/send', {
      method: 'POST',
      headers,
      body,
      timeoutMs: 8000,
    });
    if (!resp.ok) {
      return { ok: false, message: `B站弹幕接口异常: HTTP ${resp.status}` };
    }
    const json = JSON.parse(await resp.text());
    if (json.code === 0 && !json.msg && !json.message?.includes('f')) {
      return { ok: true };
    }
    if (json.code === 0 && (json.msg === 'f' || json.message === 'f')) {
      return { ok: false, message: '内容触发 B站 关键词屏蔽，未被展示' };
    }
    if (json.code === -101) {
      return { ok: false, message: 'B站登录态已过期，请重新扫码登录' };
    }
    return { ok: false, message: json.message || json.msg || `发送失败 (code=${json.code})` };
  } catch (err: any) {
    return { ok: false, message: err?.message || '发送 B站 弹幕网络异常' };
  }
}
