import { Router } from 'express';
import { fetchPlatformStream } from '../extractors';
import type { ConfigStore } from '../store';
import type { Platform, StreamInfo } from '../../shared/types';

const VALID_PLATFORMS = new Set<Platform>(['bilibili', 'douyu', 'huya', 'youtube']);

// 轻量缓存 15 秒，避免多屏切换或重渲染时重复打平台接口
const cache = new Map<string, { data: StreamInfo; expiresAt: number }>();

export function createStreamsRouter(store: ConfigStore): Router {
  const router = Router();

  router.get('/:platform/:roomId', async (req, res) => {
    const platform = req.params.platform as Platform;
    const roomId = decodeURIComponent(req.params.roomId);
    const quality = req.query.quality ? String(req.query.quality) : undefined;
    const force = req.query.force === '1';

    if (!VALID_PLATFORMS.has(platform)) {
      res.status(400).json({ error: `不支持的平台: ${platform}` });
      return;
    }

    const cacheKey = `${platform}:${roomId}:${quality || 'default'}`;
    if (!force) {
      const hit = cache.get(cacheKey);
      if (hit && hit.expiresAt > Date.now()) {
        res.json(hit.data);
        return;
      }
    }

    try {
      const info = await fetchPlatformStream(platform, roomId, quality, store.getSettings());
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
