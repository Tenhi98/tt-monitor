import type { AppSettings, StreamInfo } from '../../shared/types';
import { buildPlatformHeaders, proxyFetch } from '../proxy';
import type { PlatformStatusResult } from './bilibili';

/**
 * 通过括号计数从 HTML 中安全提取 JS 对象字面量（避免贪婪正则被脚本内分号截断）
 */
export function extractJsonObject(html: string, markerRegex: RegExp): any | null {
  const match = markerRegex.exec(html);
  if (!match) return null;
  const startIdx = html.indexOf('{', match.index + match[0].length - 1);
  if (startIdx < 0) return null;

  let depth = 0;
  let inString = false;
  let escape = false;

  for (let i = startIdx; i < html.length; i++) {
    const ch = html[i];
    if (inString) {
      if (escape) {
        escape = false;
      } else if (ch === '\\') {
        escape = true;
      } else if (ch === '"') {
        inString = false;
      }
      continue;
    }
    if (ch === '"') {
      inString = true;
    } else if (ch === '{') {
      depth++;
    } else if (ch === '}') {
      depth--;
      if (depth === 0) {
        const raw = html.slice(startIdx, i + 1);
        try {
          return JSON.parse(raw);
        } catch {
          return null;
        }
      }
    }
  }
  return null;
}

function extractMetaContent(html: string, property: string): string | undefined {
  const re = new RegExp(`<meta\\s+property="${property}"\\s+content="([^"]*)"`, 'i');
  const match = html.match(re);
  if (!match) return undefined;
  return match[1]
    .replace(/&amp;/g, '&')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>');
}

function buildYouTubeTargetUrl(roomId: string): string {
  if (roomId.startsWith('UC')) {
    return `https://www.youtube.com/channel/${roomId}/live`;
  }
  if (roomId.startsWith('@')) {
    return `https://www.youtube.com/${encodeURI(roomId)}/live`;
  }
  if (roomId.startsWith('c/') || roomId.startsWith('user/')) {
    return `https://www.youtube.com/${roomId}/live`;
  }
  // 直接的 11 位视频 ID
  return `https://www.youtube.com/watch?v=${encodeURIComponent(roomId)}`;
}

export async function fetchYouTubeStatus(roomId: string, settings?: AppSettings): Promise<PlatformStatusResult & { liveVideoId?: string }> {
  const targetUrl = buildYouTubeTargetUrl(roomId);
  const headers = buildPlatformHeaders('youtube', settings);

  const resp = await proxyFetch(targetUrl, {
    headers,
    settings,
    useProxy: true,
    timeoutMs: 15000,
  });

  if (!resp.ok) {
    throw new Error(`YouTube 请求失败: HTTP ${resp.status}`);
  }
  const html = await resp.text();
  const player = extractJsonObject(html, /var\s+ytInitialPlayerResponse\s*=\s*\{/);
  const initialData = extractJsonObject(html, /var\s+ytInitialData\s*=\s*\{/);

  const videoDetails = player?.videoDetails;
  const micro = player?.microformat?.playerMicroformatRenderer;
  const liveBroadcast = micro?.liveBroadcastDetails;
  const playabilityStatus = player?.playabilityStatus?.status;
  const hasOfflineSlate = Boolean(
    player?.playabilityStatus?.liveStreamability?.liveStreamabilityRenderer?.offlineSlate
  );

  // 判断当前是否真正正在直播（排除预告倒计时与已结束回放）
  const isLive = Boolean(
    videoDetails?.isLive === true &&
      playabilityStatus === 'OK' &&
      !hasOfflineSlate &&
      liveBroadcast?.isLiveNow !== false
  );

  const videoId: string | undefined = videoDetails?.videoId;
  const channelId: string | undefined = videoDetails?.channelId || micro?.externalChannelId;

  let name =
    videoDetails?.author ||
    micro?.ownerChannelName ||
    initialData?.metadata?.channelMetadataRenderer?.title ||
    extractMetaContent(html, 'og:title')?.replace(/\s*-\s*YouTube$/i, '') ||
    roomId;

  // 避免未开播时把整个视频标题当频道名
  if (name === 'YouTube' || name === '- YouTube') {
    name = roomId;
  }

  let avatar: string | undefined =
    initialData?.metadata?.channelMetadataRenderer?.avatar?.thumbnails?.[0]?.url ||
    extractMetaContent(html, 'og:image');

  if (avatar && avatar.startsWith('http://')) {
    avatar = avatar.replace(/^http:/, 'https:');
  }

  const cover = isLive && videoId
    ? `https://i.ytimg.com/vi/${videoId}/hqdefault_live.jpg`
    : videoDetails?.thumbnail?.thumbnails?.slice(-1)?.[0]?.url || avatar;

  let viewers: number | undefined;
  const viewText = String(videoDetails?.viewCount || '').replace(/[^\d]/g, '');
  if (viewText) {
    const parsed = Number(viewText);
    if (Number.isFinite(parsed) && parsed > 0) viewers = parsed;
  }

  return {
    roomId,
    realRoomId: channelId || videoId || roomId,
    name,
    avatar,
    cover,
    title: isLive ? videoDetails?.title || '' : initialData?.metadata?.channelMetadataRenderer?.description?.slice(0, 60) || '',
    areaName: 'YouTube',
    isLive,
    viewers,
    liveVideoId: isLive ? videoId : undefined,
    url: targetUrl,
  };
}

export async function fetchYouTubeStream(
  roomId: string,
  _quality?: string,
  settings?: AppSettings
): Promise<StreamInfo> {
  const status = await fetchYouTubeStatus(roomId, settings);
  if (!status.isLive || !status.liveVideoId) {
    return {
      platform: 'youtube',
      roomId,
      realRoomId: status.realRoomId,
      isLive: false,
      title: status.title,
      name: status.name,
      avatar: status.avatar,
      cover: status.cover,
      viewers: status.viewers,
      qualities: [],
      lines: [],
      message: '频道当前未开播（或需配置代理访问油管）',
    };
  }

  const videoId = status.liveVideoId;
  return {
    platform: 'youtube',
    roomId,
    realRoomId: status.realRoomId,
    isLive: true,
    title: status.title,
    name: status.name,
    avatar: status.avatar,
    cover: status.cover,
    viewers: status.viewers,
    videoId,
    qualities: [{ id: 'auto', label: '自动 (YT)' }],
    currentQuality: 'auto',
    lines: [
      {
        id: 'yt-embed',
        label: 'YouTube 官方无Cookie播放',
        type: 'youtube',
        url: `https://www.youtube-nocookie.com/embed/${videoId}`,
      },
    ],
  };
}
