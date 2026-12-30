import crypto from 'node:crypto';
import dns from 'node:dns/promises';
import net from 'node:net';
import http from 'node:http';
import https from 'node:https';
import { ProxyAgent } from 'undici';
import { SocksProxyAgent } from 'socks-proxy-agent';
import { HttpsProxyAgent } from 'https-proxy-agent';
import type { AppSettings, Platform } from '../shared/types';

export const DESKTOP_UA =
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

export const MOBILE_UA =
  'Mozilla/5.0 (iPhone; CPU iPhone OS 17_6 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.6 Mobile/15E148 Safari/604.1';

// 进程级随机 HMAC 密钥：仅允许后端自己解析或重写的流地址通过 /api/proxy/stream 反代，杜绝开放代理滥用
const STREAM_PROXY_SECRET = crypto.randomBytes(32);

export function signStreamProxyParams(rawUrl: string, platform: Platform, roomId = ''): string {
  return crypto
    .createHmac('sha256', STREAM_PROXY_SECRET)
    .update(`${platform}|${roomId}|${rawUrl}`)
    .digest('hex');
}

export function verifyStreamProxySignature(
  rawUrl: string,
  platform: Platform,
  roomId: string | undefined,
  sig: string | undefined
): boolean {
  if (!sig || !/^[0-9a-f]{64}$/i.test(sig)) return false;
  const expected = signStreamProxyParams(rawUrl, platform, roomId || '');
  try {
    return crypto.timingSafeEqual(Buffer.from(sig, 'hex'), Buffer.from(expected, 'hex'));
  } catch {
    return false;
  }
}

export function buildStreamProxyPath(rawUrl: string, platform: Platform, roomId?: string): string {
  const sig = signStreamProxyParams(rawUrl, platform, roomId || '');
  const params = new URLSearchParams({ url: rawUrl, platform, sig });
  if (roomId) params.set('roomId', roomId);
  return `/api/proxy/stream?${params.toString()}`;
}

export function getEffectiveProxyUrl(settings?: Pick<AppSettings, 'proxyMode' | 'proxyUrl'>): string | null {
  if (!settings || settings.proxyMode === 'direct') {
    return null;
  }
  if (settings.proxyMode === 'custom') {
    const trimmed = settings.proxyUrl?.trim();
    return trimmed ? trimmed : null;
  }
  const envProxy =
    process.env.HTTPS_PROXY ||
    process.env.https_proxy ||
    process.env.HTTP_PROXY ||
    process.env.http_proxy ||
    process.env.ALL_PROXY ||
    process.env.all_proxy ||
    '';
  return envProxy.trim() || null;
}

export function createNodeProxyAgent(proxyUrl: string): http.Agent | https.Agent | undefined {
  try {
    if (/^socks/i.test(proxyUrl)) {
      return new SocksProxyAgent(proxyUrl);
    }
    return new HttpsProxyAgent(proxyUrl);
  } catch {
    return undefined;
  }
}

// 清洗拼入 Referer 的 roomId，阻断异常控制字符或路径穿越
function sanitizeRoomIdForHeader(roomId?: string): string | undefined {
  if (!roomId) return undefined;
  const clean = roomId.trim();
  if (!/^[A-Za-z0-9@_.-]{1,64}$/.test(clean)) return undefined;
  return clean;
}

export function buildPlatformHeaders(
  platform: Platform,
  settings?: AppSettings,
  roomId?: string,
  extra?: Record<string, string>,
  options: { includeCookie?: boolean } = {}
): Record<string, string> {
  // 默认仅在调用官方业务接口时传 settings 以附带 Cookie；CDN 流反代显式传 includeCookie: false
  const includeCookie = options.includeCookie !== false;
  const safeRoom = sanitizeRoomIdForHeader(roomId);

  const headers: Record<string, string> = {
    'User-Agent': DESKTOP_UA,
    'Accept-Language': 'zh-CN,zh;q=0.9,en;q=0.8',
  };

  if (platform === 'bilibili') {
    headers.Referer = safeRoom ? `https://live.bilibili.com/${safeRoom}` : 'https://live.bilibili.com/';
    headers.Origin = 'https://live.bilibili.com';
    if (includeCookie && settings?.cookies?.bilibili?.trim()) {
      headers.Cookie = settings.cookies.bilibili.trim();
    }
  } else if (platform === 'douyu') {
    headers.Referer = safeRoom ? `https://www.douyu.com/${safeRoom}` : 'https://www.douyu.com/';
    headers.Origin = 'https://www.douyu.com';
    if (includeCookie && settings?.cookies?.douyu?.trim()) {
      headers.Cookie = settings.cookies.douyu.trim();
    }
  } else if (platform === 'huya') {
    headers.Referer = safeRoom ? `https://www.huya.com/${safeRoom}` : 'https://www.huya.com/';
    headers.Origin = 'https://www.huya.com';
    if (includeCookie && settings?.cookies?.huya?.trim()) {
      headers.Cookie = settings.cookies.huya.trim();
    }
  } else if (platform === 'youtube') {
    headers['Accept-Language'] = 'en-US,en;q=0.9';
    headers.Cookie = 'CONSENT=YES+cb.20210328-17-p0.en+FX+999';
  }

  return { ...headers, ...(extra || {}) };
}

