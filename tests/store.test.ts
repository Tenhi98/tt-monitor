import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { ConfigStore } from '../server/store';

const tmpDirs: string[] = [];

function createTmpStore() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'laotou-store-test-'));
  tmpDirs.push(dir);
  return new ConfigStore(dir);
}

afterEach(() => {
  while (tmpDirs.length > 0) {
    const dir = tmpDirs.pop()!;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

describe('ConfigStore', () => {
  it('初始化默认配置并支持原子持久化读写', () => {
    const store = createTmpStore();
    const initial = store.getAll();
    expect(initial.groups.length).toBeGreaterThan(0);
    expect(initial.settings.adBlockEnabled).toBe(true);

    store.update((draft) => {
      draft.streamers.push({
        id: 's1',
        platform: 'bilibili',
        roomId: '6',
        url: 'https://live.bilibili.com/6',
        name: '测试主播',
        alias: '老头一号',
        groupId: 'default',
        isLive: false,
        createdAt: Date.now(),
      });
    });

    const reloaded = new ConfigStore(path.dirname(store.getFilePath()));
    expect(reloaded.getStreamers()).toHaveLength(1);
    expect(reloaded.getStreamers()[0].alias).toBe('老头一号');
  });

  it('支持跨设备 merge 导入不覆盖现有主播', () => {
    const store = createTmpStore();
    store.update((draft) => {
      draft.streamers.push({
        id: 's1',
        platform: 'bilibili',
        roomId: '6',
        url: 'https://live.bilibili.com/6',
        name: 'A',
        groupId: 'default',
        isLive: false,
        createdAt: 1,
      });
    });

    const merged = store.replaceAll(
      {
        streamers: [
          {
            id: 's-dup',
            platform: 'bilibili',
            roomId: '6',
            url: 'https://live.bilibili.com/6',
            name: 'A-dup',
            groupId: 'default',
            isLive: false,
            createdAt: 2,
          },
          {
            id: 's2',
            platform: 'douyu',
            roomId: '9999',
            url: 'https://www.douyu.com/9999',
            name: 'B',
            groupId: 'default',
            isLive: true,
            createdAt: 3,
          },
        ],
      },
      'merge'
    );

    expect(merged.streamers).toHaveLength(2);
    expect(merged.streamers.map((s) => s.roomId)).toEqual(['6', '9999']);
  });
});
