import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import {
  AppConfig,
  AppSettings,
  ActiveSession,
  DanmakuArea,
  DEFAULT_CONFIG,
  DEFAULT_GROUPS,
  DEFAULT_SETTINGS,
  DEFAULT_ACTIVE_SESSION,
  FreeRect,
  GridPreset,
  LayoutPreset,
  Platform,
  ProxyMode,
  Streamer,
  StreamerGroup,
} from '../shared/types';
import { isSafeRemoteHttpUrl, isValidRoomId } from './proxy';

export const COOKIE_MASK = '********';

const VALID_PLATFORMS = new Set<Platform>(['bilibili', 'douyu', 'huya', 'youtube']);
const VALID_PROXY_MODES = new Set<ProxyMode>(['system', 'direct', 'custom']);
const VALID_DANMAKU_AREAS = new Set<DanmakuArea>(['quarter', 'half', 'threeQuarters', 'full']);
const VALID_QUALITIES = new Set<AppSettings['defaultQuality']>(['highest', 'balanced', 'low']);
const VALID_GRID_PRESETS = new Set<GridPreset>(['auto', '1', '2', '1+2', '2x2', '1+3', '2x3', '3x3']);
const FORBIDDEN_PROTO_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

export function sanitizeCookieHeader(raw: unknown): string {
  if (typeof raw !== 'string') return '';
  return raw.replace(/[\x00-\x1f\x7f]+/g, '').trim().slice(0, 16384);
}

/**
 * 严格校验自定义代理地址：仅允许单一 http/https/socks4/socks5 主机与合法端口，
 * 拦截空格、分号（防止注入 Electron PAC proxyRules 多指令）、凭据段及任意路径/查询串
 */