export interface ProxyFetchOptions {
  method?: string;
  headers?: Record<string, string>;
  body?: string;
  timeoutMs?: number;
  settings?: AppSettings;
  useProxy?: boolean;
  signal?: AbortSignal;
}

export async function proxyFetch(
  url: string,
  options: ProxyFetchOptions = {}
): Promise<{ status: number; headers: Record<string, string>; text: () => Promise<string>; arrayBuffer: () => Promise<Buffer>; url: string; ok: boolean }> {
  const {
    method = 'GET',
    headers = {},
    body,
    timeoutMs = 12000,
    settings,
    useProxy = false,
    signal,
  } = options;

  const proxyUrl = useProxy ? getEffectiveProxyUrl(settings) : null;

  if (proxyUrl && /^socks/i.test(proxyUrl)) {
    return nodeRequestWithAgent(url, {
      method,
      headers,
      body,
      timeoutMs,
      agent: createNodeProxyAgent(proxyUrl),
      signal,
    });
  }

  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), timeoutMs);
  const onExternalAbort = () => controller.abort();
  if (signal) {
    if (signal.aborted) {
      clearTimeout(timeoutId);
      throw new Error('Request aborted');
    }
    signal.addEventListener('abort', onExternalAbort, { once: true });
  }

  try {
    const fetchOpts: RequestInit & { dispatcher?: unknown } = {
      method,
      headers,
      body,
      redirect: 'follow',
      signal: controller.signal,
    };
    if (proxyUrl) {
      fetchOpts.dispatcher = new ProxyAgent(proxyUrl);
    }
    const resp = await fetch(url, fetchOpts as RequestInit);
    const outHeaders: Record<string, string> = {};
    resp.headers.forEach((v, k) => {
      outHeaders[k.toLowerCase()] = v;
    });
    return {
      status: resp.status,
      ok: resp.ok,
      url: resp.url || url,
      headers: outHeaders,
      text: () => resp.text(),
      arrayBuffer: async () => Buffer.from(await resp.arrayBuffer()),
    };
  } finally {
    clearTimeout(timeoutId);
    if (signal) signal.removeEventListener('abort', onExternalAbort);
  }
}

function nodeRequestWithAgent(
  targetUrl: string,
  opts: {
    method: string;
    headers: Record<string, string>;
    body?: string;
    timeoutMs: number;
    agent?: http.Agent | https.Agent;
    signal?: AbortSignal;
  },
  redirectsLeft = 5
): Promise<{ status: number; headers: Record<string, string>; text: () => Promise<string>; arrayBuffer: () => Promise<Buffer>; url: string; ok: boolean }> {
  return new Promise((resolve, reject) => {
    const parsed = new URL(targetUrl);
    const lib = parsed.protocol === 'https:' ? https : http;
    const req = lib.request(
      parsed,
      {
        method: opts.method,
        headers: opts.headers,
        agent: opts.agent,
        timeout: opts.timeoutMs,
      },
      (res) => {
        const status = res.statusCode || 0;
        if (status >= 300 && status < 400 && res.headers.location && redirectsLeft > 0) {
          const nextUrl = new URL(res.headers.location, targetUrl).toString();
          res.resume();
          nodeRequestWithAgent(nextUrl, opts, redirectsLeft - 1).then(resolve, reject);
          return;
        }
        const chunks: Buffer[] = [];
        res.on('data', (chunk) => chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)));
        res.on('end', () => {
          const buf = Buffer.concat(chunks);
          const outHeaders: Record<string, string> = {};
          for (const [k, v] of Object.entries(res.headers)) {
            if (typeof v === 'string') outHeaders[k.toLowerCase()] = v;
            else if (Array.isArray(v)) outHeaders[k.toLowerCase()] = v.join(', ');
          }
          resolve({
            status,
            ok: status >= 200 && status < 300,
            url: targetUrl,
            headers: outHeaders,
            text: async () => buf.toString('utf-8'),
            arrayBuffer: async () => buf,
          });
        });
        res.on('error', reject);
      }
    );

    const onAbort = () => {
      req.destroy(new Error('Request aborted'));
    };
    if (opts.signal) {
      if (opts.signal.aborted) {
        req.destroy(new Error('Request aborted'));
        return;
      }
      opts.signal.addEventListener('abort', onAbort, { once: true });
    }
    req.on('close', () => {
      if (opts.signal) opts.signal.removeEventListener('abort', onAbort);
    });
    req.on('timeout', () => {
      req.destroy(new Error('Request timeout'));
    });
    req.on('error', reject);
    if (opts.body) {
      req.write(opts.body);
    }
    req.end();
  });
}

/**
 * 判断 IPv4 或 IPv6 地址是否属于回环、内网、链路本地、云元数据或保留地址段
 */
