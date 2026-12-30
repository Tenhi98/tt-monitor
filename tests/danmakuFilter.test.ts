import { describe, expect, it } from 'vitest';
import { shouldFilterDanmaku } from '../server/danmaku/manager';
import { decodeDouyuPackets, encodeDouyuPacket, parseDouyuStt } from '../server/danmaku/douyuDanmaku';
import { decodeBilibiliPackets } from '../server/danmaku/bilibiliDanmaku';
import { isSafeRemoteHttpUrl, rewriteM3u8Playlist } from '../server/proxy';

describe('弹幕纯净过滤与协议工具', () => {
  it('纯净模式下过滤广告/礼物/进场/刷屏', () => {
    expect(shouldFilterDanmaku('这波操作太秀了', '老粉', true)).toBe(false);
    expect(shouldFilterDanmaku('加微信领红包', '路人', true)).toBe(true);
    expect(shouldFilterDanmaku('小明 赠送了 飞机', '系统', true)).toBe(true);
    expect(shouldFilterDanmaku('进入了直播间', '观众', true)).toBe(true);
    expect(shouldFilterDanmaku('   ', '观众', true)).toBe(true);
    expect(shouldFilterDanmaku('???', '观众', true)).toBe(true);
    // 关闭纯净模式时保留常规发言
    expect(shouldFilterDanmaku('进入了直播间', '观众', false)).toBe(false);
  });

  it('斗鱼 STT 编解码与分包', () => {
    const raw = 'type@=chatmsg/nn@=测试@S用户/txt@=666@A123/';
    const pkt = encodeDouyuPacket(raw);
    const decoded = decodeDouyuPackets(pkt);
    expect(decoded).toEqual([raw]);
    expect(parseDouyuStt(raw)).toEqual({
      type: 'chatmsg',
      nn: '测试/用户',
      txt: '666@123',
    });
  });

  it('B站二进制弹幕解包', () => {
    const payload = Buffer.from('{"cmd":"DANMU_MSG"}', 'utf-8');
    const header = Buffer.alloc(16);
    header.writeUInt32BE(16 + payload.length, 0);
    header.writeUInt16BE(16, 4);
    header.writeUInt16BE(1, 6);
    header.writeUInt32BE(5, 8);
    header.writeUInt32BE(1, 12);
    const packets = decodeBilibiliPackets(Buffer.concat([header, payload]));
    expect(packets).toHaveLength(1);
    expect(packets[0].op).toBe(5);
    expect(packets[0].body.toString('utf-8')).toBe('{"cmd":"DANMU_MSG"}');
  });

  it('代理 URL 安全校验与 HLS m3u8 重写', () => {
    expect(isSafeRemoteHttpUrl('https://cn-gotcha.bilivideo.com/live.flv')).toBe(true);
    expect(isSafeRemoteHttpUrl('http://127.0.0.1:17890/api/config')).toBe(false);
    expect(isSafeRemoteHttpUrl('http://192.168.1.1/admin')).toBe(false);
    expect(isSafeRemoteHttpUrl('file:///etc/passwd')).toBe(false);

    const m3u8 = [
      '#EXTM3U',
      '#EXT-X-MAP:URI="init.mp4"',
      'segment1.m4s',
    ].join('\n');
    const rewritten = rewriteM3u8Playlist(m3u8, 'https://cdn.example.com/live/index.m3u8', 'bilibili', '6');
    expect(rewritten).toContain('/api/proxy/stream?url=https%3A%2F%2Fcdn.example.com%2Flive%2Finit.mp4');
    expect(rewritten).toContain('/api/proxy/stream?url=https%3A%2F%2Fcdn.example.com%2Flive%2Fsegment1.m4s');
  });
});
