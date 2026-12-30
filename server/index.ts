import crypto from 'node:crypto';
import http from 'node:http';
import path from 'node:path';
import fs from 'node:fs';
import express from 'express';
import { ConfigStore, type SecretCipher } from './store';
import { RealtimeHub } from './danmaku/manager';
import { LivePoller } from './poller';
import { createStreamersRouter } from './routes/streamers';
import { createStreamsRouter } from './routes/streams';
import { createConfigRouter } from './routes/config';
import { createProxyRouter, createStreamWsProxy } from './routes/proxyRoute';
import { createInteractRouter } from './routes/interact';

export const SESSION_COOKIE_NAME = 'laotou_session';

export interface StartServerOptions {
  port?: number;
  host?: string;
  dataDir?: string;
  staticDir?: string;
  enablePoller?: boolean;
  authToken?: string;
  cipher?: SecretCipher;
}

export interface RunningServer {
  port: number;
  url: string;
  authToken: string;
  store: ConfigStore;
  hub: RealtimeHub;
  poller: LivePoller;
  close: () => Promise<void>;
}

const LOOPBACK_HOST_RE = /^(127\.0\.0\.1|localhost)(:\d+)?$/i;
const LOOPBACK_ORIGIN_RE = /^http:\/\/(127\.0\.0\.1|localhost)(:\d+)?$/i;

function parseCookies(cookieHeader?: string): Record<string, string> {
  const out: Record<string, string> = {};
  if (!cookieHeader) return out;
  for (const part of cookieHeader.split(';')) {
    const idx = part.indexOf('=');
    if (idx < 0) continue;
    const k = part.slice(0, idx).trim();
    const v = part.slice(idx + 1).trim();
    if (k) out[k] = v;
  }
  return out;
}

function safeTokenEquals(provided: string | undefined, expected: string): boolean {
  if (!provided || provided.length !== expected.length) return false;
  try {
    return crypto.timingSafeEqual(Buffer.from(provided, 'utf-8'), Buffer.from(expected, 'utf-8'));
  } catch {
    return false;
  }
}

export function isTrustedLoopbackRequest(req: http.IncomingMessage): boolean {
  const host = String(req.headers.host || '');
  if (!LOOPBACK_HOST_RE.test(host)) {
    return false;
  }
  const secFetchSite = String(req.headers['sec-fetch-site'] || '').toLowerCase();
  if (secFetchSite === 'cross-site') {
    return false;
  }
  const origin = req.headers.origin;
  if (origin !== undefined && !LOOPBACK_ORIGIN_RE.test(String(origin))) {
    return false;
  }
  return true;
}

export function verifyRequestAuth(req: http.IncomingMessage, authToken: string, allowQueryToken = false): boolean {
  const headerToken = req.headers['x-laotou-token'];
  if (typeof headerToken === 'string' && safeTokenEquals(headerToken.trim(), authToken)) {
    return true;
  }
  const cookies = parseCookies(req.headers.cookie);
  if (safeTokenEquals(cookies[SESSION_COOKIE_NAME], authToken)) {
    return true;
  }
  if (allowQueryToken && req.url) {
    try {
      const parsed = new URL(req.url, 'http://127.0.0.1');
      const qToken = parsed.searchParams.get('token') || undefined;
      if (safeTokenEquals(qToken, authToken)) {
        return true;
      }
    } catch {
      return false;
    }
  }
  return false;
}

