import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { ConfigStore } from '../server/store';
import {
  computeAudioModeSwitch,
  computeAudioToggle,
  isStreamerAudible,
} from '../src/utils/audioMode';

const tmpDirs: string[] = [];

function createTmpStore() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'laotou-audio-test-'));
  tmpDirs.push(dir);
  return new ConfigStore(dir);
}

afterEach(() => {
  while (tmpDirs.length > 0) {
    fs.rmSync(tmpDirs.pop()!, { recursive: true, force: true });
  }
});

describe('AudioMode (Solo vs Multi-Stream Mix)', () => {
  it('isStreamerAudible 根据独奏 / 多路混音模式与全局静音正确判定每路是否发声', () => {
    expect(
      isStreamerAudible(
        { audioMode: 'solo', soloStreamerId: 'a', unmutedStreamerIds: ['a', 'b'], globalMuted: false },
        'a'
      )
    ).toBe(true);
    expect(
      isStreamerAudible(
        { audioMode: 'solo', soloStreamerId: 'a', unmutedStreamerIds: ['a', 'b'], globalMuted: false },
        'b'
      )
    ).toBe(false);

    expect(
      isStreamerAudible(
        { audioMode: 'mix', soloStreamerId: 'a', unmutedStreamerIds: ['a', 'b'], globalMuted: false },
        'a'
      )
    ).toBe(true);
    expect(
      isStreamerAudible(
        { audioMode: 'mix', soloStreamerId: 'a', unmutedStreamerIds: ['a', 'b'], globalMuted: false },
        'b'
      )
    ).toBe(true);
    expect(
      isStreamerAudible(
        { audioMode: 'mix', soloStreamerId: 'a', unmutedStreamerIds: ['a', 'b'], globalMuted: false },
        'c'
      )
    ).toBe(false);

    expect(
      isStreamerAudible(
        { audioMode: 'mix', soloStreamerId: 'a', unmutedStreamerIds: ['a', 'b'], globalMuted: true },
        'a'
      )
    ).toBe(false);
  });

  it('computeAudioModeSwitch 在独奏与多路混音之间平滑迁移并过滤无效房间 ID', () => {
    // 独奏 -> 混音：保留当前正在播放的独奏主播，并过滤已关闭的老 ID
    const toMix = computeAudioModeSwitch(
      {
        audioMode: 'solo',
        soloStreamerId: 'b',
        unmutedStreamerIds: ['stale', 'a'],
        globalMuted: false,
        watchedIds: ['a', 'b', 'c'],
      },
      'mix'
    );
    expect(toMix.audioMode).toBe('mix');
    expect(toMix.unmutedStreamerIds).toEqual(['a', 'b']);

    // 独奏且无已保留名单 -> 混音：自动带入当前独奏或第一个在看主播
    const seededMix = computeAudioModeSwitch(
      {
        audioMode: 'solo',
        soloStreamerId: null,
        unmutedStreamerIds: [],
        globalMuted: false,
        watchedIds: ['x', 'y'],
      },
      'mix'
    );
    expect(seededMix.unmutedStreamerIds).toEqual(['x']);

    // 混音 -> 独奏：优先保留上次聚焦且仍开音的房间，否则退回首个开音房间
    const toSolo = computeAudioModeSwitch(
      {
        audioMode: 'mix',
        soloStreamerId: 'c',
        unmutedStreamerIds: ['b', 'a'],
        globalMuted: false,
        watchedIds: ['a', 'b', 'c'],
      },
      'solo'
    );
    expect(toSolo.audioMode).toBe('solo');
    expect(toSolo.soloStreamerId).toBe('b');
  });

  it('computeAudioToggle 在混音模式下允许独立开关多路声音，在独奏模式下互斥切换', () => {
    // 混音模式：开着 a 时打开 b，两者均保留发声
    const s1 = computeAudioToggle(
      { audioMode: 'mix', soloStreamerId: 'a', unmutedStreamerIds: ['a'], globalMuted: false },
      'b'
    );
    expect(s1.globalMuted).toBe(false);
    expect(s1.unmutedStreamerIds).toEqual(['a', 'b']);

    // 混音模式：关闭 a 时只静音 a，b 继续发声
    const s2 = computeAudioToggle(
      { audioMode: 'mix', soloStreamerId: 'b', unmutedStreamerIds: ['a', 'b'], globalMuted: false },
      'a'
    );
    expect(s2.unmutedStreamerIds).toEqual(['b']);

    // 混音 + 全局静音状态下点击某路：解除全局静音并激活该路
    const s3 = computeAudioToggle(
      { audioMode: 'mix', soloStreamerId: 'a', unmutedStreamerIds: ['a'], globalMuted: true },
      'c'
    );
    expect(s3.globalMuted).toBe(false);
    expect(s3.unmutedStreamerIds).toEqual(['a', 'c']);

    // 独奏模式：点击当前独奏进入静音，点击其他则切换独奏并取消静音
    const s4 = computeAudioToggle(
      { audioMode: 'solo', soloStreamerId: 'a', unmutedStreamerIds: ['a', 'b'], globalMuted: false },
      'a'
    );
    expect(s4.globalMuted).toBe(true);
    const s5 = computeAudioToggle(
      { audioMode: 'solo', soloStreamerId: 'a', unmutedStreamerIds: ['a', 'b'], globalMuted: true },
      'b'
    );
    expect(s5.globalMuted).toBe(false);
    expect(s5.soloStreamerId).toBe('b');
  });

  it('ConfigStore 持久化保存并恢复 audioMode 与 unmutedStreamerIds（旧配置兼容回退到 solo）', () => {
    const store = createTmpStore();
    expect(store.getAll().activeSession.audioMode).toBe('solo');
    expect(store.getAll().activeSession.unmutedStreamerIds).toEqual([]);

    store.update((draft) => {
      draft.activeSession.audioMode = 'mix';
      draft.activeSession.unmutedStreamerIds = ['room-1', 'room-2'];
    });

    const reloaded = new ConfigStore(path.dirname(store.getFilePath()));
    expect(reloaded.getAll().activeSession.audioMode).toBe('mix');
    expect(reloaded.getAll().activeSession.unmutedStreamerIds).toEqual(['room-1', 'room-2']);

    // 异常字段优雅降级为 solo + []
    const legacy = reloaded.replaceAll(
      {
        activeSession: {
          mode: 'grid',
          gridPreset: 'auto',
          watchedIds: ['r1'],
          freeRects: {},
          soloStreamerId: 'r1',
          audioMode: 'invalid' as any,
          unmutedStreamerIds: 'bad' as any,
          globalMuted: false,
          volume: 0.8,
        },
      },
      'replace'
    );
    expect(legacy.activeSession.audioMode).toBe('solo');
    expect(legacy.activeSession.unmutedStreamerIds).toEqual([]);
  });
});
