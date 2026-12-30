import WebSocket from 'ws';
import type { RankUserItem } from '../../shared/types';
import type { DanmakuClientHandle, RawDanmakuEvent } from './bilibiliDanmaku';

const COLOR_MAP: Record<string, string> = {
  '1': '#ff4d4f',
  '2': '#1890ff',
  '3': '#52c41a',
  '4': '#fa8c16',
  '5': '#b37feb',
  '6': '#ff85c0',
};

export type DouyuRankEvent =
  | { kind: 'online'; onlineCount: number }
  | { kind: 'gift'; user: RankUserItem; delta: number }
  | { kind: 'ranklist'; items: RankUserItem[] };

export function encodeDouyuPacket(msg: string): Buffer {
  const body = Buffer.from(`${msg}\0`, 'utf-8');
  const len = 4 + 2 + 1 + 1 + body.length;
  const buf = Buffer.alloc(4 + len);
  buf.writeUInt32LE(len, 0);
  buf.writeUInt32LE(len, 4);
  buf.writeUInt16LE(689, 8); // 客户端发送给弹幕服务器消息类型
  buf.writeUInt8(0, 10);
  buf.writeUInt8(0, 11);
  body.copy(buf, 12);
  return buf;
}

export function decodeDouyuPackets(buf: Buffer): string[] {
  const out: string[] = [];
  let offset = 0;
  while (offset + 12 <= buf.length) {
    const len = buf.readUInt32LE(offset);
    if (len < 8 || offset + 4 + len > buf.length) break;
    const body = buf.subarray(offset + 12, offset + 4 + len).toString('utf-8').replace(/\0+$/, '');
    if (body) out.push(body);
    offset += 4 + len;
  }
  return out;
}

