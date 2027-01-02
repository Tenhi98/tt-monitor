import type {
  ActiveSession,
  AppConfig,
  AppSettings,
  LayoutPreset,
  ParsedTarget,
  Platform,
  RoomRankInfo,
  ServerWsEvent,
  Streamer,
  StreamerGroup,
  StreamerSearchResponse,
  StreamInfo,
} from '../../shared/types';

declare global {
  interface Window {
    electronAPI?: {
      isElectron: true;
      platform: string;
      serverPort: number;
      authToken: string;
      openExternal: (url: string) => Promise<void>;
      notify: (payload: { title: string; body: string }) => Promise<void>;
      windowMinimize: () => Promise<void>;
      windowToggleMaximize: () => Promise<void>;
      windowClose: () => Promise<void>;
      windowSetFullscreen: (flag: boolean) => Promise<boolean>;
      windowIsFullscreen: () => Promise<boolean>;
      platformLogin: (platform: string) => Promise<{ ok: boolean; platform?: string; cancelled?: boolean; error?: string }>;
      getPlatformAuthStatus: () => Promise<Record<Platform, boolean>>;
      platformLogout: (platform: string) => Promise<{ ok: boolean; error?: string }>;
      openPlatformChat: (payload: { platform: string; url: string; title?: string }) => Promise<{ ok: boolean }>;
    };
  }
}

export function getApiBase(): string {
  return '';
}

export function getWsUrl(): string {
  const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
  const token = window.electronAPI?.authToken;
  const qs = token ? `?token=${encodeURIComponent(token)}` : '';
  return `${proto}//${window.location.host}/ws${qs}`;
}

export function proxiedImageUrl(url?: string): string | undefined {
  if (!url) return undefined;
  if (url.startsWith('/api/')) return url;
  return `/api/proxy/image?url=${encodeURIComponent(url)}`;
}

let sessionBootstrapped = false;

export async function ensureAuthSession(): Promise<void> {
  if (sessionBootstrapped) return;
  try {
    await fetch(`${getApiBase()}/api/auth/session`, {
      method: 'GET',
      credentials: 'same-origin',
    });
    sessionBootstrapped = true;
  } catch {
    // 稍后首次请求重试
  }
}

async function requestJson<T>(url: string, init?: RequestInit): Promise<T> {
  await ensureAuthSession();
  const tokenHeaders: Record<string, string> = {};
  if (window.electronAPI?.authToken) {
    tokenHeaders['X-Laotou-Token'] = window.electronAPI.authToken;
  }

  const resp = await fetch(`${getApiBase()}${url}`, {
    ...init,
    credentials: 'same-origin',
    headers: {
      'Content-Type': 'application/json',
      ...tokenHeaders,
      ...(init?.headers || {}),
    },
  });
  const data = await resp.json().catch(() => ({}));
  if (!resp.ok) {
    throw new Error(data?.error || `请求失败 (${resp.status})`);
  }
  return data as T;
}