export function sanitizeProxyUrl(raw: unknown): string {
  if (typeof raw !== 'string') return '';
  const trimmed = raw.trim();
  if (!trimmed || trimmed.length > 256) return '';
  if (/[\s;,@'"\\]/.test(trimmed) || /[\x00-\x1f\x7f]/.test(trimmed)) return '';
  const m = trimmed.match(/^(https?|socks5h?|socks4a?):\/\/(\[[0-9a-fA-F:]+\]|[A-Za-z0-9.-]+)(?::(\d{1,5}))?\/?$/i);
  if (!m) return '';
  if (m[3]) {
    const port = Number(m[3]);
    if (!Number.isInteger(port) || port < 1 || port > 65535) return '';
  }
  try {
    const parsed = new URL(trimmed);
    if (parsed.username || parsed.password || parsed.search || parsed.hash) return '';
    if (parsed.pathname && parsed.pathname !== '/') return '';
  } catch {
    return '';
  }
  return trimmed.replace(/\/$/, '');
}

function clampNumber(val: unknown, min: number, max: number, fallback: number): number {
  const num = Number(val);
  if (!Number.isFinite(num)) return fallback;
  return Math.min(max, Math.max(min, num));
}

export interface SecretCipher {
  encrypt: (plainText: string) => string;
  decrypt: (cipherText: string) => string;
}

const ENC_PREFIX_LOCAL = 'enc:v1:';

/**
 * 默认本机 AES-256-GCM 密钥加密器（独立 Web 模式或系统钥匙串不可用时兜底，密钥以 0o600 单独存放）
 */
function createLocalFileCipher(dataDir: string): SecretCipher {
  const keyPath = path.join(dataDir, '.secret.key');
  let key: Buffer;
  try {
    if (fs.existsSync(keyPath)) {
      const raw = fs.readFileSync(keyPath);
      if (raw.length === 32) {
        key = raw;
      } else {
        key = crypto.randomBytes(32);
        fs.writeFileSync(keyPath, key, { mode: 0o600 });
      }
    } else {
      key = crypto.randomBytes(32);
      fs.writeFileSync(keyPath, key, { mode: 0o600 });
    }
    try {
      fs.chmodSync(keyPath, 0o600);
    } catch {
      // Windows 下 chmod 兼容性忽略
    }
  } catch {
    key = crypto.randomBytes(32);
  }

  return {
    encrypt: (plainText: string): string => {
      if (!plainText) return '';
      const iv = crypto.randomBytes(12);
      const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
      const encrypted = Buffer.concat([cipher.update(plainText, 'utf-8'), cipher.final()]);
      const tag = cipher.getAuthTag();
      return `${ENC_PREFIX_LOCAL}${iv.toString('base64')}.${tag.toString('base64')}.${encrypted.toString('base64')}`;
    },
    decrypt: (cipherText: string): string => {
      if (!cipherText) return '';
      if (!cipherText.startsWith(ENC_PREFIX_LOCAL)) return cipherText;
      const parts = cipherText.slice(ENC_PREFIX_LOCAL.length).split('.');
      if (parts.length !== 3) return '';
      try {
        const iv = Buffer.from(parts[0], 'base64');
        const tag = Buffer.from(parts[1], 'base64');
        const data = Buffer.from(parts[2], 'base64');
        const decipher = crypto.createDecipheriv('aes-256-gcm', key, iv);
        decipher.setAuthTag(tag);
        return Buffer.concat([decipher.update(data), decipher.final()]).toString('utf-8');
      } catch {
        return '';
      }
    },
  };
}

function resolveDefaultDataDir(): string {
  if (process.env.LAOTOU_DATA_DIR) {
    return process.env.LAOTOU_DATA_DIR;
  }
  const home = os.homedir();
  if (process.platform === 'darwin') {
    return path.join(home, 'Library', 'Application Support', 'laotou-monitor');
  }
  if (process.platform === 'win32') {
    return path.join(process.env.APPDATA || home, 'laotou-monitor');
  }
  return path.join(home, '.config', 'laotou-monitor');
}

function sanitizeFreeRects(raw: unknown): Record<string, FreeRect> {
  const out: Record<string, FreeRect> = {};
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return out;
  for (const [k, v] of Object.entries(raw as Record<string, any>)) {
    if (!k || k.length > 80 || FORBIDDEN_PROTO_KEYS.has(k)) continue;
    if (!v || typeof v !== 'object') continue;
    out[k] = {
      x: clampNumber(v.x, -4000, 16000, 24),
      y: clampNumber(v.y, -4000, 16000, 24),
      width: clampNumber(v.width, 160, 8000, 540),
      height: clampNumber(v.height, 120, 8000, 320),
      zIndex: Math.round(clampNumber(v.zIndex, 1, 500, 1)),
    };
  }
  return out;
}

function sanitizeCookieField(raw: unknown): string {
  if (typeof raw !== 'string') return '';
  const trimmed = raw.trim();
  if (trimmed.startsWith('enc:')) return trimmed;
  return sanitizeCookieHeader(trimmed);
}

function mergeConfig(raw: Partial<AppConfig> | null | undefined): AppConfig {
  const input = raw && typeof raw === 'object' ? raw : {};
  const rawSettings: Partial<AppSettings> =
    input.settings && typeof input.settings === 'object' ? input.settings : {};

  const proxyMode: ProxyMode = VALID_PROXY_MODES.has(rawSettings.proxyMode as ProxyMode)
    ? (rawSettings.proxyMode as ProxyMode)
    : DEFAULT_SETTINGS.proxyMode;
  const proxyUrl = sanitizeProxyUrl(rawSettings.proxyUrl);

  const settings: AppSettings = {
    proxyMode,
    proxyUrl,
    pollIntervalSec: Math.round(
      clampNumber(rawSettings.pollIntervalSec, 20, 300, DEFAULT_SETTINGS.pollIntervalSec)
    ),
    enableNotifications:
      typeof rawSettings.enableNotifications === 'boolean'
        ? rawSettings.enableNotifications
        : DEFAULT_SETTINGS.enableNotifications,
    adBlockEnabled:
      typeof rawSettings.adBlockEnabled === 'boolean'
        ? rawSettings.adBlockEnabled
        : DEFAULT_SETTINGS.adBlockEnabled,
    subScreenLowQuality:
      typeof rawSettings.subScreenLowQuality === 'boolean'
        ? rawSettings.subScreenLowQuality
        : DEFAULT_SETTINGS.subScreenLowQuality,
    danmakuEnabled:
      typeof rawSettings.danmakuEnabled === 'boolean'
        ? rawSettings.danmakuEnabled
        : DEFAULT_SETTINGS.danmakuEnabled,
    danmakuOpacity: Number(
      clampNumber(rawSettings.danmakuOpacity, 0.2, 1, DEFAULT_SETTINGS.danmakuOpacity).toFixed(2)
    ),
    danmakuFontSize: Math.round(
      clampNumber(rawSettings.danmakuFontSize, 12, 28, DEFAULT_SETTINGS.danmakuFontSize)
    ),
    danmakuArea: VALID_DANMAKU_AREAS.has(rawSettings.danmakuArea as DanmakuArea)
      ? (rawSettings.danmakuArea as DanmakuArea)
      : DEFAULT_SETTINGS.danmakuArea,
    danmakuPureMode:
      typeof rawSettings.danmakuPureMode === 'boolean'
        ? rawSettings.danmakuPureMode
        : DEFAULT_SETTINGS.danmakuPureMode,
    defaultQuality: VALID_QUALITIES.has(rawSettings.defaultQuality as AppSettings['defaultQuality'])
      ? (rawSettings.defaultQuality as AppSettings['defaultQuality'])
      : DEFAULT_SETTINGS.defaultQuality,
    cookies: {
      bilibili: sanitizeCookieField(rawSettings.cookies?.bilibili),
      douyu: sanitizeCookieField(rawSettings.cookies?.douyu),
      huya: sanitizeCookieField(rawSettings.cookies?.huya),
    },
  };

  const rawSession: Partial<ActiveSession> =
    input.activeSession && typeof input.activeSession === 'object' ? input.activeSession : {};

  const activeSession: ActiveSession = {
    mode: rawSession.mode === 'free' ? 'free' : 'grid',
    gridPreset: VALID_GRID_PRESETS.has(rawSession.gridPreset as GridPreset)
      ? (rawSession.gridPreset as GridPreset)
      : DEFAULT_ACTIVE_SESSION.gridPreset,
    watchedIds: Array.isArray(rawSession.watchedIds)
      ? rawSession.watchedIds
          .filter((id): id is string => typeof id === 'string' && id.length > 0 && id.length <= 80)
          .slice(0, 24)
      : [],
    freeRects: sanitizeFreeRects(rawSession.freeRects),
    soloStreamerId:
      typeof rawSession.soloStreamerId === 'string' && rawSession.soloStreamerId.length <= 80
        ? rawSession.soloStreamerId
        : null,
    audioMode: rawSession.audioMode === 'mix' ? 'mix' : 'solo',
    unmutedStreamerIds: Array.isArray(rawSession.unmutedStreamerIds)
      ? rawSession.unmutedStreamerIds
          .filter((id): id is string => typeof id === 'string' && id.length > 0 && id.length <= 80)
          .slice(0, 24)
      : [],
    globalMuted: Boolean(rawSession.globalMuted),
    volume: Number(clampNumber(rawSession.volume, 0, 1, DEFAULT_ACTIVE_SESSION.volume).toFixed(2)),
  };

  const groups: StreamerGroup[] =
    Array.isArray(input.groups) && input.groups.length > 0
      ? input.groups
          .filter(
            (g): g is StreamerGroup =>
              Boolean(g && typeof g.id === 'string' && typeof g.name === 'string' && g.name.trim())
          )
          .slice(0, 50)
          .map((g, idx) => {
            const rawParent =
              typeof g.parentId === 'string' ? g.parentId.trim().slice(0, 80) : '';
            const rawColor =
              typeof g.color === 'string' && /^#[0-9a-fA-F]{6}$/.test(g.color.trim())
                ? g.color.trim().toUpperCase()
                : '';
            const item: StreamerGroup = {
              id: g.id.slice(0, 80),
              name: g.name.trim().slice(0, 40),
              order: Number.isFinite(Number(g.order)) ? Number(g.order) : idx,
            };
            if (rawParent && item.id !== 'default' && rawParent !== item.id) {
              item.parentId = rawParent;
            }
            if (rawColor) {
              item.color = rawColor;
            }
            return item;
          })
      : structuredClone(DEFAULT_GROUPS);
  if (!groups.some((g) => g.id === 'default')) {
    groups.unshift({ id: 'default', name: '常用老头', order: 0 });
  }
  const groupById = new Map(groups.map((g) => [g.id, g]));
  const rawChildIds = new Set(groups.filter((g) => Boolean(g.parentId)).map((g) => g.id));
  for (const g of groups) {
    if (!g.parentId) continue;
    const parent = groupById.get(g.parentId);
    if (g.id === 'default' || g.parentId === g.id || !parent || rawChildIds.has(parent.id)) {
      delete g.parentId;
    }
  }

  const streamers: Streamer[] = Array.isArray(input.streamers)
    ? input.streamers
        .filter(
          (s): s is Streamer =>
            Boolean(
              s &&
                typeof s.id === 'string' &&
                VALID_PLATFORMS.has(s.platform) &&
                isValidRoomId(s.roomId) &&
                typeof s.url === 'string' &&
                isSafeRemoteHttpUrl(s.url)
            )
        )
        .slice(0, 500)
    : [];

  const layoutPresets: LayoutPreset[] = Array.isArray(input.layoutPresets)
    ? input.layoutPresets
        .filter((p): p is LayoutPreset => Boolean(p && typeof p.id === 'string' && typeof p.name === 'string'))
        .slice(0, 50)
        .map((p) => ({
          id: p.id.slice(0, 80),
          name: p.name.trim().slice(0, 50) || '未命名预设',
          mode: p.mode === 'free' ? 'free' : 'grid',
          gridPreset: VALID_GRID_PRESETS.has(p.gridPreset) ? p.gridPreset : 'auto',
          streamerIds: Array.isArray(p.streamerIds)
            ? p.streamerIds.filter((id): id is string => typeof id === 'string').slice(0, 24)
            : [],
          freeRects: sanitizeFreeRects(p.freeRects),
          createdAt: Number.isFinite(Number(p.createdAt)) ? Number(p.createdAt) : Date.now(),
        }))
    : [];

  return {
    version: 1,
    groups,
    streamers,
    layoutPresets,
    settings,
    activeSession,
  };
}

export function maskCookies(cookies: AppSettings['cookies']): AppSettings['cookies'] {
  return {
    bilibili: cookies.bilibili?.trim() ? COOKIE_MASK : '',
    douyu: cookies.douyu?.trim() ? COOKIE_MASK : '',
    huya: cookies.huya?.trim() ? COOKIE_MASK : '',
  };
}

export class ConfigStore {
  private filePath: string;
  private cipher: SecretCipher;
  private data: AppConfig;
  private listeners = new Set<(config: AppConfig) => void>();

  constructor(dataDir?: string, customCipher?: SecretCipher) {
    const dir = dataDir || resolveDefaultDataDir();
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    try {
      fs.chmodSync(dir, 0o700);
    } catch {
      // Windows 忽略
    }
    this.filePath = path.join(dir, 'config.json');
    this.cipher = customCipher || createLocalFileCipher(dir);
    this.data = this.load();
  }

  getFilePath(): string {
    return this.filePath;
  }

  private decryptCookiesInConfig(cfg: AppConfig): { config: AppConfig; hadPlaintextCookie: boolean } {
    let hadPlaintextCookie = false;
    const next = structuredClone(cfg);
    for (const k of ['bilibili', 'douyu', 'huya'] as const) {
      const val = next.settings.cookies[k] || '';
      if (!val) continue;
      if (val.startsWith('enc:')) {
        next.settings.cookies[k] = sanitizeCookieHeader(this.cipher.decrypt(val));
      } else {
        // 旧版明文 Cookie 首次加载时自动升级为密文落盘
        next.settings.cookies[k] = sanitizeCookieHeader(val);
        hadPlaintextCookie = true;
      }
    }
    return { config: next, hadPlaintextCookie };
  }

  private encryptCookiesForDisk(cfg: AppConfig): AppConfig {
    const diskCopy = structuredClone(cfg);
    for (const k of ['bilibili', 'douyu', 'huya'] as const) {
      const plain = diskCopy.settings.cookies[k]?.trim() || '';
      diskCopy.settings.cookies[k] = plain ? this.cipher.encrypt(plain) : '';
    }
    return diskCopy;
  }

  private load(): AppConfig {
    try {
      if (!fs.existsSync(this.filePath)) {
        const initial = structuredClone(DEFAULT_CONFIG);
        this.atomicWrite(initial);
        return initial;
      }
      const text = fs.readFileSync(this.filePath, 'utf-8');
      const merged = mergeConfig(JSON.parse(text));
      const { config, hadPlaintextCookie } = this.decryptCookiesInConfig(merged);
      if (hadPlaintextCookie) {
        this.atomicWrite(config);
      } else {
        try {
          fs.chmodSync(this.filePath, 0o600);
        } catch {
          // Windows 忽略
        }
      }
      return config;
    } catch {
      return structuredClone(DEFAULT_CONFIG);
    }
  }

  private atomicWrite(config: AppConfig): void {
    const dir = path.dirname(this.filePath);
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    const encryptedCopy = this.encryptCookiesForDisk(config);
    const tmpPath = `${this.filePath}.${process.pid}.${Date.now()}.tmp`;
    fs.writeFileSync(tmpPath, JSON.stringify(encryptedCopy, null, 2), { encoding: 'utf-8', mode: 0o600 });
    fs.renameSync(tmpPath, this.filePath);
    try {
      fs.chmodSync(this.filePath, 0o600);
    } catch {
      // Windows 忽略
    }
  }

  private emit(): void {
    const snapshot = this.getAll();
    for (const cb of this.listeners) {
      try {
        cb(snapshot);
      } catch {
        // 忽略单个监听器异常
      }
    }
  }

  onChange(cb: (config: AppConfig) => void): () => void {
    this.listeners.add(cb);
    return () => this.listeners.delete(cb);
  }

  /**
   * 后端内部读取完整配置（含解密后的真实 Cookie，仅用于服务端向四平台发请求）
   */
  getAll(): AppConfig {
    return structuredClone(this.data);
  }

  /**
   * 返回给前端 UI 或导出分享的安全脱敏配置
   */
  getPublicConfig(options: { stripCookies?: boolean } = {}): AppConfig {
    const copy = structuredClone(this.data);
    if (options.stripCookies) {
      copy.settings.cookies = { bilibili: '', douyu: '', huya: '' };
    } else {
      copy.settings.cookies = maskCookies(copy.settings.cookies);
    }
    return copy;
  }

  getSettings(): AppSettings {
    return structuredClone(this.data.settings);
  }

  getPublicSettings(): AppSettings {
    const s = structuredClone(this.data.settings);
    s.cookies = maskCookies(s.cookies);
    return s;
  }

  getStreamers(): Streamer[] {
    return structuredClone(this.data.streamers);
  }

  getStreamerById(id: string): Streamer | undefined {
    const found = this.data.streamers.find((s) => s.id === id);
    return found ? structuredClone(found) : undefined;
  }

  update(mutator: (draft: AppConfig) => void): AppConfig {
    const draft = structuredClone(this.data);
    mutator(draft);
    this.data = mergeConfig(draft);
    this.atomicWrite(this.data);
    this.emit();
    return this.getAll();
  }

  replaceAll(incoming: Partial<AppConfig>, mergeMode: 'replace' | 'merge' = 'replace'): AppConfig {
    // 导入文件若带掩码 '********' 或未包含有效明文，不应覆盖本地已有 Cookie
    const sanitizeIncomingCookies = (incCookies?: Partial<AppSettings['cookies']>) => {
      const current = this.data.settings.cookies;
      const result = { ...current };
      if (!incCookies) return result;
      for (const k of ['bilibili', 'douyu', 'huya'] as const) {
        const val = incCookies[k];
        if (typeof val === 'string' && val !== COOKIE_MASK && !val.startsWith('enc:')) {
          if (val.trim() || mergeMode === 'replace') {
            // replace 模式下若导入的是脱敏空串，保留本机原有 Cookie 免误删
            if (val.trim()) result[k] = val.trim();
          }
        }
      }
      return result;
    };

    if (mergeMode === 'replace') {
      const preservedCookies = sanitizeIncomingCookies(incoming.settings?.cookies);
      const merged = mergeConfig(incoming);
      merged.settings.cookies = preservedCookies;
      this.data = merged;
      this.atomicWrite(this.data);
      this.emit();
      return this.getAll();
    }

    const draft = structuredClone(this.data);
    if (Array.isArray(incoming.groups)) {
      const existingGroupIds = new Set(draft.groups.map((g) => g.id));
      for (const g of incoming.groups) {
        if (g && g.id && !existingGroupIds.has(g.id)) {
          draft.groups.push(g);
          existingGroupIds.add(g.id);
        }
      }
    }
    if (Array.isArray(incoming.streamers)) {
      const existingKeys = new Set(draft.streamers.map((s) => `${s.platform}:${s.roomId}`));
      for (const s of incoming.streamers) {
        const key = `${s.platform}:${s.roomId}`;
        if (s && s.platform && s.roomId && !existingKeys.has(key)) {
          draft.streamers.push(s);
          existingKeys.add(key);
        }
      }
    }
    if (Array.isArray(incoming.layoutPresets)) {
      const existingIds = new Set(draft.layoutPresets.map((p) => p.id));
      for (const p of incoming.layoutPresets) {
        if (p && p.id && !existingIds.has(p.id)) {
          draft.layoutPresets.push(p);
          existingIds.add(p.id);
        }
      }
    }
    if (incoming.settings) {
      // merge 导入模式下保留本机原有代理配置与未覆盖 Cookie，防止导入他人分享的名单 JSON 时劫持本机流量代理
      const localProxyMode = draft.settings.proxyMode;
      const localProxyUrl = draft.settings.proxyUrl;
      draft.settings = {
        ...draft.settings,
        ...incoming.settings,
        proxyMode: localProxyMode,
        proxyUrl: localProxyUrl,
        cookies: sanitizeIncomingCookies(incoming.settings.cookies),
      };
    }
    this.data = mergeConfig(draft);
    this.atomicWrite(this.data);
    this.emit();
    return this.getAll();
  }
}
