import crypto from 'node:crypto';
import type http from 'node:http';
import type { Duplex } from 'node:stream';
import { WebSocketServer, WebSocket } from 'ws';
import type { DanmakuMessage, Platform, RankUserItem, RoomRankInfo, ServerWsEvent } from '../../shared/types';
import type { ConfigStore } from '../store';
import { isValidRoomId } from '../proxy';
import { connectBilibiliDanmaku, type DanmakuClientHandle, type RawDanmakuEvent } from './bilibiliDanmaku';
import { connectDouyuDanmaku, type DouyuRankEvent } from './douyuDanmaku';
import { connectHuyaDanmaku } from './huyaDanmaku';

const VALID_PLATFORMS = new Set<Platform>(['bilibili', 'douyu', 'huya', 'youtube']);

const SPAM_PATTERNS: RegExp[] = [
  /微信|加微|vx|v信|wx|企鹅群|加群/i,
  /兼职|刷单|代练|代充|代打|博彩|棋牌|开户|首充/,
  /扫码|领红包|免费领|点击头像|看简介|私聊我/,
  /关注主播不迷路|赠送了|送出了|进入了直播间|点赞了直播间|欢迎来到/,
  /^[!?.,。，！？~～\s]+$/,
];

export class DanmakuDeduplicator {
  private seenIds = new Map<string, number>();
  private seenFingerprints = new Map<string, number>();

  constructor(
    private msgIdTtlMs = 30_000,
    private fingerprintTtlMs = 2500
  ) {}

  private prune(map: Map<string, number>, ttlMs: number, now: number): void {
    for (const [k, ts] of map.entries()) {
      if (now - ts > ttlMs) {
        map.delete(k);
      }
    }
  }

  isDuplicate(
    raw: Pick<RawDanmakuEvent, 'author' | 'text' | 'msgId'>,
    now = Date.now()
  ): boolean {
    if (this.seenIds.size > 300) {
      this.prune(this.seenIds, this.msgIdTtlMs, now);
    }
    if (this.seenFingerprints.size > 300) {
      this.prune(this.seenFingerprints, this.fingerprintTtlMs, now);
    }

    if (raw.msgId) {
      const prevIdAt = this.seenIds.get(raw.msgId);
      if (prevIdAt !== undefined && now - prevIdAt <= this.msgIdTtlMs) {
        return true;
      }
    }

    const fp = `${raw.author.trim()}\0${raw.text.trim()}`;
    const prevFpAt = this.seenFingerprints.get(fp);
    if (prevFpAt !== undefined && now - prevFpAt <= this.fingerprintTtlMs) {
      return true;
    }

    if (raw.msgId) {
      this.seenIds.set(raw.msgId, now);
    }
    this.seenFingerprints.set(fp, now);
    return false;
  }
}

export function shouldFilterDanmaku(text: string, author: string, pureMode: boolean): boolean {
  const clean = text.trim();
  if (!clean) return true;
  if (!pureMode) return false;
  if (clean.length > 80) return true;
  for (const re of SPAM_PATTERNS) {
    if (re.test(clean)) return true;
  }
  if (/客服|广告|代练|vx/i.test(author)) return true;
  return false;
}

interface RoomSubscription {
  key: string;
  platform: Platform;
  roomId: string;
  handle: DanmakuClientHandle;
  clients: Set<WebSocket>;
}

interface DouyuRankBucket {
  onlineCount?: number;
  giftMap: Map<string, RankUserItem>;
  officialList: RankUserItem[];
  updatedAt: number;
  lastBroadcastAt: number;
}

export class RealtimeHub {
  private wss: WebSocketServer;
  private store: ConfigStore;
  private rooms = new Map<string, RoomSubscription>();
  private roomDeduplicators = new Map<string, DanmakuDeduplicator>();
  private clientRooms = new Map<WebSocket, Set<string>>();
  private douyuRanks = new Map<string, DouyuRankBucket>();
  private aliveClients = new WeakMap<WebSocket, boolean>();
  private heartbeatTimer: NodeJS.Timeout;

  private getRoomDeduplicator(roomKey: string): DanmakuDeduplicator {
    let dedup = this.roomDeduplicators.get(roomKey);
    if (!dedup) {
      if (this.roomDeduplicators.size >= 64) {
        const oldest = this.roomDeduplicators.keys().next().value;
        if (oldest) this.roomDeduplicators.delete(oldest);
      }
      dedup = new DanmakuDeduplicator();
      this.roomDeduplicators.set(roomKey, dedup);
    }
    return dedup;
  }

