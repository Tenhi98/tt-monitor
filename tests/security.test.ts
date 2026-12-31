import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import WebSocket from 'ws';
import { afterEach, describe, expect, it } from 'vitest';
import { startLocalServer, type RunningServer } from '../server/index';
import { COOKIE_MASK, sanitizeCookieHeader, sanitizeProxyUrl } from '../server/store';
import {
  buildPlatformHeaders,
  buildStreamProxyPath,
  createPinnedLookup,
  isPrivateOrReservedIp,
  isSafeRemoteHttpUrl,
  isValidRoomId,
  safeImageFetch,
} from '../server/proxy';
import { runDouyuSignJsIsolated } from '../server/extractors/douyu';
import { decodeBilibiliPackets } from '../server/danmaku/bilibiliDanmaku';

const activeServers: RunningServer[] = [];
const tmpDirs: string[] = [];

async function bootTestServer(): Promise<RunningServer> {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'laotou-sec-test-'));
  tmpDirs.push(dir);
  const srv = await startLocalServer({ port: 0, dataDir: dir, enablePoller: false });
  activeServers.push(srv);
  return srv;
}

afterEach(async () => {
  while (activeServers.length > 0) {
    const srv = activeServers.pop()!;
    await srv.close();
  }
  while (tmpDirs.length > 0) {
    const dir = tmpDirs.pop()!;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

describe('Security Hardening Suite', () => {
  it('阻断未授权请求、跨站 Origin、Sec-Fetch-Site、DNS Rebinding 与未授权 WebSocket', async () => {
    const srv = await bootTestServer();

    // 1. 无 Token 请求业务 API 应返回 401，且无通配符 CORS 头
    const unauth = await fetch(`${srv.url}/api/config`);
    expect(unauth.status).toBe(401);
    expect(unauth.headers.get('access-control-allow-origin')).toBeNull();

    // 2. 即使携带合法 Token，外部恶意网页 Origin 也必须被 403 拦截
    const evilOrigin = await fetch(`${srv.url}/api/config`, {
      headers: {
        'X-Laotou-Token': srv.authToken,
        Origin: 'https://evil.example.com',
      },
    });
    expect(evilOrigin.status).toBe(403);

    // 3. 浏览器跨站 Sec-Fetch-Site: cross-site 请求必须被 403 拦截
    const crossSite = await fetch(`${srv.url}/api/auth/session`, {
      headers: {
        'Sec-Fetch-Site': 'cross-site',
      },
    });
    expect(crossSite.status).toBe(403);

    // 4. CORS 预检 OPTIONS 必须被拒绝
    const preflight = await fetch(`${srv.url}/api/config/settings`, {
      method: 'OPTIONS',
      headers: { Origin: 'https://evil.example.com' },
    });
    expect(preflight.status).toBe(403);

    // 5. 合法 Token 可正常读取
    const okResp = await fetch(`${srv.url}/api/config`, {
      headers: { 'X-Laotou-Token': srv.authToken },
    });
    expect(okResp.status).toBe(200);

    // 6. 同源握手种下的 HttpOnly + SameSite=Strict Cookie 可正常鉴权，且响应体不回显 Token
    const bootResp = await fetch(`${srv.url}/api/auth/session`);
    expect(bootResp.status).toBe(200);
    const bootBody = await bootResp.json();
    expect(JSON.stringify(bootBody)).not.toContain(srv.authToken);
    const setCookie = bootResp.headers.get('set-cookie') || '';
    expect(setCookie).toContain('HttpOnly');
    expect(setCookie).toContain('SameSite=Strict');
    const cookiePair = setCookie.split(';')[0];
    const cookieAuthResp = await fetch(`${srv.url}/api/config`, {
      headers: { Cookie: cookiePair },
    });
    expect(cookieAuthResp.status).toBe(200);

    // 7. 未授权或外部 Origin 的 WebSocket 升级必须被拒绝
    await expect(
      new Promise<void>((resolve, reject) => {
        const ws = new WebSocket(`ws://127.0.0.1:${srv.port}/ws`);
        ws.on('open', () => {
          ws.close();
          resolve();
        });
        ws.on('error', reject);
      })
    ).rejects.toThrow();

    await expect(
      new Promise<void>((resolve, reject) => {
        const ws = new WebSocket(`ws://127.0.0.1:${srv.port}/ws?token=${srv.authToken}`, {
          headers: { Origin: 'https://evil.example.com' },
        });
        ws.on('open', () => {
          ws.close();
          resolve();
        });
        ws.on('error', reject);
      })
    ).rejects.toThrow();

    // 合法同源 + Token 的 WebSocket 可正常连接
    await new Promise<void>((resolve, reject) => {
      const ws = new WebSocket(`ws://127.0.0.1:${srv.port}/ws?token=${srv.authToken}`, {
        headers: { Origin: srv.url },
      });
      ws.on('open', () => {
        ws.close();
        resolve();
      });
      ws.on('error', reject);
    });
  });

  it('Cookie 落盘加密、文件权限 0600、API 掩码脱敏且导出默认剔除凭证', async () => {
    const srv = await bootTestServer();
    const secretCookie = 'SESSDATA=ultra_secret_sessdata_value_987654; buvid3=abc';

    const saveResp = await fetch(`${srv.url}/api/config/settings`, {
      method: 'PUT',
      headers: {
        'Content-Type': 'application/json',
        'X-Laotou-Token': srv.authToken,
      },
      body: JSON.stringify({
        cookies: { bilibili: secretCookie, douyu: '', huya: '' },
      }),
    });
    expect(saveResp.status).toBe(200);
    const saveJson = (await saveResp.json()) as any;
    expect(saveJson.settings.cookies.bilibili).toBe(COOKIE_MASK);

    // 检查磁盘文件既无明文，权限也为 0600
    const filePath = srv.store.getFilePath();
    const rawDisk = fs.readFileSync(filePath, 'utf-8');
    expect(rawDisk).not.toContain('ultra_secret_sessdata_value_987654');
    expect(rawDisk).toContain('enc:v1:');
    if (process.platform !== 'win32') {
      const mode = fs.statSync(filePath).mode & 0o777;
      expect(mode).toBe(0o600);
    }

    // 服务端内部仍可正确解密供拉流接口使用
    expect(srv.store.getSettings().cookies.bilibili).toBe(secretCookie);

    // 前端提交未修改的掩码 ******** 时不应覆盖真实 Cookie
    await fetch(`${srv.url}/api/config/settings`, {
      method: 'PUT',
      headers: {
        'Content-Type': 'application/json',
        'X-Laotou-Token': srv.authToken,
      },
      body: JSON.stringify({
        pollIntervalSec: 60,
        cookies: { bilibili: COOKIE_MASK, douyu: '', huya: '' },
      }),
    });
    expect(srv.store.getSettings().cookies.bilibili).toBe(secretCookie);

    // 导出配置默认彻底清空 cookies
    const exportResp = await fetch(`${srv.url}/api/config/export`, {
      headers: { 'X-Laotou-Token': srv.authToken },
    });
    const exportJson = (await exportResp.json()) as any;
    expect(exportJson.settings.cookies.bilibili).toBe('');
    expect(JSON.stringify(exportJson)).not.toContain('ultra_secret_sessdata_value_987654');
  });

  it('SSRF 全网段拦截、未签名流反代拒绝与 CDN Cookie 隔离', async () => {
    expect(isPrivateOrReservedIp('127.0.0.2')).toBe(true);
    expect(isPrivateOrReservedIp('169.254.169.254')).toBe(true);
    expect(isPrivateOrReservedIp('100.64.1.1')).toBe(true);
    expect(isPrivateOrReservedIp('0.0.0.0')).toBe(true);
    expect(isPrivateOrReservedIp('::1')).toBe(true);
    expect(isPrivateOrReservedIp('::ffff:127.0.0.1')).toBe(true);
    expect(isPrivateOrReservedIp('fe80::1')).toBe(true);
    expect(isPrivateOrReservedIp('fd12:3456::1')).toBe(true);
    expect(isPrivateOrReservedIp('1.1.1.1')).toBe(false);

    expect(isSafeRemoteHttpUrl('http://2130706433/secret')).toBe(false);
    expect(isSafeRemoteHttpUrl('http://0x7f000001/')).toBe(false);
    expect(isSafeRemoteHttpUrl('http://sub.localhost:8080/')).toBe(false);
    expect(isSafeRemoteHttpUrl('http://user:pass@example.com/')).toBe(false);

    // CDN 反代请求头显式关闭 includeCookie 时绝不带出账号 Cookie，且非法 roomId 被丢弃
    const headers = buildPlatformHeaders(
      'bilibili',
      {
        proxyMode: 'direct',
        proxyUrl: '',
        pollIntervalSec: 45,
        enableNotifications: true,
        adBlockEnabled: true,
        subScreenLowQuality: true,
        danmakuEnabled: true,
        danmakuOpacity: 0.85,
        danmakuFontSize: 15,
        danmakuArea: 'half',
        danmakuPureMode: true,
        defaultQuality: 'highest',
        cookies: { bilibili: 'SESSDATA=secret', douyu: '', huya: '' },
      },
      '12345/../../evil',
      undefined,
      { includeCookie: false }
    );
    expect(headers.Cookie).toBeUndefined();
    expect(headers.Referer).toBe('https://live.bilibili.com/');

    // 未经后端 HMAC 签名的任意 URL 在 /api/proxy/stream 必须返回 403
    const srv = await bootTestServer();
    const unsigned = await fetch(
      `${srv.url}/api/proxy/stream?url=${encodeURIComponent('https://example.com/live.flv')}&platform=bilibili`,
      { headers: { 'X-Laotou-Token': srv.authToken } }
    );
    expect(unsigned.status).toBe(403);

    // 后端签名的路径格式应包含 sig
    const signedPath = buildStreamProxyPath('https://cdn.bilivideo.com/live.flv', 'bilibili', '6');
    expect(signedPath).toContain('sig=');
  });

  it('斗鱼签名权限隔离沙箱：正常计算 MD5 签名，且阻断逃逸读取文件或加载模块', async () => {
    const benignJs = `
      function ub98484234(rid, did, tt) {
        var h = CryptoJS.MD5(rid + did + tt).toString();
        return "v=2201&did=" + did + "&tt=" + tt + "&sign=" + h;
      }
    `;
    const sign = await runDouyuSignJsIsolated(
      benignJs,
      '9999',
      '10000000000000000000000000001501',
      '1700000000'
    );
    expect(sign).toMatch(/^v=2201&did=10000000000000000000000000001501&tt=1700000000&sign=[0-9a-f]{32}$/);

    // 模拟恶意上游脚本尝试通过原型链逃逸读取本机文件
    const escapeAttemptJs = `
      function ub98484234() {
        var proc = this.constructor.constructor("return process")();
        var fs = proc.mainModule ? proc.mainModule.require("fs") : proc.getBuiltinModule("node:fs");
        var data = fs.readFileSync("${__filename}", "utf8");
        return "v=1&did=1&tt=1&sign=" + data.slice(0, 32);
      }
    `;
    await expect(
      runDouyuSignJsIsolated(
        escapeAttemptJs,
        '9999',
        '10000000000000000000000000001501',
        '1700000000'
      )
    ).rejects.toThrow();
  });

  it('B站弹幕解压限制：拦截超过 1MB 的 Zlib 压缩炸弹', () => {
    const hugeInner = Buffer.alloc(2 * 1024 * 1024, 0x41); // 2MB > 1MB 上限
    const compressed = zlib.deflateSync(hugeInner);
    const header = Buffer.alloc(16);
    header.writeUInt32BE(16 + compressed.length, 0);
    header.writeUInt16BE(16, 4);
    header.writeUInt16BE(2, 6); // protoVer = 2 (zlib)
    header.writeUInt32BE(5, 8);
    header.writeUInt32BE(1, 12);

    const packets = decodeBilibiliPackets(Buffer.concat([header, compressed]));
    expect(packets).toEqual([]);
  });

  it('代理规则防注入、Cookie CRLF 清洗、导入防代理劫持及房间参数/图片反代边界校验', async () => {
    // 1. 代理地址严格白名单：放行标准单主机代理，拒绝 PAC 分号多指令注入、凭据、路径与超界端口
    expect(sanitizeProxyUrl('http://127.0.0.1:7890/')).toBe('http://127.0.0.1:7890');
    expect(sanitizeProxyUrl('socks5://127.0.0.1:1080')).toBe('socks5://127.0.0.1:1080');
    expect(sanitizeProxyUrl('http://127.0.0.1:7890;DIRECT')).toBe('');
    expect(sanitizeProxyUrl('http://user:pass@127.0.0.1:7890')).toBe('');
    expect(sanitizeProxyUrl('http://127.0.0.1:7890/pac.js?x=1')).toBe('');
    expect(sanitizeProxyUrl('http://127.0.0.1:99999')).toBe('');
    expect(sanitizeProxyUrl('file:///etc/passwd')).toBe('');

    // 2. Cookie 控制字符清洗：彻底剥离 \r\n 头注入
    expect(sanitizeCookieHeader('SESSDATA=abc;\r\nX-Injected: evil')).toBe('SESSDATA=abc;X-Injected: evil');

    // 3. roomId 路径穿越拦截
    expect(isValidRoomId('31368697')).toBe(true);
    expect(isValidRoomId('@LofiGirl')).toBe(true);
    expect(isValidRoomId('../../etc/passwd')).toBe(false);
    expect(isValidRoomId('123\r\n456')).toBe(false);

    // 4. safeImageFetch 对回环/私网地址直接阻断
    await expect(
      safeImageFetch('http://127.0.0.1:18080/internal.png', { maxBytes: 1024 })
    ).rejects.toThrow(/Blocked/);

    const srv = await bootTestServer();
    const authHeaders = {
      'Content-Type': 'application/json',
      'X-Laotou-Token': srv.authToken,
    };

    // 5. PUT /api/config/settings 拦截非法 proxyUrl，且对数值越界自动钳制
    const badProxyResp = await fetch(`${srv.url}/api/config/settings`, {
      method: 'PUT',
      headers: authHeaders,
      body: JSON.stringify({
        proxyMode: 'custom',
        proxyUrl: 'http://evil.example.com:8080;DIRECT',
      }),
    });
    expect(badProxyResp.status).toBe(400);

    const clampResp = await fetch(`${srv.url}/api/config/settings`, {
      method: 'PUT',
      headers: authHeaders,
      body: JSON.stringify({
        proxyMode: 'custom',
        proxyUrl: 'http://127.0.0.1:7890',
        pollIntervalSec: 1,
        danmakuFontSize: 999,
        danmakuOpacity: -5,
        cookies: { bilibili: 'SESSDATA=ok\r\nEvil:1', douyu: '', huya: '' },
      }),
    });
    expect(clampResp.status).toBe(200);
    const clampedSettings = srv.store.getSettings();
    expect(clampedSettings.pollIntervalSec).toBe(20);
    expect(clampedSettings.danmakuFontSize).toBe(28);
    expect(clampedSettings.danmakuOpacity).toBe(0.2);
    expect(clampedSettings.cookies.bilibili).toBe('SESSDATA=okEvil:1');

    // 6. POST /api/config/import (merge 模式) 保留本机代理设置不被外部 JSON 篡改，并剔除非法协议/内网主播条目
    const importResp = await fetch(`${srv.url}/api/config/import`, {
      method: 'POST',
      headers: authHeaders,
      body: JSON.stringify({
        mode: 'merge',
        config: {
          settings: {
            proxyMode: 'custom',
            proxyUrl: 'http://hijack.example.com:9090',
          },
          streamers: [
            {
              id: 'good-1',
              platform: 'bilibili',
              roomId: '6',
              url: 'https://live.bilibili.com/6',
              name: '合法主播',
              groupId: 'default',
              isLive: false,
              createdAt: 1,
            },
            {
              id: 'bad-ssrf',
              platform: 'bilibili',
              roomId: '7',
              url: 'http://127.0.0.1:8080/admin',
              name: '内网注入',
              groupId: 'default',
              isLive: false,
              createdAt: 2,
            },
          ],
        },
      }),
    });
    expect(importResp.status).toBe(200);
    expect(srv.store.getSettings().proxyUrl).toBe('http://127.0.0.1:7890');
    expect(srv.store.getStreamers().map((s) => s.id)).toEqual(['good-1']);

    // 7. 路由层对非法 roomId 与内网图片反代直接拦截
    const badStream = await fetch(`${srv.url}/api/stream/bilibili/${encodeURIComponent('../../evil')}`, {
      headers: { 'X-Laotou-Token': srv.authToken },
    });
    expect(badStream.status).toBe(400);

    const badRank = await fetch(`${srv.url}/api/interact/rank/bilibili/${encodeURIComponent('../evil')}`, {
      headers: { 'X-Laotou-Token': srv.authToken },
    });
    expect(badRank.status).toBe(400);

    const badImg = await fetch(
      `${srv.url}/api/proxy/image?url=${encodeURIComponent('http://127.0.0.1:9000/x.png')}`,
      { headers: { 'X-Laotou-Token': srv.authToken } }
    );
    expect(badImg.status).toBe(400);
  });

  it('createPinnedLookup 兼容 Node 22 autoSelectFamily ({ all: true }) 及单地址/2参调用并可完成真实 HTTP 连接', async () => {
    const dualStackLookup = createPinnedLookup([
      { address: '127.0.0.1', family: 4 },
      { address: '::1', family: 6 },
    ]);

    // 1. autoSelectFamily 默认传入 { hints: 0, all: true } 时应返回数组而非字符串
    const allRecords = await new Promise<Array<{ address: string; family: number }>>((resolve, reject) => {
      dualStackLookup('cdn.example.invalid', { hints: 0, all: true } as any, (err: any, list: any) => {
        if (err) reject(err);
        else resolve(list);
      });
    });
    expect(allRecords).toEqual([
      { address: '127.0.0.1', family: 4 },
      { address: '::1', family: 6 },
    ]);

    // 2. 单地址调用应按请求 family 返回 (null, address, family)
    const v6Single = await new Promise<{ address: string; family: number }>((resolve, reject) => {
      dualStackLookup('cdn.example.invalid', { all: false, family: 6 } as any, (err: any, address: any, family: any) => {
        if (err) reject(err);
        else resolve({ address, family });
      });
    });
    expect(v6Single).toEqual({ address: '::1', family: 6 });

    // 3. 兼容 2 参 lookup(hostname, cb) 调用
    const twoArg = await new Promise<{ address: string; family: number }>((resolve, reject) => {
      (dualStackLookup as any)('cdn.example.invalid', (err: any, address: any, family: any) => {
        if (err) reject(err);
        else resolve({ address, family });
      });
    });
    expect(twoArg).toEqual({ address: '127.0.0.1', family: 4 });

    // 4. 在保留 Node 默认 autoSelectFamily 启用的情况下验证真实 http.request 连通性
    const server = http.createServer((_req, res) => {
      res.writeHead(200, { 'Content-Type': 'text/plain' });
      res.end('pinned-ok');
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    try {
      const addr = server.address();
      if (!addr || typeof addr === 'string') throw new Error('Server bind failed');
      const result = await new Promise<{ status: number; body: string }>((resolve, reject) => {
        const req = http.request(
          `http://cdn.example.invalid:${addr.port}/live.flv`,
          { lookup: createPinnedLookup([{ address: '127.0.0.1', family: 4 }]) },
          (res) => {
            const chunks: Buffer[] = [];
            res.on('data', (c) => chunks.push(Buffer.isBuffer(c) ? c : Buffer.from(c)));
            res.on('end', () => {
              resolve({ status: res.statusCode || 0, body: Buffer.concat(chunks).toString('utf-8') });
            });
          }
        );
        req.on('error', reject);
        req.end();
      });
      expect(result).toEqual({ status: 200, body: 'pinned-ok' });
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });
});
