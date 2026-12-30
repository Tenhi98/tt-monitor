import { Router } from 'express';
import http from 'node:http';
import https from 'node:https';
import net from 'node:net';
import type { Duplex } from 'node:stream';
import { WebSocketServer, WebSocket } from 'ws';
import type { Platform } from '../../shared/types';
import * as proxyModule from '../proxy';
import {
  buildPlatformHeaders,
  getEffectiveProxyUrl,
  isSafeRemoteHttpUrl,
  rewriteM3u8Playlist,
  safeImageFetch,
  verifyStreamProxySignature,
  type ResolvedSafeTarget,
} from '../proxy';
import type { ConfigStore } from '../store';

const VALID_PLATFORMS = new Set<Platform>(['bilibili', 'douyu', 'huya', 'youtube']);

// 允许的图片 MIME 白名单（显式排除 image/svg+xml 与 text/html，彻底阻断同源存储型/反射型 XSS）
const SAFE_IMAGE_MIMES = new Set([
  'image/jpeg',
  'image/jpg',
  'image/png',
  'image/webp',
  'image/gif',
  'image/avif',
  'image/bmp',
  'image/x-icon',
  'image/vnd.microsoft.icon',
]);

const MAX_M3U8_BYTES = 2 * 1024 * 1024;  // 2MB m3u8 上限
const MAX_IMAGE_BYTES = 8 * 1024 * 1024; // 8MB 图片上限
const MAX_CONCURRENT_WS_STREAMS = 24;
const WS_HEARTBEAT_INTERVAL_MS = 30_000;

// 轻量图片内存缓存（最多 120 张，10 分钟过期）
const imageCache = new Map<string, { buf: Buffer; contentType: string; expiresAt: number }>();

interface ValidatedStreamParams {
  rawUrl: string;
  platform: Platform;
  roomId?: string;
}

function parseValidatedStreamParams(
  rawUrlInput: unknown,
  platformInput: unknown,
  roomIdInput: unknown,
  sigInput: unknown
): ValidatedStreamParams | null {
  const rawUrl = String(rawUrlInput || '');
  const platform = String(platformInput || 'bilibili') as Platform;
  const roomId = roomIdInput ? String(roomIdInput) : undefined;
  const sig = sigInput ? String(sigInput) : undefined;

  if (
    !rawUrl ||
    !VALID_PLATFORMS.has(platform) ||
    !isSafeRemoteHttpUrl(rawUrl) ||
    !verifyStreamProxySignature(rawUrl, platform, roomId, sig)
  ) {
    return null;
  }
  return { rawUrl, platform, roomId };
}

function openStreamUpstream(params: {
  initialUrl: string;
  headers: Record<string, string>;
  isAborted: () => boolean;
  setActiveReq: (req: http.ClientRequest | null) => void;
  setConnectTimer: (timer: NodeJS.Timeout | null) => void;
  clearConnectTimer: () => void;
  onBlocked: () => void;
  onInvalidRedirect: () => void;
  onResponse: (
    upstreamRes: http.IncomingMessage,
    upstreamReq: http.ClientRequest,
    targetUrl: string
  ) => void;
  onError: (timedOutBeforeHeaders: boolean) => void;
}): void {
  const follow = async (targetUrl: string, redirectsLeft: number) => {
    let resolved: ResolvedSafeTarget | null = null;
    try {
      resolved = await proxyModule.resolveSafeRemoteTarget(targetUrl);
    } catch {
      try {
        await proxyModule.assertSafeRemoteUrl(targetUrl);
      } catch {
        params.onBlocked();
        return;
      }
    }
    if (params.isAborted()) return;

    const parsed = resolved ? resolved.url : new URL(targetUrl);
    const isHttps = parsed.protocol === 'https:';
    const lib = isHttps ? https : http;
    let connectTimedOut = false;

    const reqOptions: https.RequestOptions = {
      method: 'GET',
      headers: params.headers,
      ...(resolved
        ? {
            lookup: (_hostname, _opts, cb) => {
              cb(null, resolved.address, resolved.family);
            },
            ...(isHttps && !net.isIP(parsed.hostname.replace(/^\[|\]$/g, ''))
              ? { servername: parsed.hostname }
              : {}),
          }
        : {}),
    };

    const upstreamReq = lib.request(
      parsed,
      reqOptions,
      (upstreamRes) => {
        params.clearConnectTimer();
        const status = upstreamRes.statusCode || 502;
        if (status >= 300 && status < 400 && upstreamRes.headers.location && redirectsLeft > 0) {
          upstreamRes.resume();
          let nextUrl: string;
          try {
            nextUrl = new URL(upstreamRes.headers.location, targetUrl).toString();
          } catch {
            params.onInvalidRedirect();
            return;
          }
          void follow(nextUrl, redirectsLeft - 1);
          return;
        }

        upstreamReq.socket?.setKeepAlive(true, 15_000);
        upstreamReq.setNoDelay(true);
        upstreamReq.setTimeout(45_000, () => {
          if (!upstreamReq.destroyed) {
            upstreamReq.destroy();
          }
        });

        params.onResponse(upstreamRes, upstreamReq, targetUrl);
      }
    );

    params.setActiveReq(upstreamReq);
    params.setConnectTimer(
      setTimeout(() => {
        connectTimedOut = true;
        if (!upstreamReq.destroyed) {
          upstreamReq.destroy();
        }
      }, 15_000)
    );

    upstreamReq.on('error', () => {
      params.clearConnectTimer();
      params.onError(connectTimedOut);
    });

    upstreamReq.end();
  };

  void follow(params.initialUrl, 5);
}

