import { Router } from 'express';
import { fetchPlatformStream } from '../extractors';
import { isValidRoomId } from '../proxy';
import type { ConfigStore } from '../store';
import type { Platform, StreamInfo } from '../../shared/types';

const VALID_PLATFORMS = new Set<Platform>(['bilibili', 'douyu', 'huya', 'youtube']);
const MAX_STREAM_CACHE_ENTRIES = 120;

// 轻量缓存 15 秒，避免多屏切换或重渲染时重复打平台接口
const cache = new Map<string, { data: StreamInfo; expiresAt: number }>();

export function createStreamsRouter(store: ConfigStore): Router {
  const router = Router();

  router.get('/:platform/:roomId', async (req, res) => {
    const platform = req.params.platform as Platform;
    const roomId = decodeURIComponent(req.params.roomId || '').trim();
    const quality = req.query.quality ? String(req.query.quality).slice(0, 32) : undefined;
    const force = req.query.force === '1';

    if (!VALID_PLATFORMS.has(platform) || !isValidRoomId(roomId)) {
      res.status(400).json({ error: '无效的平台或房间参数' });
      return;
    }

    const now = Date.now();
    const cacheKey = `${platform}:${roomId}:${quality || 'default'}`;
    if (!force) {
      const hit = cache.get(cacheKey);
      if (hit) {
        if (hit.expiresAt > now) {
          res.json(hit.data);
          return;
        }
        cache.delete(cacheKey);
      }
    }

    try {
      const info = await fetchPlatformStream(platform, roomId, quality, store.getSettings());
      if (cache.size >= MAX_STREAM_CACHE_ENTRIES) {
        for (const [k, v] of cache.entries()) {
          if (v.expiresAt <= now) cache.delete(k);
        }
        if (cache.size >= MAX_STREAM_CACHE_ENTRIES) {
          const oldest = cache.keys().next().value;
          if (oldest) cache.delete(oldest);
        }
      }
      cache.set(cacheKey, { data: info, expiresAt: Date.now() + 15_000 });
      res.json(info);
    } catch (err: any) {
      res.status(502).json({
        error: err?.message || '直播流解析失败',
        platform,
        roomId,
      });
    }
  });

  return router;
}
