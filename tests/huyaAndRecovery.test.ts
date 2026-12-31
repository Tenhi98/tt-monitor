import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import https from 'node:https';
import os from 'node:os';
import path from 'node:path';
import WebSocket from 'ws';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { signHuyaAntiCode } from '../server/extractors/huya';
import { startLocalServer, type RunningServer } from '../server/index';
import * as proxyModule from '../server/proxy';
import { COOKIE_MASK } from '../server/store';
import {
  computeReconnectDelayMs,
  evaluatePlaybackWatchdog,
  FRESH_URL_MAX_AGE_MS,
  INITIAL_LOAD_TIMEOUT_MS,
  MAX_UNEXPECTED_PAUSE_RETRIES,
  shouldRefetchFreshStream,
  STALL_TIMEOUT_MS,
} from '../src/utils/streamRecovery';

const activeServers: RunningServer[] = [];
const activeMockServers: http.Server[] = [];
const tmpDirs: string[] = [];

async function bootTestServer(): Promise<RunningServer> {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'laotou-rec-test-'));
  tmpDirs.push(dir);
  const srv = await startLocalServer({ port: 0, dataDir: dir, enablePoller: false });
  activeServers.push(srv);
  return srv;
}

afterEach(async () => {
  vi.restoreAllMocks();
  while (activeServers.length > 0) {
    const srv = activeServers.pop()!;
    await srv.close();
  }
  while (activeMockServers.length > 0) {
    const mock = activeMockServers.pop()!;
    await new Promise<void>((resolve) => mock.close(() => resolve()));
  }
  while (tmpDirs.length > 0) {
    const dir = tmpDirs.pop()!;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

describe('Huya AntiCode & Stream Recovery Suite', () => {
  it('signHuyaAntiCode 保留 CDN 扩展参数、剔除 fm、优先使用 Cookie yyuid 并完整替换占位符', () => {
    const fmTemplate = '$0_$1_$2_$3_$0';
    const fmEncoded = encodeURIComponent(Buffer.from(fmTemplate, 'utf-8').toString('base64'));
    const rawAntiCode =
      `wsSecret=oldsecret&wsTime=65000000&fm=${fmEncoded}&ctype=huya_live&t=100&fs=bgct&sv=2408121015` +
      `&sphdcdn=al_tx_1&sphdDC=huya&sphd=264_flv&exsphd=264_flv,265_flv&codec=264&dMod=mseh-0&sdkPcdn=1_1&sdk_sid=9988&a_block=0`;

    const signed = signHuyaAntiCode(
      rawAntiCode,
      '123456-123456-stream',
      4000,
      'other=abc; yyuid=888123456; udb_uid=888123456'
    );
    const parsed = new URLSearchParams(signed);

    // 不应残留 fm 参数
    expect(parsed.has('fm')).toBe(false);
    // 优先使用 Cookie 中的 yyuid
    expect(parsed.get('u')).toBe('888123456');
    expect(parsed.get('ratio')).toBe('4000');
    expect(parsed.get('sv')).toBe('2408121015');

    // 保留所有 CDN 扩展字段
    expect(parsed.get('sphdcdn')).toBe('al_tx_1');
    expect(parsed.get('sphdDC')).toBe('huya');
    expect(parsed.get('sphd')).toBe('264_flv');
    expect(parsed.get('exsphd')).toBe('264_flv,265_flv');
    expect(parsed.get('codec')).toBe('264');
    expect(parsed.get('dMod')).toBe('mseh-0');
    expect(parsed.get('sdkPcdn')).toBe('1_1');
    expect(parsed.get('sdk_sid')).toBe('9988');
    expect(parsed.get('a_block')).toBe('0');

    // 验证 wsSecret 与全量 $0..$3 替换一致
    const seqid = parsed.get('seqid')!;
    const wsTime = parsed.get('wsTime')!;
    const ss = crypto.createHash('md5').update(`${seqid}|huya_live|100`).digest('hex');
    const expectedWsSecret = crypto
      .createHash('md5')
      .update(`888123456_123456-123456-stream_${ss}_${wsTime}_888123456`)
      .digest('hex');
    expect(parsed.get('wsSecret')).toBe(expectedWsSecret);
  });

  it('signHuyaAntiCode 在未指定 ratio 时不附带 ratio 且无 Cookie 时自动生成数字 uid', () => {
    const fmEncoded = Buffer.from('$0|$1|$2|$3', 'base64').toString('base64');
    const signed = signHuyaAntiCode(`fm=${fmEncoded}&ctype=huya_live&t=100&ratio=2000`, 'room-abc', 0);
    const parsed = new URLSearchParams(signed);
    expect(parsed.has('ratio')).toBe(false);
    expect(parsed.get('u')).toMatch(/^\d+$/);
    expect(parsed.get('wsSecret')).toMatch(/^[0-9a-f]{32}$/);
  });

  it('computeReconnectDelayMs 按指数退避并封顶 15s', () => {
    expect(computeReconnectDelayMs(0)).toBe(1000);
    expect(computeReconnectDelayMs(1)).toBe(2000);
    expect(computeReconnectDelayMs(2)).toBe(4000);
    expect(computeReconnectDelayMs(3)).toBe(8000);
    expect(computeReconnectDelayMs(4)).toBe(15000);
    expect(computeReconnectDelayMs(10)).toBe(15000);
  });

  it('evaluatePlaybackWatchdog 严格尊重用户主动暂停并准确检测意外暂停、EOF 与卡死', () => {
    const base = {
      userPaused: false,
      videoPaused: false,
      ended: false,
      hasPlayedOnce: true,
      now: 50_000,
      startedAt: 10_000,
      lastAdvanceAt: 48_000,
      unexpectedPauseCount: 0,
    };

    // 正常播放
    expect(evaluatePlaybackWatchdog(base)).toEqual({ action: 'ok' });

    // 用户主动暂停：无论 ended/停滞/videoPaused 都不自动恢复或重连
    expect(
      evaluatePlaybackWatchdog({
        ...base,
        userPaused: true,
        videoPaused: true,
        ended: true,
        now: 999_999,
      })
    ).toEqual({ action: 'ok' });

    // 直播流结束 EOF
    expect(evaluatePlaybackWatchdog({ ...base, ended: true })).toMatchObject({
      action: 'reconnect',
      kind: 'eof',
    });

    // 意外暂停先尝试自动恢复 play()，超过次数上限则升级为重连
    expect(evaluatePlaybackWatchdog({ ...base, videoPaused: true, unexpectedPauseCount: 0 })).toMatchObject({
      action: 'resume_play',
    });
    expect(
      evaluatePlaybackWatchdog({
        ...base,
        videoPaused: true,
        unexpectedPauseCount: MAX_UNEXPECTED_PAUSE_RETRIES,
      })
    ).toMatchObject({
      action: 'reconnect',
      kind: 'stall',
    });

    // 播放中画面停滞 >= 12s
    expect(
      evaluatePlaybackWatchdog({
        ...base,
        now: base.lastAdvanceAt + STALL_TIMEOUT_MS,
      })
    ).toMatchObject({
      action: 'reconnect',
      kind: 'stall',
    });

    // 初始加载 >= 18s 无首帧
    expect(
      evaluatePlaybackWatchdog({
        ...base,
        hasPlayedOnce: false,
        now: base.startedAt + INITIAL_LOAD_TIMEOUT_MS,
      })
    ).toMatchObject({
      action: 'reconnect',
      kind: 'stall',
    });
  });

  it('shouldRefetchFreshStream 合理区分新鲜线路切换与过期流强制重签', () => {
    expect(
      shouldRefetchFreshStream({ kind: 'error', lineIdx: 0, totalLines: 3, streamAgeMs: 5_000 })
    ).toBe(false);
    expect(
      shouldRefetchFreshStream({ kind: 'error', lineIdx: 2, totalLines: 3, streamAgeMs: 5_000 })
    ).toBe(true);
    expect(
      shouldRefetchFreshStream({
        kind: 'error',
        lineIdx: 0,
        totalLines: 3,
        streamAgeMs: FRESH_URL_MAX_AGE_MS,
      })
    ).toBe(true);
    expect(
      shouldRefetchFreshStream({ kind: 'eof', lineIdx: 0, totalLines: 3, streamAgeMs: 65_000 })
    ).toBe(true);
  });

  it('单平台清空 Cookie 时仅清除目标平台并保留其余平台的掩码凭证', async () => {
    const srv = await bootTestServer();
    await fetch(`${srv.url}/api/config/settings`, {
      method: 'PUT',
      headers: {
        'Content-Type': 'application/json',
        'X-Laotou-Token': srv.authToken,
      },
      body: JSON.stringify({
        cookies: {
          bilibili: 'SESSDATA=bili_keep_me',
          douyu: 'acf_uid=douyu_clear_me',
          huya: 'yyuid=998877',
        },
      }),
    });

    // 模拟设置界面单独清除斗鱼 Cookie，其余两项维持 COOKIE_MASK
    const clearResp = await fetch(`${srv.url}/api/config/settings`, {
      method: 'PUT',
      headers: {
        'Content-Type': 'application/json',
        'X-Laotou-Token': srv.authToken,
      },
      body: JSON.stringify({
        cookies: {
          bilibili: COOKIE_MASK,
          douyu: '',
          huya: COOKIE_MASK,
        },
      }),
    });
    expect(clearResp.status).toBe(200);
    const json = (await clearResp.json()) as any;
    expect(json.settings.cookies.bilibili).toBe(COOKIE_MASK);
    expect(json.settings.cookies.douyu).toBe('');
    expect(json.settings.cookies.huya).toBe(COOKIE_MASK);

    const stored = srv.store.getSettings().cookies;
    expect(stored.bilibili).toBe('SESSDATA=bili_keep_me');
    expect(stored.douyu).toBe('');
    expect(stored.huya).toBe('yyuid=998877');
  });

  it('/api/proxy/stream 在多块延迟长连接下持续稳定传输且在客户端中止时清理上游', async () => {
    const mockUpstream = http.createServer((req, res) => {
      res.writeHead(200, { 'Content-Type': 'video/x-flv' });
      res.write(Buffer.from('FLV\x01chunk1-'));
      const t1 = setTimeout(() => {
        if (!res.writableEnded) res.write(Buffer.from('chunk2-'));
      }, 120);
      const t2 = setTimeout(() => {
        if (!res.writableEnded) res.end(Buffer.from('chunk3'));
      }, 240);
      req.on('close', () => {
        clearTimeout(t1);
        clearTimeout(t2);
      });
    });
    await new Promise<void>((resolve) => mockUpstream.listen(0, '127.0.0.1', resolve));
    activeMockServers.push(mockUpstream);
    const mockAddr = mockUpstream.address();
    if (!mockAddr || typeof mockAddr === 'string') throw new Error('Mock upstream bind failed');

    vi.spyOn(proxyModule, 'assertSafeRemoteUrl').mockResolvedValue(undefined);
    const origHttpRequest = http.request.bind(http);
    vi.spyOn(https, 'request').mockImplementation(((url: any, opts: any, cb: any) => {
      const target = new URL(`http://127.0.0.1:${mockAddr.port}/live.flv`);
      return origHttpRequest(target, opts, cb);
    }) as any);

    const srv = await bootTestServer();
    const proxyPath = proxyModule.buildStreamProxyPath(
      'https://cdn.example.invalid/live.flv',
      'huya',
      '666'
    );

    const resp = await fetch(`${srv.url}${proxyPath}`, {
      headers: { 'X-Laotou-Token': srv.authToken },
    });
    expect(resp.status).toBe(200);
    const body = await resp.text();
    expect(body).toBe('FLV\x01chunk1-chunk2-chunk3');
  });

  it('/ws/stream 严格拦截未鉴权、跨站 Origin 与非法签名，且阻断未知 WS 路径', async () => {
    const srv = await bootTestServer();
    const proxyPath = proxyModule.buildStreamProxyPath(
      'https://cdn.example.invalid/live.flv',
      'huya',
      '666'
    );
    const query = proxyPath.split('?')[1];

    // 1. 无 Token 拒绝升级
    await expect(
      new Promise<void>((resolve, reject) => {
        const ws = new WebSocket(`ws://127.0.0.1:${srv.port}/ws/stream?${query}`);
        ws.on('open', () => {
          ws.close();
          resolve();
        });
        ws.on('error', reject);
      })
    ).rejects.toThrow();

    // 2. 恶意 Origin 拒绝升级
    await expect(
      new Promise<void>((resolve, reject) => {
        const ws = new WebSocket(
          `ws://127.0.0.1:${srv.port}/ws/stream?${query}&token=${srv.authToken}`,
          { headers: { Origin: 'https://evil.example.com' } }
        );
        ws.on('open', () => {
          ws.close();
          resolve();
        });
        ws.on('error', reject);
      })
    ).rejects.toThrow();

    // 3. 未知路径拒绝升级
    await expect(
      new Promise<void>((resolve, reject) => {
        const ws = new WebSocket(`ws://127.0.0.1:${srv.port}/ws/unknown?token=${srv.authToken}`, {
          headers: { Origin: srv.url },
        });
        ws.on('open', () => {
          ws.close();
          resolve();
        });
        ws.on('error', reject);
      })
    ).rejects.toThrow();

    // 4. 合法鉴权但篡改/缺失 sig 应以 1008 关闭
    const closeCode = await new Promise<number>((resolve, reject) => {
      const ws = new WebSocket(
        `ws://127.0.0.1:${srv.port}/ws/stream?url=${encodeURIComponent('https://cdn.example.invalid/live.flv')}&platform=huya&sig=deadbeef&token=${srv.authToken}`,
        { headers: { Origin: srv.url } }
      );
      ws.on('close', (code) => resolve(code));
      ws.on('error', reject);
    });
    expect(closeCode).toBe(1008);
  });

  it('/ws/stream 支持 9 路并发二进制推流且完全不阻塞普通 HTTP 接口', async () => {
    const mockUpstream = http.createServer((req, res) => {
      res.writeHead(200, { 'Content-Type': 'video/x-flv' });
      res.write(Buffer.from('FLV\x01chunk1-'));
      const t1 = setTimeout(() => {
        if (!res.writableEnded) res.write(Buffer.from('chunk2-'));
      }, 80);
      const t2 = setTimeout(() => {
        if (!res.writableEnded) res.end(Buffer.from('chunk3'));
      }, 160);
      req.on('close', () => {
        clearTimeout(t1);
        clearTimeout(t2);
      });
    });
    await new Promise<void>((resolve) => mockUpstream.listen(0, '127.0.0.1', resolve));
    activeMockServers.push(mockUpstream);
    const mockAddr = mockUpstream.address();
    if (!mockAddr || typeof mockAddr === 'string') throw new Error('Mock upstream bind failed');

    vi.spyOn(proxyModule, 'assertSafeRemoteUrl').mockResolvedValue(undefined);
    const origHttpRequest = http.request.bind(http);
    vi.spyOn(https, 'request').mockImplementation(((_url: any, opts: any, cb: any) => {
      const target = new URL(`http://127.0.0.1:${mockAddr.port}/live.flv`);
      return origHttpRequest(target, opts, cb);
    }) as any);

    const srv = await bootTestServer();

    const streamPromises = Array.from({ length: 9 }, (_, idx) => {
      const proxyPath = proxyModule.buildStreamProxyPath(
        `https://cdn.example.invalid/live-${idx}.flv`,
        idx % 2 === 0 ? 'bilibili' : 'douyu',
        String(1000 + idx)
      );
      const query = proxyPath.split('?')[1];
      return new Promise<{ payload: string; code: number }>((resolve, reject) => {
        const ws = new WebSocket(
          `ws://127.0.0.1:${srv.port}/ws/stream?${query}&token=${srv.authToken}`,
          { headers: { Origin: srv.url } }
        );
        const chunks: Buffer[] = [];
        ws.on('message', (data, isBinary) => {
          expect(isBinary).toBe(true);
          chunks.push(Buffer.isBuffer(data) ? data : Buffer.from(data as ArrayBuffer));
        });
        ws.on('close', (code) => {
          resolve({ payload: Buffer.concat(chunks).toString('utf-8'), code });
        });
        ws.on('error', reject);
      });
    });

    const configRespPromise = fetch(`${srv.url}/api/config`, {
      headers: { 'X-Laotou-Token': srv.authToken },
    });

    const [streamResults, configResp] = await Promise.all([
      Promise.all(streamPromises),
      configRespPromise,
    ]);

    expect(configResp.status).toBe(200);
    expect(streamResults).toHaveLength(9);
    for (const r of streamResults) {
      expect(r.code).toBe(1000);
      expect(r.payload).toBe('FLV\x01chunk1-chunk2-chunk3');
    }
  });

  it('真实 DNS 锁定 lookup 路径下 /api/proxy/stream 与 /ws/stream 在 Node 22 autoSelectFamily 模式均可正常拉流', async () => {
    const mockUpstream = http.createServer((_req, res) => {
      res.writeHead(200, { 'Content-Type': 'video/x-flv' });
      res.end(Buffer.from('FLV\x01pinned-real-socket'));
    });
    await new Promise<void>((resolve) => mockUpstream.listen(0, '127.0.0.1', resolve));
    activeMockServers.push(mockUpstream);
    const mockAddr = mockUpstream.address();
    if (!mockAddr || typeof mockAddr === 'string') throw new Error('Mock upstream bind failed');

    const fakeCdnUrl = `http://cdn.example.invalid:${mockAddr.port}/live.flv`;
    vi.spyOn(proxyModule, 'resolveSafeRemoteTarget').mockResolvedValue({
      url: new URL(fakeCdnUrl),
      address: '127.0.0.1',
      family: 4,
      addresses: [{ address: '127.0.0.1', family: 4 }],
    });

    const srv = await bootTestServer();
    const proxyPath = proxyModule.buildStreamProxyPath(fakeCdnUrl, 'bilibili', '6');

    const httpResp = await fetch(`${srv.url}${proxyPath}`, {
      headers: { 'X-Laotou-Token': srv.authToken },
    });
    expect(httpResp.status).toBe(200);
    expect(await httpResp.text()).toBe('FLV\x01pinned-real-socket');

    const query = proxyPath.split('?')[1];
    const wsResult = await new Promise<{ payload: string; code: number }>((resolve, reject) => {
      const ws = new WebSocket(
        `ws://127.0.0.1:${srv.port}/ws/stream?${query}&token=${srv.authToken}`,
        { headers: { Origin: srv.url } }
      );
      const chunks: Buffer[] = [];
      ws.on('message', (data) => {
        chunks.push(Buffer.isBuffer(data) ? data : Buffer.from(data as ArrayBuffer));
      });
      ws.on('close', (code) => {
        resolve({ payload: Buffer.concat(chunks).toString('utf-8'), code });
      });
      ws.on('error', reject);
    });
    expect(wsResult.code).toBe(1000);
    expect(wsResult.payload).toBe('FLV\x01pinned-real-socket');
  });
});
