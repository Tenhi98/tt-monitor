import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { startLocalServer, type RunningServer } from '../server/index';
import { sendBilibiliDanmaku } from '../server/danmaku/bilibiliDanmaku';
import { extractDouyuRankEvent, sendDouyuDanmaku } from '../server/danmaku/douyuDanmaku';

const activeServers: RunningServer[] = [];
const tmpDirs: string[] = [];

afterEach(async () => {
  while (activeServers.length > 0) {
    await activeServers.pop()!.close();
  }
  while (tmpDirs.length > 0) {
    fs.rmSync(tmpDirs.pop()!, { recursive: true, force: true });
  }
});

describe('贡献榜与发弹幕互动接口', () => {
  it('未登录或缺少凭证时 B站/斗鱼发弹幕返回友好提示', async () => {
    const biliRes = await sendBilibiliDanmaku('545068', '测试弹幕', '');
    expect(biliRes.ok).toBe(false);
    expect(biliRes.message).toContain('B站');

    const dyRes = await sendDouyuDanmaku('9999', '测试弹幕', '');
    expect(dyRes.ok).toBe(false);
    expect(dyRes.fallbackOfficial).toBe(true);
  });

  it('斗鱼实时贡献事件解析（oni 贵宾数 / dgb 送礼）', () => {
    expect(extractDouyuRankEvent({ type: 'oni', vn: '286' })).toEqual({
      kind: 'online',
      onlineCount: 286,
    });
    expect(
      extractDouyuRankEvent({
        type: 'dgb',
        uid: '1001',
        nn: '老铁',
        gfcnt: '5',
        bnn: '鱼丸',
        bl: '12',
      })
    ).toEqual({
      kind: 'gift',
      delta: 5,
      user: {
        rank: 0,
        uid: '1001',
        name: '老铁',
        avatar: undefined,
        score: 5,
        badgeName: '鱼丸',
        badgeLevel: 12,
      },
    });
  });

  it('本地 /api/interact 接口受鉴权保护且正确返回各平台贡献榜/提示', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'laotou-interact-'));
    tmpDirs.push(dir);
    const srv = await startLocalServer({ port: 0, dataDir: dir, enablePoller: false });
    activeServers.push(srv);

    // 未授权返回 401
    const unauth = await fetch(`${srv.url}/api/interact/rank/douyu/9999`);
    expect(unauth.status).toBe(401);

    // 斗鱼未收到礼物前返回友好等待说明
    const dyRank = (await (
      await fetch(`${srv.url}/api/interact/rank/douyu/9999`, {
        headers: { 'X-Laotou-Token': srv.authToken },
      })
    ).json()) as any;
    expect(dyRank.platform).toBe('douyu');
    expect(Array.isArray(dyRank.items)).toBe(true);

    // 虎牙发弹幕返回官方互动小窗回退引导
    const huyaSend = (await (
      await fetch(`${srv.url}/api/interact/danmaku/send`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Laotou-Token': srv.authToken,
        },
        body: JSON.stringify({ platform: 'huya', roomId: '660000', message: '666' }),
      })
    ).json()) as any;
    expect(huyaSend.ok).toBe(false);
    expect(huyaSend.fallbackOfficial).toBe(true);

    // YouTube 贡献榜返回 SC 引导
    const ytRank = (await (
      await fetch(`${srv.url}/api/interact/rank/youtube/@LofiGirl`, {
        headers: { 'X-Laotou-Token': srv.authToken },
      })
    ).json()) as any;
    expect(ytRank.note).toContain('Super Chat');
  });
});