  constructor(store: ConfigStore) {
    this.store = store;
    this.wss = new WebSocketServer({
      noServer: true,
      maxPayload: 64 * 1024,
    });
    this.wss.on('connection', (ws) => this.handleConnection(ws));

    this.heartbeatTimer = setInterval(() => {
      for (const client of this.wss.clients) {
        if (this.aliveClients.get(client) === false) {
          try {
            client.terminate();
          } catch {
            // 忽略断开异常
          }
          continue;
        }
        this.aliveClients.set(client, false);
        if (client.readyState === WebSocket.OPEN) {
          try {
            client.ping();
          } catch {
            // 忽略 ping 异常
          }
        }
      }
    }, 30_000);
    this.heartbeatTimer.unref?.();
  }

  handleUpgrade(req: http.IncomingMessage, socket: Duplex, head: Buffer): void {
    this.wss.handleUpgrade(req, socket, head, (ws) => {
      this.wss.emit('connection', ws, req);
    });
  }

  private handleConnection(ws: WebSocket): void {
    this.clientRooms.set(ws, new Set());
    this.aliveClients.set(ws, true);
    ws.on('pong', () => {
      this.aliveClients.set(ws, true);
    });

    ws.on('message', (raw) => {
      try {
        const msg = JSON.parse(String(raw));
        if (
          msg.type === 'subscribe_danmaku' &&
          VALID_PLATFORMS.has(msg.platform) &&
          isValidRoomId(msg.roomId)
        ) {
          const realId =
            msg.realRoomId && isValidRoomId(String(msg.realRoomId))
              ? String(msg.realRoomId).trim()
              : undefined;
          this.subscribe(ws, msg.platform, msg.roomId.trim(), realId, msg.extra);
        } else if (msg.type === 'unsubscribe_danmaku' && typeof msg.roomKey === 'string') {
          this.unsubscribe(ws, msg.roomKey);
        }
      } catch {
        // 忽略非法 WS 指令
      }
    });

    ws.on('close', () => {
      const joined = this.clientRooms.get(ws);
      if (joined) {
        for (const roomKey of joined) {
          this.unsubscribe(ws, roomKey);
        }
      }
      this.clientRooms.delete(ws);
    });
  }

  broadcast(event: ServerWsEvent): void {
    const payload = JSON.stringify(event);
    for (const client of this.wss.clients) {
      if (client.readyState === WebSocket.OPEN) {
        client.send(payload);
      }
    }
  }

  private sendToRoom(roomKey: string, event: ServerWsEvent): void {
    const sub = this.rooms.get(roomKey);
    if (!sub) return;
    const payload = JSON.stringify(event);
    for (const client of sub.clients) {
      if (client.readyState === WebSocket.OPEN) {
        client.send(payload);
      }
    }
  }

  getDouyuRank(roomId: string): RoomRankInfo {
    const bucket = this.douyuRanks.get(roomId);
    if (!bucket) {
      return {
        platform: 'douyu',
        roomId,
        onlineLabel: '贵宾席',
        sourceLabel: '斗鱼实时贡献榜',
        items: [],
        updatedAt: Date.now(),
        note: '已开启实时送礼与榜单监听，直播间产生送礼或广播刷新后自动显示',
      };
    }

    const giftItems = Array.from(bucket.giftMap.values())
      .sort((a, b) => b.score - a.score)
      .slice(0, 20)
      .map((item, idx) => ({
        ...item,
        rank: idx + 1,
        scoreText: `${item.score} 份礼物`,
      }));

    const items = bucket.officialList.length > 0 ? bucket.officialList : giftItems;
    return {
      platform: 'douyu',
      roomId,
      onlineCount: bucket.onlineCount,
      onlineLabel: '贵宾席',
      sourceLabel: bucket.officialList.length > 0 ? '斗鱼贡献榜' : '本场实时送礼榜',
      items,
      updatedAt: bucket.updatedAt,
      note:
        items.length === 0
          ? '已开启实时送礼与榜单监听，直播间产生送礼或榜单刷新后自动显示'
          : undefined,
    };
  }

