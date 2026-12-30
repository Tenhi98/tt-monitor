import { describe, expect, it } from 'vitest';
import {
  normalizeImageUrl,
  parseBilibiliSearchResults,
  parseDouyuSearchResults,
  parseHuyaSearchResults,
  parseYouTubeSearchHtml,
  rankSearchResults,
  stripHtmlTags,
} from '../server/extractors/search';

describe('Multi-platform Streamer Search Parsers', () => {
  it('stripHtmlTags 与 normalizeImageUrl 清洗高亮标签、HTML 实体与协议相对图片地址', () => {
    expect(stripHtmlTags('<em class="keyword">雪烛</em>Yukisyo &amp; 朋友&#39;s')).toBe(
      "雪烛Yukisyo & 朋友's"
    );
    expect(normalizeImageUrl('//i1.hdslb.com/bfs/face/abc.jpg')).toBe(
      'https://i1.hdslb.com/bfs/face/abc.jpg'
    );
    expect(normalizeImageUrl('http://apic.douyucdn.cn/upload/a.jpg')).toBe(
      'https://apic.douyucdn.cn/upload/a.jpg'
    );
    expect(normalizeImageUrl('   ')).toBeUndefined();
  });

  it('parseBilibiliSearchResults 过滤无效房号、去重并提取开播状态与关注数', () => {
    const items = parseBilibiliSearchResults({
      data: {
        result: [
          {
            uname: '<em class="keyword">雪烛</em>Yukisyo',
            roomid: 31368697,
            is_live: true,
            uface: '//i1.hdslb.com/bfs/face/test.jpg',
            cate_name: '虚拟日常',
            attentions: 55175,
          },
          {
            uname: '重复房号',
            roomid: 31368697,
            is_live: false,
          },
          {
            uname: '未开通直播间用户',
            roomid: 0,
          },
          {
            uname: '离线主播',
            roomid: 123456,
            live_status: 0,
            attentions: 820,
          },
        ],
      },
    });

    expect(items).toHaveLength(2);
    expect(items[0]).toMatchObject({
      platform: 'bilibili',
      roomId: '31368697',
      name: '雪烛Yukisyo',
      url: 'https://live.bilibili.com/31368697',
      avatar: 'https://i1.hdslb.com/bfs/face/test.jpg',
      areaName: '虚拟日常',
      isLive: true,
      followersText: '5.5万关注',
    });
    expect(items[1]).toMatchObject({
      roomId: '123456',
      isLive: false,
      followersText: '820关注',
    });
  });

  it('parseDouyuSearchResults 合并 searchShow 与 searchUser 并按 rid 去重', () => {
    const showJson = {
      data: {
        relateShow: [
          {
            rid: 9999,
            nickName: 'yyfyyf',
            roomName: '陪伴每一天！',
            cateName: 'DOTA2',
            avatar: 'http://apic.douyucdn.cn/upload/yyf.jpg',
            isLive: 1,
            hot: '383.6万',
          },
        ],
      },
    };
    const userJson = {
      data: {
        relateUser: [
          {
            anchorInfo: {
              rid: 9999,
              nickName: 'yyfyyf',
              description: 'TI2世界冠军',
              cateName: 'DOTA2',
              isLive: 1,
              fansNumStr: '284.4万',
            },
          },
          {
            anchorInfo: {
              rid: 6657,
              nickName: '玩机器丶Machine',
              description: '小众宝藏结晶直播间',
              cateName: 'CS2',
              isLive: 0,
              followerCount: '91.2万',
            },
          },
        ],
      },
    };

    const items = parseDouyuSearchResults(showJson, userJson);
    expect(items).toHaveLength(2);
    expect(items[0]).toMatchObject({
      platform: 'douyu',
      roomId: '9999',
      name: 'yyfyyf',
      title: '陪伴每一天！',
      isLive: true,
      followersText: '284.4万关注',
      url: 'https://www.douyu.com/9999',
    });
    expect(items[1]).toMatchObject({
      roomId: '6657',
      isLive: false,
      followersText: '91.2万关注',
    });
  });

  it('parseHuyaSearchResults 合并开播房间与主播卡片并过滤 room_id=0', () => {
    const items = parseHuyaSearchResults({
      response: {
        '3': {
          docs: [
            {
              room_id: 333003,
              game_nick: 'Zz1tai姿态',
              gameName: '英雄联盟',
              game_introduction: '苏州团播第一天！',
              game_total_count: 4498192,
              game_imgUrl: 'http://huyaimg.msstatic.com/cover.jpg',
            },
            {
              room_id: 0,
              game_nick: '无效房间',
            },
          ],
        },
        '1': {
          docs: [
            {
              room_id: 333003,
              game_nick: 'Zz1tai姿态',
              gameLiveOn: true,
              game_avatarUrl180: 'https://huyaimg.msstatic.com/avatar180.jpg',
            },
            {
              room_id: 520520,
              game_nick: '离线测试主播',
              game_name: 'DOTA2',
              recommended_text: '精彩录像',
              gameLiveOn: false,
            },
          ],
        },
      },
    });

    expect(items).toHaveLength(2);
    expect(items[0]).toMatchObject({
      platform: 'huya',
      roomId: '333003',
      name: 'Zz1tai姿态',
      areaName: '英雄联盟',
      title: '苏州团播第一天！',
      avatar: 'https://huyaimg.msstatic.com/avatar180.jpg',
      isLive: true,
      viewers: 4498192,
      url: 'https://www.huya.com/333003',
    });
    expect(items[1]).toMatchObject({
      roomId: '520520',
      isLive: false,
      title: '精彩录像',
    });
  });

  it('parseYouTubeSearchHtml 提取 @handle 与 channelId 频道结果', () => {
    const mockData = {
      contents: {
        twoColumnSearchResultsRenderer: {
          primaryContents: {
            sectionListRenderer: {
              contents: [
                {
                  itemSectionRenderer: {
                    contents: [
                      {
                        channelRenderer: {
                          channelId: 'UCSJ4gkVC6NrvII8umztf0Ow',
                          title: { simpleText: 'Lofi Girl' },
                          navigationEndpoint: { browseEndpoint: { canonicalBaseUrl: '/@LofiGirl' } },
                          thumbnail: { thumbnails: [{ url: '//yt3.ggpht.com/avatar.jpg' }] },
                          videoCountText: { simpleText: '15.8M subscribers' },
                          descriptionSnippet: { runs: [{ text: 'Lofi House ' }, { text: 'radio' }] },
                        },
                      },
                      {
                        channelRenderer: {
                          channelId: 'UCi5YpRRZmwegT235crEZ2YQ',
                          title: { simpleText: 'Topic Channel' },
                          navigationEndpoint: {
                            browseEndpoint: { canonicalBaseUrl: '/channel/UCi5YpRRZmwegT235crEZ2YQ' },
                          },
                          thumbnail: { thumbnails: [{ url: 'https://yt3.ggpht.com/topic.jpg' }] },
                        },
                      },
                    ],
                  },
                },
              ],
            },
          },
        },
      },
    };
    const html = `<html><head></head><body><script>var ytInitialData = ${JSON.stringify(mockData)};</script></body></html>`;
    const items = parseYouTubeSearchHtml(html);

    expect(items).toHaveLength(2);
    expect(items[0]).toMatchObject({
      platform: 'youtube',
      roomId: '@LofiGirl',
      name: 'Lofi Girl',
      url: 'https://www.youtube.com/@LofiGirl',
      avatar: 'https://yt3.ggpht.com/avatar.jpg',
      title: 'Lofi House radio',
      followersText: '15.8M subscribers',
      isLive: false,
    });
    expect(items[1]).toMatchObject({
      roomId: 'UCi5YpRRZmwegT235crEZ2YQ',
      url: 'https://www.youtube.com/channel/UCi5YpRRZmwegT235crEZ2YQ',
    });
  });

  it('rankSearchResults 优先精准匹配并让直播中的账号排在未开播前面', () => {
    const ranked = rankSearchResults(
      [
        { platform: 'bilibili', roomId: '1', name: '雪烛今天开播了吗', url: 'u1', isLive: true },
        { platform: 'douyu', roomId: '2', name: '雪烛', url: 'u2', isLive: false },
        { platform: 'huya', roomId: '3', name: '雪烛', url: 'u3', isLive: true },
        { platform: 'bilibili', roomId: '4', name: '每天来看雪烛的观众', url: 'u4', isLive: true },
      ],
      '雪烛'
    );

    expect(ranked.map((x) => x.roomId)).toEqual(['3', '2', '1', '4']);
  });
});