export const api = {
  getConfig: () => requestJson<AppConfig>('/api/config'),

  updateSettings: (settings: Partial<AppSettings>) =>
    requestJson<{ settings: AppSettings }>('/api/config/settings', {
      method: 'PUT',
      body: JSON.stringify(settings),
    }),

  updateSession: (session: Partial<ActiveSession>) =>
    requestJson<{ activeSession: ActiveSession }>('/api/config/session', {
      method: 'PUT',
      body: JSON.stringify(session),
    }),

  parseUrl: (url: string) =>
    requestJson<{ target: ParsedTarget; preview: Partial<Streamer> | null; warning?: string }>(
      '/api/streamers/parse',
      {
        method: 'POST',
        body: JSON.stringify({ url }),
      }
    ),

  searchStreamers: (q: string, platform: 'all' | Platform = 'all') =>
    requestJson<StreamerSearchResponse>(
      `/api/streamers/search?q=${encodeURIComponent(q)}&platform=${encodeURIComponent(platform)}`
    ),

  addStreamer: (payload: {
    url: string;
    alias?: string;
    groupId: string;
    pinned?: boolean;
    notifyOnLive?: boolean;
  }) =>
    requestJson<{ streamer: Streamer }>('/api/streamers', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  updateStreamer: (
    id: string,
    payload: Partial<Pick<Streamer, 'alias' | 'groupId' | 'pinned' | 'notifyOnLive'>>
  ) =>
    requestJson<{ streamer: Streamer }>(`/api/streamers/${encodeURIComponent(id)}`, {
      method: 'PATCH',
      body: JSON.stringify(payload),
    }),

  deleteStreamer: (id: string) =>
    requestJson<{ ok: boolean }>(`/api/streamers/${encodeURIComponent(id)}`, {
      method: 'DELETE',
    }),

  refreshStreamer: (id: string) =>
    requestJson<{ streamer: Streamer }>(`/api/streamers/${encodeURIComponent(id)}/refresh`, {
      method: 'POST',
    }),

  refreshAllStreamers: () =>
    requestJson<{ streamers: Streamer[] }>('/api/streamers/refresh-all', {
      method: 'POST',
    }),

  getStream: (platform: Platform, roomId: string, quality?: string, force = false) => {
    const params = new URLSearchParams();
    if (quality) params.set('quality', quality);
    if (force) params.set('force', '1');
    const qs = params.toString();
    return requestJson<StreamInfo>(
      `/api/stream/${platform}/${encodeURIComponent(roomId)}${qs ? `?${qs}` : ''}`
    );
  },

  addGroup: (name: string, options?: { parentId?: string; color?: string }) =>
    requestJson<{ group: StreamerGroup; groups: StreamerGroup[] }>('/api/config/groups', {
      method: 'POST',
      body: JSON.stringify({ name, ...(options || {}) }),
    }),

  updateGroup: (
    id: string,
    payload: { name?: string; parentId?: string | null; color?: string | null }
  ) =>
    requestJson<{ group?: StreamerGroup; groups: StreamerGroup[] }>(
      `/api/config/groups/${encodeURIComponent(id)}`,
      {
        method: 'PATCH',
        body: JSON.stringify(payload),
      }
    ),

  renameGroup: (id: string, name: string) =>
    requestJson<{ group?: StreamerGroup; groups: StreamerGroup[] }>(
      `/api/config/groups/${encodeURIComponent(id)}`,
      {
        method: 'PATCH',
        body: JSON.stringify({ name }),
      }
    ),

  reorderGroups: (ids: string[]) =>
    requestJson<{ groups: StreamerGroup[] }>('/api/config/groups/reorder', {
      method: 'PUT',
      body: JSON.stringify({ ids }),
    }),

  setGroupMembers: (id: string, streamerIds: string[]) =>
    requestJson<{ streamers: Streamer[] }>(
      `/api/config/groups/${encodeURIComponent(id)}/members`,
      {
        method: 'PUT',
        body: JSON.stringify({ streamerIds }),
      }
    ),

  deleteGroup: (id: string) =>
    requestJson<{ groups: StreamerGroup[]; streamers: Streamer[] }>(
      `/api/config/groups/${encodeURIComponent(id)}`,
      { method: 'DELETE' }
    ),

  addPreset: (payload: Omit<LayoutPreset, 'id' | 'createdAt'>) =>
    requestJson<{ preset: LayoutPreset; layoutPresets: LayoutPreset[] }>('/api/config/presets', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  deletePreset: (id: string) =>
    requestJson<{ layoutPresets: LayoutPreset[] }>(`/api/config/presets/${encodeURIComponent(id)}`, {
      method: 'DELETE',
    }),

  importConfig: (config: Partial<AppConfig>, mode: 'merge' | 'replace' = 'replace') =>
    requestJson<{ config: AppConfig }>('/api/config/import', {
      method: 'POST',
      body: JSON.stringify({ config, mode }),
    }),

  testProxy: (proxyMode: AppSettings['proxyMode'], proxyUrl: string) =>
    requestJson<{ ok: boolean; status?: number; latencyMs: number; error?: string }>(
      '/api/config/test-proxy',
      {
        method: 'POST',
        body: JSON.stringify({ proxyMode, proxyUrl }),
      }
    ),

  getRoomRank: (platform: Platform, roomId: string, force = false) =>
    requestJson<RoomRankInfo>(
      `/api/interact/rank/${platform}/${encodeURIComponent(roomId)}${force ? '?force=1' : ''}`
    ),

  sendDanmaku: (payload: { platform: Platform; roomId: string; realRoomId?: string; message: string }) =>
    requestJson<{ ok: boolean; fallbackOfficial?: boolean; message?: string }>(
      '/api/interact/danmaku/send',
      {
        method: 'POST',
        body: JSON.stringify(payload),
      }
    ),
};

export function triggerPlatformLogin(platform: Platform) {
  if (window.electronAPI?.platformLogin) {
    return window.electronAPI.platformLogin(platform);
  }
  return Promise.resolve({ ok: false, error: '网页模式不支持自动扫码提取，请手动填入 Cookie' });
}

export async function fetchPlatformAuthStatus(settings: AppSettings): Promise<Record<Platform, boolean>> {
  if (window.electronAPI?.getPlatformAuthStatus) {
    try {
      return await window.electronAPI.getPlatformAuthStatus();
    } catch {
      // 回退至设置状态推导
    }
  }
  return {
    bilibili: Boolean(settings.cookies.bilibili?.trim()),
    douyu: Boolean(settings.cookies.douyu?.trim()),
    huya: Boolean(settings.cookies.huya?.trim()),
    youtube: false,
  };
}

export async function triggerPlatformLogout(
  platform: Platform,
  currentSettings?: AppSettings
): Promise<{ ok: boolean; error?: string }> {
  if (window.electronAPI?.platformLogout) {
    return window.electronAPI.platformLogout(platform);
  }
  if (platform === 'youtube') {
    return { ok: false, error: '网页模式下油管登录状态由浏览器自行管理' };
  }
  await api.updateSettings({
    cookies: {
      ...(currentSettings?.cookies || { bilibili: '', douyu: '', huya: '' }),
      [platform]: '',
    },
  });
  return { ok: true };
}

export function openPlatformChatWindow(platform: Platform, url: string, title?: string): void {
  if (window.electronAPI?.openPlatformChat) {
    void window.electronAPI.openPlatformChat({ platform, url, title });
  } else {
    openExternalUrl(url);
  }
}

export function openExternalUrl(url: string): void {
  if (window.electronAPI?.openExternal) {
    void window.electronAPI.openExternal(url);
  } else {
    window.open(url, '_blank', 'noopener,noreferrer');
  }
}

export function triggerDesktopNotification(title: string, body: string): void {
  if (window.electronAPI?.notify) {
    void window.electronAPI.notify({ title, body });
    return;
  }
  if (typeof Notification !== 'undefined' && Notification.permission === 'granted') {
    new Notification(title, { body });
  }
}

type WsListener = (event: ServerWsEvent) => void;

class RealtimeClient {
  private ws: WebSocket | null = null;
  private listeners = new Set<WsListener>();
  private subscriptions = new Map<string, { platform: Platform; roomId: string; realRoomId?: string; extra?: Record<string, string> }>();
  private reconnectTimer: number | null = null;

  connect(): void {
    if (this.ws && (this.ws.readyState === WebSocket.OPEN || this.ws.readyState === WebSocket.CONNECTING)) {
      return;
    }
    void ensureAuthSession().then(() => {
      if (this.ws && (this.ws.readyState === WebSocket.OPEN || this.ws.readyState === WebSocket.CONNECTING)) {
        return;
      }
      try {
        const ws = new WebSocket(getWsUrl());
        this.ws = ws;
        ws.onopen = () => {
          for (const sub of this.subscriptions.values()) {
            ws.send(JSON.stringify({ type: 'subscribe_danmaku', ...sub }));
          }
        };
        ws.onmessage = (ev) => {
          try {
            const parsed = JSON.parse(ev.data) as ServerWsEvent;
            for (const cb of this.listeners) cb(parsed);
          } catch {
            // 忽略异常消息
          }
        };
        ws.onclose = () => {
          this.ws = null;
          if (this.reconnectTimer) window.clearTimeout(this.reconnectTimer);
          this.reconnectTimer = window.setTimeout(() => this.connect(), 3000);
        };
        ws.onerror = () => {
          ws.close();
        };
      } catch {
        // 忽略连接失败，等待自动重连
      }
    });
  }

  onEvent(cb: WsListener): () => void {
    this.listeners.add(cb);
    return () => this.listeners.delete(cb);
  }

  subscribeDanmaku(platform: Platform, roomId: string, realRoomId?: string, extra?: Record<string, string>): string {
    const key = `${platform}:${realRoomId || roomId}`;
    this.subscriptions.set(key, { platform, roomId, realRoomId, extra });
    if (this.ws?.readyState === WebSocket.OPEN) {
      this.ws.send(JSON.stringify({ type: 'subscribe_danmaku', platform, roomId, realRoomId, extra }));
    }
    return key;
  }

  unsubscribeDanmaku(roomKey: string): void {
    this.subscriptions.delete(roomKey);
    if (this.ws?.readyState === WebSocket.OPEN) {
      this.ws.send(JSON.stringify({ type: 'unsubscribe_danmaku', roomKey }));
    }
  }
}

export const realtimeClient = new RealtimeClient();
