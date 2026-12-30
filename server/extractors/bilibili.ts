import type { AppSettings, QualityOption, StreamInfo, StreamLine } from '../../shared/types';
import { buildPlatformHeaders, buildStreamProxyPath, proxyFetch } from '../proxy';

export interface PlatformStatusResult {
  roomId: string;
  realRoomId: string;
  name: string;
  avatar?: string;
  cover?: string;
  title?: string;
  areaName?: string;
  isLive: boolean;
  isReplay?: boolean;
  viewers?: number;
  url: string;
}

// 缓存匿名 buvid3，避免无 Cookie 时被 B站风控降画质
let cachedBuvid3 = '';
let cachedBuvidAt = 0;

async function getBuvid3(): Promise<string> {
  if (cachedBuvid3 && Date.now() - cachedBuvidAt < 6 * 3600_000) {
    return cachedBuvid3;
  }
  try {
    const resp = await proxyFetch('https://api.bilibili.com/x/frontend/finger/spi', {
      headers: buildPlatformHeaders('bilibili'),
      timeoutMs: 6000,
    });
    if (resp.ok) {
      const json = JSON.parse(await resp.text());
      const b3 = json?.data?.b_3;
      if (typeof b3 === 'string' && b3) {
        cachedBuvid3 = b3;
        cachedBuvidAt = Date.now();
        return b3;
      }
    }
  } catch {
    // 忽略获取失败，退回无 buvid3 请求
  }
  return '';
}

function withCookie(settings?: AppSettings, roomId?: string, buvid3?: string): Record<string, string> {
  const headers = buildPlatformHeaders('bilibili', settings, roomId);
  if (!headers.Cookie && buvid3) {
    headers.Cookie = `buvid3=${buvid3}`;
  } else if (headers.Cookie && buvid3 && !headers.Cookie.includes('buvid3=')) {
    headers.Cookie = `${headers.Cookie}; buvid3=${buvid3}`;
  }
  return headers;
}

export async function fetchBilibiliStatus(roomId: string, settings?: AppSettings): Promise<PlatformStatusResult> {
  const buvid3 = await getBuvid3();
  const headers = withCookie(settings, roomId, buvid3);

  const infoResp = await proxyFetch(
    `https://api.live.bilibili.com/room/v1/Room/get_info?room_id=${encodeURIComponent(roomId)}`,
    { headers, timeoutMs: 10000 }
  );
  if (!infoResp.ok) {
    throw new Error(`B站房间信息接口异常: HTTP ${infoResp.status}`);
  }
  const infoJson = JSON.parse(await infoResp.text());
  if (infoJson.code !== 0 || !infoJson.data) {
    throw new Error(infoJson.message || `B站房间 ${roomId} 不存在`);
  }

  const d = infoJson.data;
  const realRoomId = String(d.room_id || roomId);
  const uid = d.uid;
  let name = `B站直播间 ${realRoomId}`;
  let avatar = '';

  if (uid) {
    try {
      const masterResp = await proxyFetch(
        `https://api.live.bilibili.com/live_user/v1/Master/info?uid=${encodeURIComponent(String(uid))}`,
        { headers, timeoutMs: 8000 }
      );
      if (masterResp.ok) {
        const masterJson = JSON.parse(await masterResp.text());
        if (masterJson.code === 0 && masterJson.data?.info) {
          name = masterJson.data.info.uname || name;
          avatar = masterJson.data.info.face || '';
        }
      }
    } catch {
      // 主播信息接口失败不阻塞开播状态判断
    }
  }

  const liveStatus = Number(d.live_status);
  return {
    roomId,
    realRoomId,
    name,
    avatar: avatar ? avatar.replace(/^http:/, 'https:') : undefined,
    cover: (d.user_cover || d.keyframe || '').replace(/^http:/, 'https:') || undefined,
    title: d.title || '',
    areaName: d.area_name || d.parent_area_name || '',
    isLive: liveStatus === 1,
    isReplay: liveStatus === 2,
    viewers: typeof d.online === 'number' ? d.online : undefined,
    url: `https://live.bilibili.com/${realRoomId}`,
  };
}

