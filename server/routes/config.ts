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

  const normalizeGroupName = (raw: unknown): string => String(raw || '').trim().slice(0, 24);
  const parseGroupColor = (raw: unknown): { value?: string; invalid: boolean } => {
    if (raw === undefined || raw === null) return { value: undefined, invalid: false };
    const trimmed = String(raw).trim();
    if (!trimmed) return { value: undefined, invalid: false };
    if (!/^#[0-9a-fA-F]{6}$/.test(trimmed)) return { invalid: true };
    return { value: trimmed.toUpperCase(), invalid: false };
  };

  router.post('/groups', (req, res) => {
    const name = normalizeGroupName(req.body?.name);
    if (!name) {
      res.status(400).json({ error: '分组名称不能为空' });
      return;
    }
    const currentGroups = store.getAll().groups;
    if (currentGroups.length >= 50) {
      res.status(400).json({ error: '分组数量已达上限' });
      return;
    }

    const rawParentId =
      typeof req.body?.parentId === 'string' ? req.body.parentId.trim().slice(0, 80) : '';
    if (rawParentId) {
      const parent = currentGroups.find((g) => g.id === rawParentId);
      if (!parent) {
        res.status(404).json({ error: '父分组不存在' });
        return;
      }
      if (parent.parentId) {
        res.status(400).json({ error: '最多支持两级分组，不能在子分组下继续创建子分组' });
        return;
      }
    }

    const lower = name.toLowerCase();
    if (
      currentGroups.some(
        (g) => (g.parentId || '') === rawParentId && g.name.trim().toLowerCase() === lower
      )
    ) {
      res.status(400).json({ error: '同级下已存在同名分组' });
      return;
    }

    const parsedColor = parseGroupColor(req.body?.color);
    if (parsedColor.invalid) {
      res.status(400).json({ error: '分组颜色格式无效' });
      return;
    }

    const group: StreamerGroup = {
      id: crypto.randomUUID(),
      name,
      order: currentGroups.length,
      ...(rawParentId ? { parentId: rawParentId } : {}),
      ...(parsedColor.value ? { color: parsedColor.value } : {}),
    };
    const next = store.update((draft) => {
      draft.groups.push(group);
    });
    res.status(201).json({ group, groups: next.groups });
  });

  router.put('/groups/reorder', (req, res) => {
    const rawIds = req.body?.ids;
    if (!Array.isArray(rawIds)) {
      res.status(400).json({ error: '分组排序参数无效' });
      return;
    }
    const next = store.update((draft) => {
      const byId = new Map(draft.groups.map((g) => [g.id, g]));
      const seen = new Set<string>();
      const reordered: StreamerGroup[] = [];
      for (const rawId of rawIds) {
        const id = typeof rawId === 'string' ? rawId : '';
        if (!id || seen.has(id)) continue;
        const found = byId.get(id);
        if (found) {
          seen.add(id);
          reordered.push(found);
        }
      }
      for (const g of draft.groups) {
        if (!seen.has(g.id)) {
          reordered.push(g);
        }
      }
      draft.groups = reordered.map((g, idx) => ({ ...g, order: idx }));
    });
    res.json({ groups: next.groups });
  });

  router.patch('/groups/:id', (req, res) => {
    const { id } = req.params;
    const currentGroups = store.getAll().groups;
    const target = currentGroups.find((item) => item.id === id);
    if (!target) {
      res.status(404).json({ error: '分组不存在' });
      return;
    }

    let nextName = target.name;
    if (req.body?.name !== undefined) {
      const normalized = normalizeGroupName(req.body.name);
      if (!normalized) {
        res.status(400).json({ error: '分组名称不能为空' });
        return;
      }
      nextName = normalized;
    }

    let nextParentId = target.parentId;
    if (req.body?.parentId !== undefined) {
      if (req.body.parentId === null || String(req.body.parentId).trim() === '') {
        nextParentId = undefined;
      } else {
        const pid = String(req.body.parentId).trim().slice(0, 80);
        if (id === 'default') {
          res.status(400).json({ error: '默认分组不可设为子分组' });
          return;
        }
        if (pid === id) {
          res.status(400).json({ error: '不能将分组设为自己的子分组' });
          return;
        }
        const parent = currentGroups.find((g) => g.id === pid);
        if (!parent) {
          res.status(404).json({ error: '父分组不存在' });
          return;
        }
        if (parent.parentId) {
          res.status(400).json({ error: '最多支持两级分组' });
          return;
        }
        if (currentGroups.some((g) => g.parentId === id)) {
          res.status(400).json({ error: '该分组下已有子分组，无法转为子分组' });
          return;
        }
        nextParentId = pid;
      }
    }

    const lower = nextName.toLowerCase();
    if (
      currentGroups.some(
        (item) =>
          item.id !== id &&
          (item.parentId || '') === (nextParentId || '') &&
          item.name.trim().toLowerCase() === lower
      )
    ) {
      res.status(400).json({ error: '同级下已存在同名分组' });
      return;
    }

    let nextColor = target.color;
    if (req.body?.color !== undefined) {
      const parsedColor = parseGroupColor(req.body.color);
      if (parsedColor.invalid) {
        res.status(400).json({ error: '分组颜色格式无效' });
        return;
      }
      nextColor = parsedColor.value;
    }

    const next = store.update((draft) => {
      const g = draft.groups.find((item) => item.id === id);
      if (!g) return;
      g.name = nextName;
      if (nextParentId) g.parentId = nextParentId;
      else delete g.parentId;
      if (nextColor) g.color = nextColor;
      else delete g.color;
    });
    const updatedGroup = next.groups.find((item) => item.id === id);
    res.json({ group: updatedGroup, groups: next.groups });
  });

  router.put('/groups/:id/members', (req, res) => {
    const { id } = req.params;
    const rawIds = req.body?.streamerIds;
    if (!Array.isArray(rawIds)) {
      res.status(400).json({ error: '成员列表参数无效' });
      return;
    }
    const currentGroups = store.getAll().groups;
    if (!currentGroups.some((g) => g.id === id)) {
      res.status(404).json({ error: '分组不存在' });
      return;
    }
    const memberSet = new Set(
      rawIds.filter((x: unknown): x is string => typeof x === 'string' && x.length > 0)
    );
    const next = store.update((draft) => {
      draft.streamers.forEach((s) => {
        if (memberSet.has(s.id)) {
          s.groupId = id;
        } else if (id !== 'default' && s.groupId === id) {
          s.groupId = 'default';
        }
      });
    });
    res.json({ streamers: next.streamers });
  });

  router.delete('/groups/:id', (req, res) => {
    const { id } = req.params;
    if (id === 'default') {
      res.status(400).json({ error: '默认分组不可删除' });
      return;
    }
    const currentGroups = store.getAll().groups;
    if (!currentGroups.some((g) => g.id === id)) {
      res.status(404).json({ error: '分组不存在' });
      return;
    }
    const next = store.update((draft) => {
      draft.groups = draft.groups
        .filter((g) => g.id !== id)
        .map((g, idx) => {
          const updated: StreamerGroup = { ...g, order: idx };
          if (updated.parentId === id) {
            delete updated.parentId;
          }
          return updated;
        });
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
