import crypto from 'node:crypto';
import { Router } from 'express';
import { fetchPlatformStatus, parseLiveUrl, searchPlatformStreamers } from '../extractors';
import type { ConfigStore } from '../store';
import type { LivePoller } from '../poller';
import type { Platform, Streamer } from '../../shared/types';

export function createStreamersRouter(store: ConfigStore, poller: LivePoller): Router {
  const router = Router();

  router.get('/', (_req, res) => {
    res.json({ streamers: store.getStreamers() });
  });

  // 跨平台关键词搜索主播/频道（放在 /:id 路由之前）
  router.get('/search', async (req, res) => {
    const q = String(req.query?.q || '').trim().slice(0, 60);
    const platformRaw = String(req.query?.platform || 'all');
    const platform: 'all' | Platform =
      platformRaw === 'bilibili' ||
      platformRaw === 'douyu' ||
      platformRaw === 'huya' ||
      platformRaw === 'youtube'
        ? platformRaw
        : 'all';

    if (!q) {
      res.json({ query: '', items: [] });
      return;
    }

    try {
      const result = await searchPlatformStreamers(q, platform, store.getSettings());
      res.json(result);
    } catch (err: any) {
      res.status(500).json({ error: err?.message || '搜索主播失败' });
    }
  });

  // 粘贴链接即时解析并预览主播状态
  router.post('/parse', async (req, res) => {
    const rawUrl = String(req.body?.url || '').trim();
    const target = parseLiveUrl(rawUrl);
    if (!target) {
      res.status(400).json({ error: '未能识别该链接，请粘贴 B站 / 斗鱼 / 虎牙 / YouTube 直播间或频道地址' });
      return;
    }

    try {
      const status = await fetchPlatformStatus(target.platform, target.roomId, store.getSettings());
      res.json({ target, preview: status });
    } catch (err: any) {
      // 即使暂未联网拿到元数据（例如油管未配代理），仍返回识别结果允许用户先添加
      res.json({
        target,
        preview: null,
        warning: err?.message || '暂未获取到实时信息，仍可先添加到监控列表',
      });
    }
  });

  // 添加主播
  router.post('/', async (req, res) => {
    const rawUrl = String(req.body?.url || '').trim();
    const alias = req.body?.alias ? String(req.body.alias).trim() : undefined;
    const groupId = String(req.body?.groupId || 'default');
    const pinned = Boolean(req.body?.pinned);
    const notifyOnLive = req.body?.notifyOnLive !== false;

    const target = parseLiveUrl(rawUrl);
    if (!target) {
      res.status(400).json({ error: '无效的直播间链接' });
      return;
    }

    const existing = store.getStreamers().find(
      (s) => s.platform === target.platform && s.roomId.toLowerCase() === target.roomId.toLowerCase()
    );
    if (existing) {
      res.status(409).json({ error: '该主播已在监控列表中', streamer: existing });
      return;
    }

    let status: Awaited<ReturnType<typeof fetchPlatformStatus>> | null = null;
    let lastError: string | undefined;
    try {
      status = await fetchPlatformStatus(target.platform, target.roomId, store.getSettings());
    } catch (err: any) {
      lastError = err?.message;
    }

    const streamer: Streamer = {
      id: crypto.randomUUID(),
      platform: target.platform,
      roomId: target.roomId,
      realRoomId: status?.realRoomId,
      url: status?.url || target.canonicalUrl,
      alias,
      name: status?.name || target.roomId,
      avatar: status?.avatar,
      cover: status?.cover,
      title: status?.title,
      areaName: status?.areaName,
      groupId,
      pinned,
      notifyOnLive,
      isLive: Boolean(status?.isLive),
      isReplay: status?.isReplay,
      liveVideoId: status?.liveVideoId,
      viewers: status?.viewers,
      lastCheckedAt: Date.now(),
      lastLiveAt: status?.isLive ? Date.now() : undefined,
      lastError,
      createdAt: Date.now(),
    };

    store.update((draft) => {
      draft.streamers.push(streamer);
    });

    res.status(201).json({ streamer });
  });

  // 更新备注 / 分组 / 置顶 / 提醒开关
  router.patch('/:id', (req, res) => {
    const { id } = req.params;
    const found = store.getStreamerById(id);
    if (!found) {
      res.status(404).json({ error: '主播不存在' });
      return;
    }

    let updated: Streamer | null = null;
    store.update((draft) => {
      const target = draft.streamers.find((s) => s.id === id);
      if (!target) return;
      if (req.body.alias !== undefined) target.alias = String(req.body.alias).trim() || undefined;
      if (req.body.groupId !== undefined) target.groupId = String(req.body.groupId);
      if (req.body.pinned !== undefined) target.pinned = Boolean(req.body.pinned);
      if (req.body.notifyOnLive !== undefined) target.notifyOnLive = Boolean(req.body.notifyOnLive);
      updated = structuredClone(target);
    });

    res.json({ streamer: updated });
  });

  // 删除主播
  router.delete('/:id', (req, res) => {
    const { id } = req.params;
    store.update((draft) => {
      draft.streamers = draft.streamers.filter((s) => s.id !== id);
      draft.activeSession.watchedIds = draft.activeSession.watchedIds.filter((wid) => wid !== id);
      delete draft.activeSession.freeRects[id];
      if (draft.activeSession.soloStreamerId === id) {
        draft.activeSession.soloStreamerId = null;
      }
    });
    res.json({ ok: true });
  });

  // 手动刷新单个主播
  router.post('/:id/refresh', async (req, res) => {
    const updated = await poller.refreshOne(req.params.id);
    if (!updated) {
      res.status(404).json({ error: '主播不存在' });
      return;
    }
    res.json({ streamer: updated });
  });

  // 批量刷新全部主播
  router.post('/refresh-all', async (_req, res) => {
    const streamers = await poller.pollAll();
    res.json({ streamers });
  });

  return router;
}
