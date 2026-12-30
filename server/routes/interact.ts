import { Router } from 'express';
import type { Platform, RankUserItem, RoomRankInfo } from '../../shared/types';
import type { ConfigStore } from '../store';
import type { RealtimeHub } from '../danmaku/manager';
import { buildPlatformHeaders, isValidRoomId, proxyFetch } from '../proxy';
import { fetchHuyaStatus } from '../extractors/huya';
import { sendBilibiliDanmaku } from '../danmaku/bilibiliDanmaku';
import { sendDouyuDanmaku } from '../danmaku/douyuDanmaku';

const VALID_PLATFORMS = new Set<Platform>(['bilibili', 'douyu', 'huya', 'youtube']);
const MAX_RANK_CACHE_ENTRIES = 120;

const rankCache = new Map<string, { data: RoomRankInfo; expiresAt: number }>();

export async function fetchBilibiliGoldRank(
  roomId: string,
  cookie?: string
): Promise<RoomRankInfo> {
  const headers = buildPlatformHeaders('bilibili', undefined, roomId);
  if (cookie?.trim()) headers.Cookie = cookie.trim();

  const infoResp = await proxyFetch(
    `https://api.live.bilibili.com/room/v1/Room/get_info?room_id=${encodeURIComponent(roomId)}`,
    { headers, timeoutMs: 8000 }
  );
  if (!infoResp.ok) {
    throw new Error(`B站房间信息获取失败: HTTP ${infoResp.status}`);
  }
  const infoJson = JSON.parse(await infoResp.text());
  const realRoomId = String(infoJson?.data?.room_id || roomId);
  const ruid = String(infoJson?.data?.uid || '');
  if (!ruid) {
    throw new Error('未能获取 B站 主播 UID');
  }

  const rankUrl =
    `https://api.live.bilibili.com/xlive/general-interface/v1/rank/getOnlineGoldRank` +
    `?ruid=${encodeURIComponent(ruid)}&roomId=${encodeURIComponent(realRoomId)}&page=1&pageSize=20`;

  const rankResp = await proxyFetch(rankUrl, { headers, timeoutMs: 8000 });
  if (!rankResp.ok) {
    throw new Error(`B站高能榜获取失败: HTTP ${rankResp.status}`);
  }
  const rankJson = JSON.parse(await rankResp.text());
  if (rankJson.code !== 0 || !rankJson.data) {
    throw new Error(rankJson.message || 'B站高能榜暂不可用');
  }

  const rawList: any[] = rankJson.data.OnlineRankItem || [];
  const items: RankUserItem[] = rawList.slice(0, 20).map((it, idx) => ({
    rank: Number(it.userRank || idx + 1),
    uid: String(it.uid || ''),
    name: String(it.name || it.uinfo?.base?.name || 'B站观众'),
    avatar: (it.face || it.uinfo?.base?.face || '').replace(/^http:/, 'https:') || undefined,
    score: Number(it.score || 0),
    scoreText: it.score ? `${it.score}` : undefined,
    badgeName: it.medalInfo?.medalName || it.uinfo?.medal?.name || undefined,
    badgeLevel: Number(it.medalInfo?.level || it.uinfo?.medal?.level || 0) || undefined,
    guardLevel: Number(it.guard_level || it.medalInfo?.guardLevel || 0) || undefined,
  }));

  return {
    platform: 'bilibili',
    roomId: realRoomId,
    onlineCount: Number(rankJson.data.onlineNum || 0) || undefined,
    onlineLabel: '高能榜',
    sourceLabel: 'B站本场高能榜',
    items,
    updatedAt: Date.now(),
  };
}

export function createInteractRouter(store: ConfigStore, hub: RealtimeHub): Router {
  const router = Router();

  // 获取直播间贡献榜 / 高能榜 / 贵宾席
  router.get('/rank/:platform/:roomId', async (req, res) => {
    const platform = req.params.platform as Platform;
    const roomId = decodeURIComponent(req.params.roomId || '').trim();
    const force = req.query.force === '1';

    if (!VALID_PLATFORMS.has(platform) || !isValidRoomId(roomId)) {
      res.status(400).json({ error: '无效的平台或房间参数' });
      return;
    }

    if (platform === 'douyu') {
      res.json(hub.getDouyuRank(roomId));
      return;
    }

    if (platform === 'youtube') {
      res.json({
        platform: 'youtube',
        roomId,
        sourceLabel: 'YouTube',
        items: [],
        updatedAt: Date.now(),
        note: '油管无传统贡献榜，请在右侧官方聊天室查看 Super Chat 醒目留言',
      } satisfies RoomRankInfo);
      return;
    }

    const cacheKey = `${platform}:${roomId}`;
    if (!force) {
      const hit = rankCache.get(cacheKey);
      if (hit && hit.expiresAt > Date.now()) {
        res.json(hit.data);
        return;
      }
    }

    try {
      let result: RoomRankInfo;
      if (platform === 'bilibili') {
        result = await fetchBilibiliGoldRank(roomId, store.getSettings().cookies.bilibili);
      } else {
        const huyaStatus = await fetchHuyaStatus(roomId, store.getSettings());
        result = {
          platform: 'huya',
          roomId: huyaStatus.realRoomId || roomId,
          onlineCount: huyaStatus.viewers,
          onlineLabel: '热度',
          sourceLabel: '虎牙贵宾席',
          items: [],
          updatedAt: Date.now(),
          note: '虎牙贡献榜受加密风控限制，可点下方按钮打开官方互动小窗查看完整贵宾席',
        };
      }
      if (rankCache.size >= MAX_RANK_CACHE_ENTRIES) {
        const now = Date.now();
        for (const [k, v] of rankCache.entries()) {
          if (v.expiresAt <= now) rankCache.delete(k);
        }
        if (rankCache.size >= MAX_RANK_CACHE_ENTRIES) {
          const oldest = rankCache.keys().next().value;
          if (oldest) rankCache.delete(oldest);
        }
      }
      rankCache.set(cacheKey, { data: result, expiresAt: Date.now() + 15_000 });
      res.json(result);
    } catch (err: any) {
      res.status(502).json({
        error: err?.message || '获取贡献榜失败',
      });
    }
  });

  // 发送弹幕
  router.post('/danmaku/send', async (req, res) => {
    const platform = String(req.body?.platform || '') as Platform;
    const roomId = String(req.body?.roomId || '').trim();
    const realRoomId = req.body?.realRoomId ? String(req.body.realRoomId).trim() : roomId;
    const message = String(req.body?.message || '').trim();

    if (!VALID_PLATFORMS.has(platform) || !isValidRoomId(roomId) || !isValidRoomId(realRoomId)) {
      res.status(400).json({ ok: false, message: '参数无效' });
      return;
    }
    if (!message || message.length > 60) {
      res.status(400).json({ ok: false, message: '弹幕内容长度需在 1~60 字之间' });
      return;
    }

    const cookies = store.getSettings().cookies;
    if (platform === 'bilibili') {
      const result = await sendBilibiliDanmaku(realRoomId, message, cookies.bilibili);
      res.json(result);
      return;
    }
    if (platform === 'douyu') {
      const result = await sendDouyuDanmaku(realRoomId, message, cookies.douyu);
      res.json(result);
      return;
    }
    if (platform === 'huya') {
      res.json({
        ok: false,
        fallbackOfficial: true,
        message: '虎牙发弹幕需官方加密风控校验，可点右侧按钮打开官方互动小窗发送',
      });
      return;
    }
    res.json({
      ok: false,
      message: '请在右侧油管官方聊天室中直接发送消息',
    });
  });

  return router;
}
