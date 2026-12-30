import { Router } from 'express';
import crypto from 'node:crypto';
import { COOKIE_MASK, sanitizeCookieHeader, sanitizeProxyUrl, type ConfigStore } from '../store';
import { proxyFetch } from '../proxy';
import type { AppSettings, LayoutPreset, StreamerGroup } from '../../shared/types';

export function createConfigRouter(store: ConfigStore): Router {
  const router = Router();

  // 返回给前端的配置默认将非空 Cookie 掩码脱敏为 ********，防止明文回显
  router.get('/', (_req, res) => {
    res.json(store.getPublicConfig());
  });

  router.put('/settings', (req, res) => {
    const incoming = (req.body || {}) as Partial<AppSettings>;
    if (incoming.proxyUrl !== undefined) {
      const rawProxy = String(incoming.proxyUrl || '').trim();
      if (rawProxy && !sanitizeProxyUrl(rawProxy)) {
        res.status(400).json({
          error: '代理地址格式不合法（仅支持单一 http/https/socks5 主机与端口，不可包含空格、分号或路径）',
        });
        return;
      }
    }
    store.update((draft) => {
      const nextCookies = { ...draft.settings.cookies };
      if (incoming.cookies && typeof incoming.cookies === 'object') {
        for (const k of ['bilibili', 'douyu', 'huya'] as const) {
          const val = incoming.cookies[k];
          if (val === undefined || val === COOKIE_MASK) {
            // 前端未改动掩码时保留原有真实 Cookie
            continue;
          }
          nextCookies[k] = sanitizeCookieHeader(val);
        }
      }
      draft.settings = {
        ...draft.settings,
        ...incoming,
        cookies: nextCookies,
      };
    });
    res.json({ settings: store.getPublicSettings() });
  });

  router.put('/session', (req, res) => {
    const next = store.update((draft) => {
      draft.activeSession = {
        ...draft.activeSession,
        ...(req.body || {}),
      };
    });
    res.json({ activeSession: next.activeSession });
  });

  router.post('/groups', (req, res) => {
    const name = String(req.body?.name || '').trim();
    if (!name) {
      res.status(400).json({ error: '分组名称不能为空' });
      return;
    }
    const group: StreamerGroup = {
      id: crypto.randomUUID(),
      name,
      order: store.getAll().groups.length,
    };
    const next = store.update((draft) => {
      draft.groups.push(group);
    });
    res.status(201).json({ group, groups: next.groups });
  });

  router.patch('/groups/:id', (req, res) => {
    const name = String(req.body?.name || '').trim();
    if (!name) {
      res.status(400).json({ error: '分组名称不能为空' });
      return;
    }
    const next = store.update((draft) => {
      const g = draft.groups.find((item) => item.id === req.params.id);
      if (g) g.name = name;
    });
    res.json({ groups: next.groups });
  });

  router.delete('/groups/:id', (req, res) => {
    const { id } = req.params;
    if (id === 'default') {
      res.status(400).json({ error: '默认分组不可删除' });
      return;
    }
    const next = store.update((draft) => {
      draft.groups = draft.groups.filter((g) => g.id !== id);
      draft.streamers.forEach((s) => {
        if (s.groupId === id) s.groupId = 'default';
      });
    });
    res.json({ groups: next.groups, streamers: next.streamers });
  });

  router.post('/presets', (req, res) => {
    const name = String(req.body?.name || '').trim();
    if (!name) {
      res.status(400).json({ error: '预设名称不能为空' });
      return;
    }
    const preset: LayoutPreset = {
      id: crypto.randomUUID(),
      name,
      mode: req.body.mode === 'free' ? 'free' : 'grid',
      gridPreset: req.body.gridPreset || 'auto',
      streamerIds: Array.isArray(req.body.streamerIds) ? req.body.streamerIds : [],
      freeRects: req.body.freeRects && typeof req.body.freeRects === 'object' ? req.body.freeRects : {},
      createdAt: Date.now(),
    };
    const next = store.update((draft) => {
      draft.layoutPresets.push(preset);
    });
    res.status(201).json({ preset, layoutPresets: next.layoutPresets });
  });

  router.delete('/presets/:id', (req, res) => {
    const next = store.update((draft) => {
      draft.layoutPresets = draft.layoutPresets.filter((p) => p.id !== req.params.id);
    });
    res.json({ layoutPresets: next.layoutPresets });
  });

  // 导出 JSON 默认彻底清空 cookies 字段，避免用户分享主播名单时误泄露个人账号凭证
  router.get('/export', (_req, res) => {
    const safeExport = store.getPublicConfig({ stripCookies: true });
    res.setHeader('Content-Disposition', 'attachment; filename="laotou-monitor-config.json"');
    res.setHeader('Cache-Control', 'no-store');
    res.json(safeExport);
  });

  router.post('/import', (req, res) => {
    const mode = req.body?.mode === 'merge' ? 'merge' : 'replace';
    const payload = req.body?.config || req.body;
    if (!payload || typeof payload !== 'object') {
      res.status(400).json({ error: '导入配置格式无效' });
      return;
    }
    store.replaceAll(payload, mode);
    res.json({ config: store.getPublicConfig() });
  });

  router.post('/test-proxy', async (req, res) => {
    const proxyMode = req.body?.proxyMode || store.getSettings().proxyMode;
    const rawProxyUrl = req.body?.proxyUrl ?? store.getSettings().proxyUrl;
    const cleanProxyUrl = sanitizeProxyUrl(rawProxyUrl);
    if (proxyMode === 'custom' && String(rawProxyUrl || '').trim() && !cleanProxyUrl) {
      res.json({ ok: false, latencyMs: 0, error: '代理地址格式不合法（仅支持单一 http/https/socks5 主机与端口）' });
      return;
    }
    const proxyUrl = cleanProxyUrl;
    const start = Date.now();
    try {
      const resp = await proxyFetch('https://www.youtube.com/generate_204', {
        settings: {
          ...store.getSettings(),
          proxyMode,
          proxyUrl,
        },
        useProxy: true,
        timeoutMs: 8000,
      });
      res.json({
        ok: resp.status >= 200 && resp.status < 400,
        status: resp.status,
        latencyMs: Date.now() - start,
      });
    } catch (err: any) {
      res.json({
        ok: false,
        latencyMs: Date.now() - start,
        error: err?.message || '连接油管超时',
      });
    }
  });

  return router;
}
