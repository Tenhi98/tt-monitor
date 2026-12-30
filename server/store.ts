import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import {
  AppConfig,
  AppSettings,
  ActiveSession,
  DEFAULT_CONFIG,
  DEFAULT_GROUPS,
  DEFAULT_SETTINGS,
  DEFAULT_ACTIVE_SESSION,
  LayoutPreset,
  Streamer,
  StreamerGroup,
} from '../shared/types';

export const COOKIE_MASK = '********';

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

function mergeConfig(raw: Partial<AppConfig> | null | undefined): AppConfig {
  const input = raw && typeof raw === 'object' ? raw : {};
  const settings: AppSettings = {
    ...DEFAULT_SETTINGS,
    ...(input.settings || {}),
    cookies: {
      ...DEFAULT_SETTINGS.cookies,
      ...(input.settings?.cookies || {}),
    },
  };
  const activeSession: ActiveSession = {
    ...DEFAULT_ACTIVE_SESSION,
    ...(input.activeSession || {}),
    watchedIds: Array.isArray(input.activeSession?.watchedIds)
      ? input.activeSession!.watchedIds.filter((id): id is string => typeof id === 'string')
      : [],
    freeRects: input.activeSession?.freeRects && typeof input.activeSession.freeRects === 'object'
      ? input.activeSession.freeRects
      : {},
  };
  const groups: StreamerGroup[] = Array.isArray(input.groups) && input.groups.length > 0
    ? input.groups
    : structuredClone(DEFAULT_GROUPS);
  const streamers: Streamer[] = Array.isArray(input.streamers) ? input.streamers : [];
  const layoutPresets: LayoutPreset[] = Array.isArray(input.layoutPresets) ? input.layoutPresets : [];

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
        next.settings.cookies[k] = this.cipher.decrypt(val);
      } else {
        // 旧版明文 Cookie 首次加载时自动升级为密文落盘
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
      draft.settings = {
        ...draft.settings,
        ...incoming.settings,
        cookies: sanitizeIncomingCookies(incoming.settings.cookies),
      };
    }
    this.data = mergeConfig(draft);
    this.atomicWrite(this.data);
    this.emit();
    return this.getAll();
  }
}