export function escapeDouyuStt(str: string): string {
  return str.replace(/@/g, '@A').replace(/\//g, '@S');
}

function unescapeStt(str: string): string {
  return str.replace(/@S/g, '/').replace(/@A/g, '@');
}

export function parseDouyuStt(raw: string): Record<string, string> {
  const result: Record<string, string> = {};
  const parts = raw.split('/');
  for (const part of parts) {
    if (!part) continue;
    const idx = part.indexOf('@=');
    if (idx < 0) continue;
    const key = unescapeStt(part.slice(0, idx));
    const val = unescapeStt(part.slice(idx + 2));
    result[key] = val;
  }
  return result;
}

function formatDouyuAvatar(ic?: string): string | undefined {
  if (!ic) return undefined;
  if (/^https?:\/\//i.test(ic)) return ic.replace(/^http:/, 'https:');
  const clean = ic.replace(/^\/+/, '');
  return `https://apic.douyucdn.cn/upload/${clean}_small.jpg`;
}

function parseDouyuRankListField(listStr?: string): RankUserItem[] {
  if (!listStr) return [];
  const items: RankUserItem[] = [];
  // 斗鱼 STT 数组元素以 / 分隔且每一项是经过转义的二级 STT 对象
  const chunks = listStr.split('/').filter(Boolean);
  for (const rawItem of chunks) {
    const kv = parseDouyuStt(rawItem);
    const uid = kv.uid || '';
    const name = kv.nn || '';
    if (!uid && !name) continue;
    const score = Number(kv.cnt || kv.sc || kv.gt || 0) || 0;
    items.push({
      rank: Number(kv.crk || items.length + 1),
      uid: uid || name,
      name: name || `斗鱼用户${uid}`,
      avatar: formatDouyuAvatar(kv.ic),
      score,
      badgeName: kv.bnn || undefined,
      badgeLevel: Number(kv.bl || 0) || undefined,
    });
  }
  return items
    .sort((a, b) => a.rank - b.rank)
    .slice(0, 20)
    .map((item, idx) => ({ ...item, rank: idx + 1 }));
}

export function extractDouyuRankEvent(kv: Record<string, string>): DouyuRankEvent | null {
  if (kv.type === 'oni') {
    const count = Number(kv.vn || kv.on || kv.num || 0);
    if (Number.isFinite(count) && count > 0) {
      return { kind: 'online', onlineCount: count };
    }
    return null;
  }

  if (kv.type === 'dgb' && (kv.uid || kv.nn)) {
    const cnt = Math.max(1, Number(kv.gfcnt || kv.hits || 1) || 1);
    return {
      kind: 'gift',
      delta: cnt,
      user: {
        rank: 0,
        uid: kv.uid || kv.nn,
        name: kv.nn || '斗鱼观众',
        avatar: formatDouyuAvatar(kv.ic),
        score: cnt,
        badgeName: kv.bnn || undefined,
        badgeLevel: Number(kv.bl || 0) || undefined,
      },
    };
  }

  if (kv.type === 'ranklist') {
    const listRaw = kv.list_day || kv.list || kv.list_all;
    const items = parseDouyuRankListField(listRaw);
    if (items.length > 0) {
      return { kind: 'ranklist', items };
    }
  }

  return null;
}

export function connectDouyuDanmaku(
  roomId: string,
  onDanmaku: (msg: RawDanmakuEvent) => void,
  onStatus: (status: 'connected' | 'unavailable' | 'closed', reason?: string) => void,
  onRankEvent?: (event: DouyuRankEvent) => void
): DanmakuClientHandle {
  let ws: WebSocket | null = null;
  let heartbeat: NodeJS.Timeout | null = null;
  let closedByUser = false;

  try {
    ws = new WebSocket('wss://danmuproxy.douyu.com:8506/');

    ws.on('open', () => {
      if (closedByUser) {
        ws?.terminate();
        return;
      }
      ws?.send(encodeDouyuPacket(`type@=loginreq/roomid@=${roomId}/`));
      ws?.send(encodeDouyuPacket(`type@=joingroup/rid@=${roomId}/gid@=-9999/`));
      heartbeat = setInterval(() => {
        if (ws?.readyState === WebSocket.OPEN) {
          ws.send(encodeDouyuPacket('type@=mrkl/'));
        }
      }, 45_000);
      onStatus('connected');
    });

    ws.on('message', (data: WebSocket.RawData) => {
      if (closedByUser) return;
      const buf = Buffer.isBuffer(data) ? data : Buffer.from(data as ArrayBuffer);
      const messages = decodeDouyuPackets(buf);
      for (const raw of messages) {
        const kv = parseDouyuStt(raw);
        if (kv.type === 'chatmsg' && kv.txt) {
          onDanmaku({
            author: kv.nn || '斗鱼观众',
            text: kv.txt,
            color: COLOR_MAP[kv.col || ''] || '#ffffff',
            timestamp: Date.now(),
            msgId: kv.cid ? `douyu:${kv.cid}` : undefined,
          });
        } else if (onRankEvent) {
          const rankEvt = extractDouyuRankEvent(kv);
          if (rankEvt) onRankEvent(rankEvt);
        }
      }
    });

    ws.on('error', () => {
      if (!closedByUser) onStatus('unavailable', '斗鱼弹幕连接异常');
    });

    ws.on('close', () => {
      if (heartbeat) clearInterval(heartbeat);
      if (!closedByUser) onStatus('closed');
    });
  } catch {
    if (!closedByUser) onStatus('unavailable', '斗鱼弹幕初始化失败');
  }

  return {
    close: () => {
      closedByUser = true;
      if (heartbeat) clearInterval(heartbeat);
      if (ws) {
        if (ws.readyState === WebSocket.OPEN) {
          try {
            ws.send(encodeDouyuPacket('type@=logout/'));
          } catch {
            // 忽略登出异常
          }
        }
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

function getCookieField(cookie: string, name: string): string {
  const re = new RegExp(`(?:^|;\\s*)${name}=([^;]+)`);
  const match = cookie.match(re);
  return match ? decodeURIComponent(match[1].trim()) : '';
}

/**
 * 通过斗鱼 WebSocket 登录网关发送弹幕（需要 acf_uid / acf_ltkid / acf_stk）
 */
export async function sendDouyuDanmaku(
  roomId: string,
  content: string,
  cookie: string | undefined
): Promise<{ ok: boolean; fallbackOfficial?: boolean; message?: string }> {
  const cleanMsg = content.trim();
  if (!cleanMsg) return { ok: false, message: '弹幕内容不能为空' };
  if (cleanMsg.length > 50) return { ok: false, message: '斗鱼单条弹幕请控制在 50 字以内' };

  const rawCookie = cookie?.trim() || '';
  const uid = getCookieField(rawCookie, 'acf_uid');
  const username = getCookieField(rawCookie, 'acf_username') || uid;
  const ltkid = getCookieField(rawCookie, 'acf_ltkid');
  const stk = getCookieField(rawCookie, 'acf_stk');
  const biz = getCookieField(rawCookie, 'acf_biz') || '1';

  if (!uid || !ltkid || !stk) {
    return {
      ok: false,
      fallbackOfficial: true,
      message: '请先扫码登录斗鱼账号（或填入含 acf_uid/acf_ltkid/acf_stk 的 Cookie）',
    };
  }

  return new Promise((resolve) => {
    let settled = false;
    let loggedIn = false;
    let ws: WebSocket | null = null;
    let ackTimer: NodeJS.Timeout | null = null;

    const finish = (result: { ok: boolean; fallbackOfficial?: boolean; message?: string }) => {
      if (settled) return;
      settled = true;
      clearTimeout(hardTimer);
      if (ackTimer) clearTimeout(ackTimer);
      if (ws) {
        try {
          ws.close();
        } catch {
          // 忽略关闭异常
        }
      }
      resolve(result);
    };

    const hardTimer = setTimeout(() => {
      finish({
        ok: false,
        fallbackOfficial: true,
        message: '斗鱼弹幕网关连接超时，可点右侧打开官方互动小窗发送',
      });
    }, 8000);

    try {
      ws = new WebSocket('wss://wsproxy.douyu.com:6671/', {
        headers: {
          Origin: 'https://www.douyu.com',
          'User-Agent': 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 Chrome/131.0.0.0 Safari/537.36',
        },
      });

      ws.on('open', () => {
        const loginMsg =
          `type@=loginreq/roomid@=${escapeDouyuStt(roomId)}/dfl@=/username@=${escapeDouyuStt(username)}` +
          `/uid@=${escapeDouyuStt(uid)}/ver@=20190610/aver@=218101901/ct@=0` +
          `/ltkid@=${escapeDouyuStt(ltkid)}/biz@=${escapeDouyuStt(biz)}/stk@=${escapeDouyuStt(stk)}/`;
        ws?.send(encodeDouyuPacket(loginMsg));
      });

      ws.on('message', (data: WebSocket.RawData) => {
        const buf = Buffer.isBuffer(data) ? data : Buffer.from(data as ArrayBuffer);
        for (const raw of decodeDouyuPackets(buf)) {
          const kv = parseDouyuStt(raw);
          if (kv.type === 'loginres' && !loggedIn) {
            loggedIn = true;
            const chatMsg =
              `type@=chatmessage/content@=${escapeDouyuStt(cleanMsg)}` +
              `/col@=0/dy@=/sender@=${escapeDouyuStt(uid)}/ifs@=0/nc@=0/rev@=0/tts@=0/adm@=0/`;
            ws?.send(encodeDouyuPacket(chatMsg));
            ackTimer = setTimeout(() => {
              finish({ ok: true });
            }, 1300);
          } else if (kv.type === 'error') {
            const code = kv.code || '';
            const hint =
              code === '51'
                ? '发送过于频繁，请稍后再试'
                : code === '52'
                  ? '该发言包含限制词或未满足发言等级'
                  : `斗鱼弹幕发送被拒绝 (code=${code || 'unknown'})`;
            finish({ ok: false, fallbackOfficial: true, message: hint });
            return;
          }
        }
      });

      ws.on('error', () => {
        finish({
          ok: false,
          fallbackOfficial: true,
          message: '斗鱼弹幕网关连接受限，可使用官方互动小窗发送',
        });
      });

      ws.on('close', () => {
        if (!settled) {
          finish(
            loggedIn
              ? { ok: true }
              : { ok: false, fallbackOfficial: true, message: '斗鱼登录态已过期或触发风控，请重新扫码登录' }
          );
        }
      });
    } catch {
      finish({ ok: false, fallbackOfficial: true, message: '斗鱼弹幕发送初始化失败' });
    }
  });
}