export function isPrivateOrReservedIp(ipRaw: string): boolean {
  const ip = ipRaw.trim().replace(/^\[|\]$/g, '').toLowerCase();
  if (!ip) return true;

  // 处理 IPv4-mapped IPv6（如 ::ffff:127.0.0.1 或 ::ffff:7f00:1）
  if (ip.startsWith('::ffff:')) {
    const tail = ip.slice(7);
    if (net.isIPv4(tail)) {
      return isPrivateOrReservedIp(tail);
    }
    const hexMatch = tail.match(/^([0-9a-f]{1,4}):([0-9a-f]{1,4})$/i);
    if (hexMatch) {
      const hi = parseInt(hexMatch[1], 16);
      const lo = parseInt(hexMatch[2], 16);
      const v4 = `${(hi >> 8) & 0xff}.${hi & 0xff}.${(lo >> 8) & 0xff}.${lo & 0xff}`;
      return isPrivateOrReservedIp(v4);
    }
    return true;
  }

  if (net.isIPv4(ip)) {
    const parts = ip.split('.').map(Number);
    const [a, b] = parts;
    if (a === 0) return true;                          // 0.0.0.0/8 本网络
    if (a === 10) return true;                         // 10.0.0.0/8 私网
    if (a === 127) return true;                        // 127.0.0.0/8 全段回环
    if (a === 169 && b === 254) return true;           // 169.254.0.0/16 链路本地 & 云元数据
    if (a === 172 && b >= 16 && b <= 31) return true;  // 172.16.0.0/12 私网
    if (a === 192 && b === 168) return true;           // 192.168.0.0/16 私网
    if (a === 100 && b >= 64 && b <= 127) return true; // 100.64.0.0/10 CGNAT
    if (a >= 224) return true;                         // 组播与保留段
    return false;
  }

  if (net.isIPv6(ip)) {
    if (ip === '::1' || ip === '::' || ip === '0:0:0:0:0:0:0:1' || ip === '0:0:0:0:0:0:0:0') return true;
    // fc00::/7 (ULA 唯一本地地址: fc.. / fd..)
    if (/^f[cd][0-9a-f]{2}:/i.test(ip)) return true;
    // fe80::/10 (Link-local: fe8. / fe9. / fea. / feb.)
    if (/^fe[89ab][0-9a-f]:/i.test(ip)) return true;
    // ff00::/8 组播
    if (ip.startsWith('ff')) return true;
    return false;
  }

  return true;
}

/**
 * 同步静态校验 URL 是否为合法的公网 HTTP(S) URL
 */
export function isSafeRemoteHttpUrl(rawUrl: string): boolean {
  try {
    const parsed = new URL(rawUrl);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return false;
    if (parsed.username || parsed.password) return false;

    const host = parsed.hostname.toLowerCase().replace(/^\[|\]$/g, '');
    if (
      !host ||
      host === 'localhost' ||
      host.endsWith('.localhost') ||
      host.endsWith('.local') ||
      host.endsWith('.internal')
    ) {
      return false;
    }

    // 拦截纯十进制/十六进制变形 IP 主机名（如 http://2130706433/）
    if (/^\d+$/.test(host) || /^0x[0-9a-f]+$/i.test(host)) {
      return false;
    }

    if (net.isIP(host)) {
      return !isPrivateOrReservedIp(host);
    }

    return true;
  } catch {
    return false;
  }
}

/**
 * 异步深度校验（含 DNS 解析检查，防止 DNS Rebinding 指向 127.0.0.1 或内网）
 */
export async function assertSafeRemoteUrl(rawUrl: string): Promise<void> {
  if (!isSafeRemoteHttpUrl(rawUrl)) {
    throw new Error('Blocked unsafe URL');
  }
  const parsed = new URL(rawUrl);
  const host = parsed.hostname.replace(/^\[|\]$/g, '');
  if (net.isIP(host)) {
    if (isPrivateOrReservedIp(host)) {
      throw new Error('Blocked private IP');
    }
    return;
  }

  const records = await dns.lookup(host, { all: true, verbatim: true });
  if (!records || records.length === 0) {
    throw new Error('DNS lookup returned empty');
  }
  for (const rec of records) {
    if (isPrivateOrReservedIp(rec.address)) {
      throw new Error(`Blocked DNS resolution to private IP (${rec.address})`);
    }
  }
}

export function rewriteM3u8Playlist(content: string, baseUrl: string, platform: Platform, roomId?: string): string {
  const makeProxy = (target: string): string => {
    const abs = new URL(target, baseUrl).toString();
    if (!isSafeRemoteHttpUrl(abs)) {
      throw new Error('Unsafe segment URL in m3u8');
    }
    return buildStreamProxyPath(abs, platform, roomId);
  };

  return content
    .split(/\r?\n/)
    .map((line) => {
      const trimmed = line.trim();
      if (!trimmed) return line;
      if (trimmed.startsWith('#')) {
        return line.replace(/URI="([^"]+)"/g, (_m, uri: string) => {
          try {
            return `URI="${makeProxy(uri)}"`;
          } catch {
            return 'URI=""';
          }
        });
      }
      try {
        return makeProxy(trimmed);
      } catch {
        return '# blocked-unsafe-segment';
      }
    })
    .join('\n');
}