export interface StreamWsProxyHandle {
  handleUpgrade: (req: http.IncomingMessage, socket: Duplex, head: Buffer) => void;
  close: () => void;
}

/**
 * WebSocket 二进制直播流反代：避免浏览器对同一本地域名 6 路 HTTP/1.1 并发连接限制，支持 9+ 路并发播放
 */
export function createStreamWsProxy(): StreamWsProxyHandle {
  const wss = new WebSocketServer({
    noServer: true,
    maxPayload: 16 * 1024,
  });
  const aliveMap = new WeakMap<WebSocket, boolean>();

  const heartbeatTimer = setInterval(() => {
    for (const client of wss.clients) {
      if (aliveMap.get(client) === false) {
        try {
          client.terminate();
        } catch {
          // 忽略断开异常
        }
        continue;
      }
      aliveMap.set(client, false);
      if (client.readyState === WebSocket.OPEN) {
        try {
          client.ping();
        } catch {
          // 忽略 ping 异常
        }
      }
    }
  }, WS_HEARTBEAT_INTERVAL_MS);
  heartbeatTimer.unref?.();

  wss.on('connection', (ws, req) => {
    if (wss.clients.size > MAX_CONCURRENT_WS_STREAMS) {
      ws.close(1013, 'Too many concurrent streams');
      return;
    }
    aliveMap.set(ws, true);
    ws.on('pong', () => {
      aliveMap.set(ws, true);
    });

    let parsedParams: ValidatedStreamParams | null = null;
    try {
      const reqUrl = new URL(req.url || '/', 'http://127.0.0.1');
      parsedParams = parseValidatedStreamParams(
        reqUrl.searchParams.get('url'),
        reqUrl.searchParams.get('platform'),
        reqUrl.searchParams.get('roomId'),
        reqUrl.searchParams.get('sig')
      );
    } catch {
      parsedParams = null;
    }

    if (!parsedParams) {
      ws.close(1008, 'Forbidden');
      return;
    }

    const { rawUrl, platform, roomId } = parsedParams;
    const headers = buildPlatformHeaders(platform, undefined, roomId, undefined, { includeCookie: false });

    let abortedByClient = false;
    let activeUpstreamReq: http.ClientRequest | null = null;
    let activeConnectTimer: NodeJS.Timeout | null = null;

    const clearConnectTimer = () => {
      if (activeConnectTimer) {
        clearTimeout(activeConnectTimer);
        activeConnectTimer = null;
      }
    };

    const cleanupUpstream = () => {
      abortedByClient = true;
      clearConnectTimer();
      if (activeUpstreamReq && !activeUpstreamReq.destroyed) {
        activeUpstreamReq.destroy();
      }
    };

    ws.on('close', cleanupUpstream);
    ws.on('error', cleanupUpstream);

    openStreamUpstream({
      initialUrl: rawUrl,
      headers,
      isAborted: () => abortedByClient || ws.readyState !== WebSocket.OPEN,
      setActiveReq: (r) => {
        activeUpstreamReq = r;
      },
      setConnectTimer: (t) => {
        clearConnectTimer();
        activeConnectTimer = t;
      },
      clearConnectTimer,
      onBlocked: () => {
        if (ws.readyState === WebSocket.OPEN) ws.close(1008, 'Blocked unsafe stream host');
      },
      onInvalidRedirect: () => {
        if (ws.readyState === WebSocket.OPEN) ws.close(1011, 'Invalid redirect URL');
      },
      onResponse: (upstreamRes, upstreamReq) => {
        const status = upstreamRes.statusCode || 502;
        if (status < 200 || status >= 300) {
          upstreamRes.resume();
          if (ws.readyState === WebSocket.OPEN) {
            ws.close(1011, `Upstream HTTP ${status}`);
          }
          return;
        }

        let pausedForBackpressure = false;
        let upstreamEnded = false;

        upstreamRes.on('data', (chunk: Buffer | string) => {
          if (abortedByClient || ws.readyState !== WebSocket.OPEN) {
            if (!upstreamReq.destroyed) upstreamReq.destroy();
            return;
          }
          const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
          ws.send(buf, { binary: true }, () => {
            if (pausedForBackpressure && ws.bufferedAmount < 512 * 1024 && !upstreamRes.destroyed) {
              pausedForBackpressure = false;
              upstreamRes.resume();
            }
          });
          if (ws.bufferedAmount > 2 * 1024 * 1024 && !pausedForBackpressure) {
            pausedForBackpressure = true;
            upstreamRes.pause();
          }
        });

        upstreamRes.on('end', () => {
          upstreamEnded = true;
          if (ws.readyState === WebSocket.OPEN) {
            ws.close(1000, 'EOF');
          }
        });

        upstreamRes.on('error', () => {
          if (ws.readyState === WebSocket.OPEN) {
            ws.close(1011, 'Upstream error');
          }
        });

        upstreamRes.on('close', () => {
          if (!upstreamEnded && !abortedByClient && ws.readyState === WebSocket.OPEN) {
            ws.close(1011, 'Upstream closed');
          }
        });
      },
      onError: (timedOutBeforeHeaders) => {
        if (ws.readyState === WebSocket.OPEN) {
          ws.close(1011, timedOutBeforeHeaders ? 'Upstream timeout' : 'Upstream error');
        }
      },
    });
  });

  return {
    handleUpgrade: (req, socket, head) => {
      wss.handleUpgrade(req, socket, head, (ws) => {
        wss.emit('connection', ws, req);
      });
    },
    close: () => {
      clearInterval(heartbeatTimer);
      for (const client of wss.clients) {
        try {
          client.terminate();
        } catch {
          // 忽略关闭异常
        }
      }
      wss.close();
    },
  };
}