export async function fetchBilibiliStream(
  roomId: string,
  quality?: string,
  settings?: AppSettings
): Promise<StreamInfo> {
  const status = await fetchBilibiliStatus(roomId, settings);
  if (!status.isLive) {
    return {
      platform: 'bilibili',
      roomId,
      realRoomId: status.realRoomId,
      isLive: false,
      isReplay: status.isReplay,
      title: status.title,
      name: status.name,
      avatar: status.avatar,
      cover: status.cover,
      viewers: status.viewers,
      qualities: [],
      lines: [],
      message: status.isReplay ? '当前为轮播状态' : '主播暂未开播',
    };
  }

  const buvid3 = await getBuvid3();
  const headers = withCookie(settings, status.realRoomId, buvid3);
  const qn = quality && /^\d+$/.test(quality) ? quality : '10000';

  const playUrl =
    `https://api.live.bilibili.com/xlive/web-room/v2/index/getRoomPlayInfo` +
    `?room_id=${encodeURIComponent(status.realRoomId)}&protocol=0,1&format=0,1,2&codec=0,1&qn=${qn}&platform=web&ptype=8`;

  const resp = await proxyFetch(playUrl, { headers, timeoutMs: 12000 });
  if (!resp.ok) {
    throw new Error(`B站流地址接口异常: HTTP ${resp.status}`);
  }
  const json = JSON.parse(await resp.text());
  if (json.code !== 0 || !json.data?.playurl_info?.playurl) {
    throw new Error(json.message || '未能获取 B站 播放信息');
  }

  const playurl = json.data.playurl_info.playurl;
  const gQnDesc: Array<{ qn: number; desc: string }> = playurl.g_qn_desc || [];
  const streams: Array<{
    protocol_name: string;
    format: Array<{
      format_name: string;
      codec: Array<{
        codec_name: string;
        current_qn: number;
        accept_qn: number[];
        base_url: string;
        url_info: Array<{ host: string; extra: string }>;
      }>;
    }>;
  }> = playurl.stream || [];

  const qnLabelMap = new Map<number, string>();
  for (const item of gQnDesc) {
    qnLabelMap.set(item.qn, item.desc);
  }

  const acceptQnSet = new Set<number>();
  let currentQn = Number(qn);
  const flvLines: StreamLine[] = [];
  const hlsLines: StreamLine[] = [];

  // 优先选择 AVC (H.264) 以保证跨平台硬解与 mpegts.js 最佳兼容性
  const pushCodecLines = (
    target: StreamLine[],
    type: 'flv' | 'hls',
    formatName: string,
    codec: {
      codec_name: string;
      current_qn: number;
      accept_qn: number[];
      base_url: string;
      url_info: Array<{ host: string; extra: string }>;
    }
  ) => {
    if (Array.isArray(codec.accept_qn)) {
      codec.accept_qn.forEach((q) => acceptQnSet.add(q));
    }
    if (codec.current_qn) {
      currentQn = codec.current_qn;
      acceptQnSet.add(codec.current_qn);
    }
    for (let i = 0; i < (codec.url_info || []).length; i++) {
      const info = codec.url_info[i];
      const rawUrl = `${info.host}${codec.base_url}${info.extra || ''}`;
      target.push({
        id: `${type}-${formatName}-${codec.codec_name}-${i}`,
        label: `${type.toUpperCase()} 线路${i + 1}${codec.codec_name === 'hevc' ? ' (HEVC)' : ''}`,
        type,
        url: rawUrl,
        codec: codec.codec_name,
        proxyUrl: buildStreamProxyPath(rawUrl, 'bilibili', status.realRoomId),
      });
    }
  };

  for (const s of streams) {
    for (const fmt of s.format || []) {
      const codecs = [...(fmt.codec || [])].sort((a, b) => {
        if (a.codec_name === 'avc' && b.codec_name !== 'avc') return -1;
        if (b.codec_name === 'avc' && a.codec_name !== 'avc') return 1;
        return 0;
      });
      if (s.protocol_name === 'http_stream' && fmt.format_name === 'flv') {
        for (const c of codecs) {
          // 优先 AVC，仅在没有 AVC 时补充 HEVC
          if (c.codec_name === 'avc' || flvLines.length === 0) {
            pushCodecLines(flvLines, 'flv', fmt.format_name, c);
          }
        }
      } else if (s.protocol_name === 'http_hls' && (fmt.format_name === 'fmp4' || fmt.format_name === 'ts')) {
        for (const c of codecs) {
          if (c.codec_name === 'avc' || hlsLines.length === 0) {
            pushCodecLines(hlsLines, 'hls', fmt.format_name, c);
          }
        }
      }
    }
  }

  const qualities: QualityOption[] = Array.from(acceptQnSet)
    .sort((a, b) => b - a)
    .map((q) => ({
      id: String(q),
      label: qnLabelMap.get(q) || `画质 ${q}`,
      bitrate: q,
    }));

  // FLV 低延迟优先，HLS 作为备用回退线路
  const lines = [...flvLines.slice(0, 4), ...hlsLines.slice(0, 3)];

  return {
    platform: 'bilibili',
    roomId,
    realRoomId: status.realRoomId,
    isLive: true,
    title: status.title,
    name: status.name,
    avatar: status.avatar,
    cover: status.cover,
    viewers: status.viewers,
    qualities,
    currentQuality: String(currentQn),
    lines,
  };
}
