import { describe, expect, it } from 'vitest';
import { parseLiveUrl } from '../server/extractors/urlParser';

describe('parseLiveUrl', () => {
  it('解析 B站 多种直播间链接与简写', () => {
    expect(parseLiveUrl('https://live.bilibili.com/21452505?live_from=82001')).toEqual({
      platform: 'bilibili',
      roomId: '21452505',
      canonicalUrl: 'https://live.bilibili.com/21452505',
    });
    expect(parseLiveUrl('https://live.bilibili.com/blanc/6?liteVersion=true')).toEqual({
      platform: 'bilibili',
      roomId: '6',
      canonicalUrl: 'https://live.bilibili.com/6',
    });
    expect(parseLiveUrl('bili:101')).toEqual({
      platform: 'bilibili',
      roomId: '101',
      canonicalUrl: 'https://live.bilibili.com/101',
    });
  });

  it('解析 斗鱼 数字房号、短号、topic 与移动端链接', () => {
    expect(parseLiveUrl('https://www.douyu.com/9999')).toEqual({
      platform: 'douyu',
      roomId: '9999',
      canonicalUrl: 'https://www.douyu.com/9999',
    });
    expect(parseLiveUrl('https://www.douyu.com/topic/lpl?rid=288016')).toEqual({
      platform: 'douyu',
      roomId: '288016',
      canonicalUrl: 'https://www.douyu.com/288016',
    });
    expect(parseLiveUrl('https://m.douyu.com/123456')).toEqual({
      platform: 'douyu',
      roomId: '123456',
      canonicalUrl: 'https://www.douyu.com/123456',
    });
    expect(parseLiveUrl('dy:71415')).toEqual({
      platform: 'douyu',
      roomId: '71415',
      canonicalUrl: 'https://www.douyu.com/71415',
    });
  });

  it('解析 虎牙 数字与英文短号链接', () => {
    expect(parseLiveUrl('https://www.huya.com/lpl')).toEqual({
      platform: 'huya',
      roomId: 'lpl',
      canonicalUrl: 'https://www.huya.com/lpl',
    });
    expect(parseLiveUrl('https://m.huya.com/660000')).toEqual({
      platform: 'huya',
      roomId: '660000',
      canonicalUrl: 'https://www.huya.com/660000',
    });
    expect(parseLiveUrl('hy:uzi')).toEqual({
      platform: 'huya',
      roomId: 'uzi',
      canonicalUrl: 'https://www.huya.com/uzi',
    });
  });

  it('解析 YouTube handle、channel、watch、live 与 youtu.be', () => {
    expect(parseLiveUrl('https://www.youtube.com/@LofiGirl/live')).toEqual({
      platform: 'youtube',
      roomId: '@LofiGirl',
      canonicalUrl: 'https://www.youtube.com/@LofiGirl/live',
    });
    expect(parseLiveUrl('@SomeStreamer')).toEqual({
      platform: 'youtube',
      roomId: '@SomeStreamer',
      canonicalUrl: 'https://www.youtube.com/@SomeStreamer/live',
    });
    expect(parseLiveUrl('https://www.youtube.com/channel/UCSJ4gkVC6NrvII8umztf0Ow')).toEqual({
      platform: 'youtube',
      roomId: 'UCSJ4gkVC6NrvII8umztf0Ow',
      canonicalUrl: 'https://www.youtube.com/channel/UCSJ4gkVC6NrvII8umztf0Ow/live',
    });
    expect(parseLiveUrl('https://youtu.be/jfKfPfyJRdk')).toEqual({
      platform: 'youtube',
      roomId: 'jfKfPfyJRdk',
      canonicalUrl: 'https://www.youtube.com/watch?v=jfKfPfyJRdk',
      isDirectVideo: true,
    });
    expect(parseLiveUrl('https://www.youtube.com/watch?v=jfKfPfyJRdk&t=12')).toEqual({
      platform: 'youtube',
      roomId: 'jfKfPfyJRdk',
      canonicalUrl: 'https://www.youtube.com/watch?v=jfKfPfyJRdk',
      isDirectVideo: true,
    });
  });

  it('拒绝无效链接', () => {
    expect(parseLiveUrl('')).toBeNull();
    expect(parseLiveUrl('https://example.com/foo')).toBeNull();
    expect(parseLiveUrl('hello world')).toBeNull();
  });
});