export function createProxyRouter(store: ConfigStore): Router {
  const router = Router();

  // 直播流反代：仅放行经后端 HMAC 签名的真实流地址，且绝不向 CDN 发送账号 Cookie
  router.get('/stream', (req, res) => {
    const validated = parseValidatedStreamParams(
      req.query.url,
      req.query.platform,
      req.query.roomId,
      req.query.sig
    );

    if (!validated) {
      res.status(403).send('Forbidden: invalid or unsigned stream proxy URL');
      return;
    }

    const { rawUrl, platform, roomId } = validated;

    // 关键安全边界：CDN 拉流请求显式关闭 includeCookie，避免将用户 SESSDATA 等登录 Cookie 发往第三方 CDN 节点
    const headers = buildPlatformHeaders(platform, undefined, roomId, undefined, { includeCookie: false });
    if (req.headers.range && /^bytes=\d*-\d*$/.test(String(req.headers.range))) {
      headers.Range = String(req.headers.range);
    }

    let abortedByClient = false;
    let activeUpstreamReq: http.ClientRequest | null = null;
    let activeConnectTimer: NodeJS.Timeout | null = null;

    const clearConnectTimer = () => {
      if (activeConnectTimer) {
        clearTimeout(activeConnectTimer);
        activeConnectTimer = null;
      }
    };

    const cleanupUpstream = () => {
      abortedByClient = true;
      clearConnectTimer();
      if (activeUpstreamReq && !activeUpstreamReq.destroyed) {
        activeUpstreamReq.destroy();
      }
    };

    // Node 18+ 下 GET 请求读取完成后 req 会提前触发 close，必须监听 res 侧判断客户端是否真正断开
    res.on('close', () => {
      if (!res.writableEnded) {
        cleanupUpstream();
      }
    });
    res.on('error', () => {
      cleanupUpstream();
    });

    openStreamUpstream({
      initialUrl: rawUrl,
      headers,
      isAborted: () => abortedByClient,
      setActiveReq: (r) => {
        activeUpstreamReq = r;
      },
      setConnectTimer: (t) => {
        clearConnectTimer();
        activeConnectTimer = t;
      },
      clearConnectTimer,
      onBlocked: () => {
        if (!res.headersSent) res.status(403).send('Blocked unsafe stream host');
      },
      onInvalidRedirect: () => {
        if (!res.headersSent) res.status(502).send('Invalid redirect URL');
      },
      onResponse: (upstreamRes, upstreamReq, targetUrl) => {
        const status = upstreamRes.statusCode || 502;
        const parsed = new URL(targetUrl);
        const contentType = String(upstreamRes.headers['content-type'] || '');
        const isM3u8 =
          /mpegurl/i.test(contentType) || /\.m3u8(\?|$)/i.test(parsed.pathname + parsed.search);

        if (isM3u8 && status >= 200 && status < 300) {
          const chunks: Buffer[] = [];
          let totalBytes = 0;
          upstreamRes.on('data', (c) => {
            const buf = Buffer.isBuffer(c) ? c : Buffer.from(c);
            totalBytes += buf.length;
            if (totalBytes > MAX_M3U8_BYTES) {
              upstreamReq.destroy();
              if (!res.headersSent) res.status(413).send('Playlist too large');
              return;
            }
            chunks.push(buf);
          });
          upstreamRes.on('end', () => {
            if (res.writableEnded || totalBytes > MAX_M3U8_BYTES) return;
            const rewritten = rewriteM3u8Playlist(
              Buffer.concat(chunks).toString('utf-8'),
              targetUrl,
              platform,
              roomId
            );
            res.status(200);
            res.setHeader('Content-Type', 'application/vnd.apple.mpegurl; charset=utf-8');
            res.setHeader('X-Content-Type-Options', 'nosniff');
            res.setHeader('Cache-Control', 'no-store');
            res.send(rewritten);
          });
          return;
        }

        res.status(status);
        res.setHeader('Content-Type', contentType || 'video/x-flv');
        res.setHeader('X-Content-Type-Options', 'nosniff');
        res.setHeader('Cache-Control', 'no-store');
        if (upstreamRes.headers['content-length']) {
          res.setHeader('Content-Length', upstreamRes.headers['content-length']);
        }
        upstreamRes.pipe(res);

        upstreamRes.on('error', () => {
          if (!res.writableEnded) res.end();
        });
        upstreamRes.on('close', () => {
          if (!res.writableEnded) res.end();
        });
      },
      onError: (connectTimedOut) => {
        if (!res.headersSent) {
          res.status(connectTimedOut ? 504 : 502).send(
            connectTimedOut ? 'Stream upstream timeout' : 'Stream upstream error'
          );
        } else if (!res.writableEnded) {
          res.end();
        }
      },
    });
  });

  // 头像/封面安全反代：校验 DNS 防 SSRF、无 Cookie 请求、强制位图白名单防同源 XSS
  router.get('/image', async (req, res) => {
    const rawUrl = String(req.query.url || '');
    if (!rawUrl || !isSafeRemoteHttpUrl(rawUrl)) {
      res.status(400).send('Invalid image URL');
      return;
    }

    const sendSafeImage = (buf: Buffer, mime: string) => {
      res.setHeader('Content-Type', mime);
      res.setHeader('X-Content-Type-Options', 'nosniff');
      res.setHeader('Content-Security-Policy', "default-src 'none'; sandbox");
      res.setHeader('Cache-Control', 'private, max-age=600');
      res.send(buf);
    };

    const now = Date.now();
    const cached = imageCache.get(rawUrl);
    if (cached) {
      if (cached.expiresAt > now) {
        sendSafeImage(cached.buf, cached.contentType);
        return;
      }
      imageCache.delete(rawUrl);
    }

    const hostname = new URL(rawUrl).hostname;
    const isYouTube = /(^|\.)((ytimg|ggpht|googleusercontent)\.com)$/i.test(hostname);
    const platform: Platform = /hdslb\.com$/i.test(hostname)
      ? 'bilibili'
      : /douyucdn/i.test(hostname)
        ? 'douyu'
        : /huyaimg|msstatic/i.test(hostname)
          ? 'huya'
          : 'youtube';

    try {
      const headers = buildPlatformHeaders(platform, undefined, undefined, undefined, { includeCookie: false });
      const settings = store.getSettings();
      const useProxy = isYouTube && Boolean(getEffectiveProxyUrl(settings));
      const resp = await safeImageFetch(rawUrl, {
        headers,
        settings,
        useProxy,
        timeoutMs: 8000,
        maxBytes: MAX_IMAGE_BYTES,
      });
      if (!resp.ok) {
        res.status(resp.status).send('Image fetch failed');
        return;
      }

      if (!SAFE_IMAGE_MIMES.has(resp.contentType)) {
        res.status(415).send('Unsupported image content-type');
        return;
      }

      if (imageCache.size >= 120) {
        for (const [k, v] of imageCache.entries()) {
          if (v.expiresAt <= now) imageCache.delete(k);
        }
        if (imageCache.size >= 120) {
          const firstKey = imageCache.keys().next().value;
          if (firstKey) imageCache.delete(firstKey);
        }
      }
      imageCache.set(rawUrl, {
        buf: resp.buffer,
        contentType: resp.contentType,
        expiresAt: now + 600_000,
      });
      sendSafeImage(resp.buffer, resp.contentType);
    } catch (err: any) {
      const msg = String(err?.message || '');
      if (msg.startsWith('Blocked ')) {
        res.status(403).send('Blocked unsafe image host');
        return;
      }
      if (msg === 'Image too large') {
        res.status(413).send('Image too large');
        return;
      }
      res.status(502).send('Image proxy error');
    }
  });

  return router;
}