  private handleDouyuRankEvent(roomId: string, roomKey: string, evt: DouyuRankEvent): void {
    let bucket = this.douyuRanks.get(roomId);
    if (!bucket) {
      bucket = {
        giftMap: new Map(),
        officialList: [],
        updatedAt: Date.now(),
        lastBroadcastAt: 0,
      };
      this.douyuRanks.set(roomId, bucket);
    }

    if (evt.kind === 'online') {
      bucket.onlineCount = evt.onlineCount;
    } else if (evt.kind === 'ranklist') {
      bucket.officialList = evt.items;
    } else if (evt.kind === 'gift') {
      const existing = bucket.giftMap.get(evt.user.uid);
      if (existing) {
        existing.score += evt.delta;
        existing.name = evt.user.name || existing.name;
        existing.avatar = evt.user.avatar || existing.avatar;
      } else {
        if (bucket.giftMap.size > 200) {
          const sorted = Array.from(bucket.giftMap.entries()).sort((a, b) => b[1].score - a[1].score).slice(0, 100);
          bucket.giftMap = new Map(sorted);
        }
        bucket.giftMap.set(evt.user.uid, { ...evt.user });
      }
    }
    bucket.updatedAt = Date.now();

    // 节流 2 秒广播一次，避免高礼物流量时刷爆前端渲染
    if (Date.now() - bucket.lastBroadcastAt >= 2000) {
      bucket.lastBroadcastAt = Date.now();
      this.sendToRoom(roomKey, {
        type: 'rank_update',
        roomKey,
        rank: this.getDouyuRank(roomId),
      });
    }
  }

  private subscribe(
    ws: WebSocket,
    platform: Platform,
    roomId: string,
    realRoomId?: string,
    extra?: Record<string, string>
  ): void {
    const clientSet = this.clientRooms.get(ws);
    if (clientSet && clientSet.size >= 24) return;

    const effectiveId = realRoomId || roomId;
    const roomKey = `${platform}:${effectiveId}`;
    clientSet?.add(roomKey);

    const existing = this.rooms.get(roomKey);
    if (existing) {
      existing.clients.add(ws);
      return;
    }

    if (platform === 'youtube') {
      return;
    }

    const dedup = this.getRoomDeduplicator(roomKey);
    const currentSub: RoomSubscription = {
      key: roomKey,
      platform,
      roomId: effectiveId,
      handle: { close: () => {} },
      clients: new Set([ws]),
    };
    this.rooms.set(roomKey, currentSub);

    const onDanmaku = (raw: RawDanmakuEvent) => {
      if (this.rooms.get(roomKey) !== currentSub) return;
      const settings = this.store.getSettings();
      if (shouldFilterDanmaku(raw.text, raw.author, settings.danmakuPureMode)) return;
      if (dedup.isDuplicate(raw)) return;
      const message: DanmakuMessage = {
        id: crypto.randomUUID(),
        roomKey,
        platform,
        author: raw.author,
        text: raw.text,
        color: raw.color,
        timestamp: raw.timestamp,
      };
      this.sendToRoom(roomKey, { type: 'danmaku', message });
    };

    const onStatus = (status: 'connected' | 'unavailable' | 'closed', reason?: string) => {
      if (this.rooms.get(roomKey) !== currentSub) return;
      this.sendToRoom(roomKey, { type: 'danmaku_status', roomKey, status, reason });
    };

    const cookies = this.store.getSettings().cookies;
    let handle: DanmakuClientHandle;
    if (platform === 'bilibili') {
      handle = connectBilibiliDanmaku(effectiveId, cookies.bilibili, onDanmaku, onStatus);
    } else if (platform === 'douyu') {
      handle = connectDouyuDanmaku(effectiveId, onDanmaku, onStatus, (evt) =>
        this.handleDouyuRankEvent(effectiveId, roomKey, evt)
      );
    } else {
      handle = connectHuyaDanmaku(effectiveId, extra, onDanmaku, onStatus);
    }
    currentSub.handle = handle;
  }

  private unsubscribe(ws: WebSocket, roomKey: string): void {
    this.clientRooms.get(ws)?.delete(roomKey);
    const sub = this.rooms.get(roomKey);
    if (!sub) return;
    sub.clients.delete(ws);
    if (sub.clients.size === 0) {
      sub.handle.close();
      this.rooms.delete(roomKey);
    }
  }

  close(): void {
    clearInterval(this.heartbeatTimer);
    for (const sub of this.rooms.values()) {
      sub.handle.close();
    }
    this.rooms.clear();
    this.roomDeduplicators.clear();
    for (const client of this.wss.clients) {
      try {
        client.terminate();
      } catch {
        // 忽略关闭异常
      }
    }
    this.wss.close();
  }
}
