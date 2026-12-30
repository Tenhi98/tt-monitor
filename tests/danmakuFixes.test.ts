import { describe, expect, it } from 'vitest';
import {
  extractBilibiliDanmaku,
  isBilibiliDanmuCommand,
} from '../server/danmaku/bilibiliDanmaku';
import { DanmakuDeduplicator } from '../server/danmaku/manager';
import {
  allocateDanmakuLane,
  computeDanmakuDurationSec,
  computeDanmakuLanes,
  estimateDanmakuWidth,
  shouldResetDanmakuOnResize,
} from '../src/utils/danmakuLayout';
import { appendUniqueDanmaku } from '../src/store/useAppStore';

describe('Danmaku Deduplication & Right-Edge Layout Suite', () => {
  it('B站弹幕命令过滤与解析：放行 DANMU_MSG / DANMU_MSG:*，拦截 DANMU_MSG_MIRROR 等镜像命令', () => {
    expect(isBilibiliDanmuCommand('DANMU_MSG')).toBe(true);
    expect(isBilibiliDanmuCommand('DANMU_MSG:4:0:2:2:2:0')).toBe(true);
    expect(isBilibiliDanmuCommand('DANMU_MSG_MIRROR')).toBe(false);
    expect(isBilibiliDanmuCommand('DANMU_MSG_COMBINATION')).toBe(false);

    // 正常 DANMU_MSG 且带 extra.id_str
    const normalEvt = extractBilibiliDanmaku({
      cmd: 'DANMU_MSG:4:0:2:2:2:0',
      info: [
        [0, 1, 25, 16777215, 1700000000123, 0, 0, '', 0, 0, 0, '', 0, '', '', { extra: '{"id_str":"dm_9991"}' }],
        '这把有A好打的多',
        [1001, '孟德Archimonde'],
      ],
    });
    expect(normalEvt).toMatchObject({
      author: '孟德Archimonde',
      text: '这把有A好打的多',
      color: '#ffffff',
      msgId: 'bili:dm_9991',
    });

    // 无 extra 时退回到 info[9].ct 提取 msgId
    const ctEvt = extractBilibiliDanmaku({
      cmd: 'DANMU_MSG',
      info: [
        [0, 1, 25, 0x38bdf8, 0],
        '魔晶魔晶',
        [1002, '心态不变'],
        [],
        [],
        [],
        [],
        [],
        [],
        { ct: 'ct_abc_123' },
      ],
    });
    expect(ctEvt).toMatchObject({
      author: '心态不变',
      text: '魔晶魔晶',
      color: '#38bdf8',
      msgId: 'bili:ct:ct_abc_123',
    });

    // 镜像弹幕命令直接拦截返回 null
    const mirrorEvt = extractBilibiliDanmaku({
      cmd: 'DANMU_MSG_MIRROR',
      info: [[0, 1, 25, 16777215], '重复镜像弹幕', [1003, '测试观众']],
    });
    expect(mirrorEvt).toBeNull();
  });

  it('DanmakuDeduplicator：拦截同 ID 与短时同人同文本重复，但放行不同用户刷屏及超过滑窗的复读', () => {
    const dedup = new DanmakuDeduplicator(30_000, 2500);

    // 1. 同一 msgId 在 30s 内重复推送应被拦截（即使作者字段微调）
    expect(dedup.isDuplicate({ author: '张三', text: '巨魔秒躺了', msgId: 'bili:100' }, 1000)).toBe(false);
    expect(dedup.isDuplicate({ author: '张三', text: '巨魔秒躺了', msgId: 'bili:100' }, 5000)).toBe(true);
    expect(dedup.isDuplicate({ author: '张三', text: '巨魔秒躺了', msgId: 'bili:100' }, 32_000)).toBe(false);

    // 2. 同用户同内容在 2.5s 滑窗内即使没有 msgId 也去重
    expect(dedup.isDuplicate({ author: '大漠饕餮', text: '呃啊' }, 40_000)).toBe(false);
    expect(dedup.isDuplicate({ author: '大漠饕餮', text: '呃啊' }, 41_200)).toBe(true);

    // 3. 不同用户同时刷同一句话（如 "呃啊" / "666"）不应被误杀
    expect(dedup.isDuplicate({ author: 'ratio辣条', text: '呃啊' }, 41_300)).toBe(false);

    // 4. 同用户超过 2.5s 再次手动复读应正常放行
    expect(dedup.isDuplicate({ author: '大漠饕餮', text: '呃啊' }, 43_000)).toBe(false);
  });

  it('danmakuLayout：按显示区域严格限制轨道数量、无重叠分配轨道并按容器宽度缩放动画时长', () => {
    const q = computeDanmakuLanes(600, 16, 'quarter');
    const h = computeDanmakuLanes(600, 16, 'half');
    const tq = computeDanmakuLanes(600, 16, 'threeQuarters');
    const f = computeDanmakuLanes(600, 16, 'full');

    expect(q.laneCount).toBeLessThan(h.laneCount);
    expect(h.laneCount).toBeLessThan(tq.laneCount);
    expect(tq.laneCount).toBeLessThan(f.laneCount);
    expect(q.topOffsetPx).toBe(10);

    // 同屏宽度下短消息依次占不同轨道，不重叠且 overlapped 为 false
    const width = 900;
    const textW = estimateDanmakuWidth('前排围观666', 16);
    const dur = computeDanmakuDurationSec(width, textW);
    const laneReadyAt: number[] = [];
    const lanes: number[] = [];
    for (let i = 0; i < 4; i++) {
      const alloc = allocateDanmakuLane(laneReadyAt, h.laneCount, 1000, textW, width, dur);
      expect(alloc.overlapped).toBe(false);
      expect(alloc.lane).toBeGreaterThanOrEqual(0);
      expect(alloc.lane).toBeLessThan(h.laneCount);
      laneReadyAt[alloc.lane] = alloc.nextReadyAt;
      lanes.push(alloc.lane);
    }
    expect(new Set(lanes).size).toBe(4);

    // 轨道全满后再分配应标记 overlapped: true（用于软上限丢弃背压，避免挤掉已在屏弹幕）
    const busyReadyAt: number[] = [];
    for (let i = 0; i < 2; i++) {
      const firstTwo = allocateDanmakuLane(busyReadyAt, 2, 1000, textW, width, dur);
      expect(firstTwo.overlapped).toBe(false);
      busyReadyAt[firstTwo.lane] = firstTwo.nextReadyAt;
    }
    const crowded = allocateDanmakuLane(busyReadyAt, 2, 1000, textW, width, dur);
    expect(crowded.overlapped).toBe(true);

    // 动画时长随容器宽度合理缩放并处于 [5.5, 11.5] 区间
    const narrowDur = computeDanmakuDurationSec(360, textW);
    const wideDur = computeDanmakuDurationSec(1600, textW);
    const superWideDur = computeDanmakuDurationSec(2560, textW);
    expect(narrowDur).toBeGreaterThanOrEqual(5.5);
    expect(wideDur).toBeGreaterThan(narrowDur);
    expect(wideDur).toBeLessThanOrEqual(11.5);
    expect(superWideDur).toBeLessThanOrEqual(11.5);

    // 首次测量或小幅抖动不重置，九宫格 <-> 全屏大幅尺寸变化应重置弹幕轨道与在途列表
    expect(shouldResetDanmakuOnResize({ width: 0, height: 0 }, { width: 380, height: 220 })).toBe(false);
    expect(shouldResetDanmakuOnResize({ width: 380, height: 220 }, { width: 395, height: 228 })).toBe(false);
    expect(shouldResetDanmakuOnResize({ width: 380, height: 220 }, { width: 1920, height: 1080 })).toBe(true);
    expect(shouldResetDanmakuOnResize({ width: 1920, height: 1080 }, { width: 380, height: 220 })).toBe(true);
  });

  it('appendUniqueDanmaku：拦截同 ID 与短窗内同人同文本重复，保留不同观众刷屏与超时复读', () => {
    const base = {
      roomKey: 'bilibili:12345',
      platform: 'bilibili' as const,
      color: '#ffffff',
    };
    const m1 = { ...base, id: 'id-1', author: '雪烛拉肚肚拉了一裤裤', text: '耶伊', timestamp: 10_000 };
    const q1 = appendUniqueDanmaku([], m1)!;
    expect(q1).toHaveLength(1);

    // 1. 同 ID 拦截
    expect(appendUniqueDanmaku(q1, { ...m1 })).toBeNull();

    // 2. 僵尸连接下不同 ID 但同作者同文本在 2500ms 内拦截
    expect(
      appendUniqueDanmaku(q1, { ...base, id: 'id-2', author: '雪烛拉肚肚拉了一裤裤', text: '耶伊', timestamp: 11_200 })
    ).toBeNull();

    // 3. 不同作者同文本在 2500ms 内放行
    const q2 = appendUniqueDanmaku(q1, {
      ...base,
      id: 'id-3',
      author: '比比龙bbdragon',
      text: '耶伊',
      timestamp: 11_300,
    })!;
    expect(q2).toHaveLength(2);

    // 4. 同一作者超过 2500ms 再次复读放行
    const q3 = appendUniqueDanmaku(q2, {
      ...base,
      id: 'id-4',
      author: '雪烛拉肚肚拉了一裤裤',
      text: '耶伊',
      timestamp: 13_000,
    })!;
    expect(q3).toHaveLength(3);
  });
});