export async function startLocalServer(options: StartServerOptions = {}): Promise<RunningServer> {
  const host = options.host || '127.0.0.1';
  const requestedPort = options.port ?? Number(process.env.PORT || 17890);
  const authToken = options.authToken || crypto.randomBytes(32).toString('hex');

  const app = express();
  app.disable('x-powered-by');

  // 第 1 层防护：阻断 DNS Rebinding、跨站浏览器请求 (Sec-Fetch-Site / Origin) 与 CORS 预检，不设置任何通配符 CORS 头
  app.use((req, res, next) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('X-Frame-Options', 'DENY');
    res.setHeader('Referrer-Policy', 'strict-origin');

    if (!isTrustedLoopbackRequest(req)) {
      res.status(403).json({ error: 'Forbidden: untrusted origin or host' });
      return;
    }
    if (req.method === 'OPTIONS') {
      res.status(403).end();
      return;
    }
    next();
  });

  app.use(express.json({ limit: '2mb' }));

  const issueSessionCookie = (res: express.Response) => {
    res.setHeader(
      'Set-Cookie',
      `${SESSION_COOKIE_NAME}=${authToken}; HttpOnly; SameSite=Strict; Path=/`
    );
  };

  // 同源会话握手端点（仅下发 HttpOnly + SameSite=Strict Cookie，绝不在响应体回显 Token）
  app.get('/api/auth/session', (_req, res) => {
    issueSessionCookie(res);
    res.setHeader('Cache-Control', 'no-store');
    res.json({ ok: true });
  });

  app.get('/api/health', (_req, res) => {
    res.json({ ok: true, time: Date.now() });
  });

  // 第 2 层防护：所有业务与反代接口强制校验进程级随机 Token（Header 或 SameSite=Strict Cookie）
  app.use('/api', (req, res, next) => {
    if (!verifyRequestAuth(req, authToken, false)) {
      res.status(401).json({ error: 'Unauthorized' });
      return;
    }
    next();
  });

  const store = new ConfigStore(options.dataDir, options.cipher);
  const server = http.createServer(app);
  // 禁用 Node HTTP 默认请求/连接超时，保障长连接直播流不因 5 分钟默认上限被截断
  server.requestTimeout = 0;
  server.setTimeout(0);
  const hub = new RealtimeHub(store);
  const streamWsProxy = createStreamWsProxy();

  server.on('upgrade', (req, socket, head) => {
    socket.on('error', () => {});
    let pathname = '';
    try {
      pathname = new URL(req.url || '/', 'http://127.0.0.1').pathname;
    } catch {
      socket.write('HTTP/1.1 400 Bad Request\r\nConnection: close\r\n\r\n');
      socket.destroy();
      return;
    }

    if (pathname !== '/ws' && pathname !== '/ws/stream') {
      socket.write('HTTP/1.1 404 Not Found\r\nConnection: close\r\n\r\n');
      socket.destroy();
      return;
    }

    if (!isTrustedLoopbackRequest(req)) {
      socket.write('HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n');
      socket.destroy();
      return;
    }

    if (!verifyRequestAuth(req, authToken, true)) {
      socket.write('HTTP/1.1 401 Unauthorized\r\nConnection: close\r\n\r\n');
      socket.destroy();
      return;
    }

    if (pathname === '/ws') {
      hub.handleUpgrade(req, socket, head);
    } else {
      streamWsProxy.handleUpgrade(req, socket, head);
    }
  });

  const poller = new LivePoller(store, hub);

  app.use('/api/streamers', createStreamersRouter(store, poller));
  app.use('/api/stream', createStreamsRouter(store));
  app.use('/api/config', createConfigRouter(store));
  app.use('/api/proxy', createProxyRouter(store));
  app.use('/api/interact', createInteractRouter(store, hub));

  const candidates = [
    options.staticDir,
    path.resolve(__dirname, '../../dist'),
    path.resolve(process.cwd(), 'dist'),
  ].filter((p): p is string => Boolean(p));

  const staticDir = candidates.find((dir) => fs.existsSync(path.join(dir, 'index.html')));
  if (staticDir) {
    // 访问主页面时种下 SameSite=Strict 会话 Cookie 并附带 CSP 头，保障图片/视频/Worker 同源请求无缝鉴权
    const cspValue = [
      "default-src 'self'",
      "script-src 'self' https://www.youtube.com https://s.ytimg.com",
      "style-src 'self' 'unsafe-inline'",
      "img-src 'self' data: blob: https://i.ytimg.com",
      "media-src 'self' blob:",
      "worker-src 'self' blob:",
      "connect-src 'self' ws://127.0.0.1:* ws://localhost:* http://127.0.0.1:* http://localhost:*",
      "frame-src https://www.youtube-nocookie.com https://www.youtube.com",
      "frame-ancestors 'none'",
      "object-src 'none'",
      "base-uri 'self'",
    ].join('; ');

    app.get('/', (_req, res) => {
      issueSessionCookie(res);
      res.setHeader('Content-Security-Policy', cspValue);
      res.sendFile(path.join(staticDir, 'index.html'));
    });

    app.use(express.static(staticDir));

    app.get('*', (req, res) => {
      if (req.path.startsWith('/api/') || req.path.startsWith('/ws')) {
        res.status(404).json({ error: 'Not found' });
        return;
      }
      issueSessionCookie(res);
      res.setHeader('Content-Security-Policy', cspValue);
      res.sendFile(path.join(staticDir, 'index.html'));
    });
  }

  const actualPort = await new Promise<number>((resolve, reject) => {
    const onError = (err: NodeJS.ErrnoException) => {
      if (err.code === 'EADDRINUSE' && requestedPort !== 0) {
        server.listen(0, host);
      } else {
        reject(err);
      }
    };
    server.once('error', onError);
    server.listen(requestedPort, host, () => {
      server.removeListener('error', onError);
      const addr = server.address();
      if (addr && typeof addr === 'object') {
        resolve(addr.port);
      } else {
        reject(new Error('Failed to bind server port'));
      }
    });
  });

  if (options.enablePoller !== false) {
    poller.start();
  }

  return {
    port: actualPort,
    url: `http://${host}:${actualPort}`,
    authToken,
    store,
    hub,
    poller,
    close: async () => {
      poller.stop();
      streamWsProxy.close();
      hub.close();
      await new Promise<void>((resolve) => {
        server.close(() => resolve());
        server.closeAllConnections?.();
      });
    },
  };
}

if (require.main === module) {
  startLocalServer()
    .then((srv) => {
      console.log(`[老头监控器] 本地服务已启动: ${srv.url}`);
    })
    .catch((err) => {
      console.error('[老头监控器] 启动失败:', err);
      process.exit(1);
    });
}
