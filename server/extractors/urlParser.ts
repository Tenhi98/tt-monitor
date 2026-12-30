import type { ParsedTarget } from '../../shared/types';

/**
 * 解析 B站 / 斗鱼 / 虎牙 / 油管 的任意直播间链接、频道链接或 handle
 */
export function parseLiveUrl(input: string): ParsedTarget | null {
  const raw = input.trim();
  if (!raw) return null;

  // 支持直接输入 @youtubeHandle
  if (/^@[A-Za-z0-9._-]+$/.test(raw)) {
    return {
      platform: 'youtube',
      roomId: raw,
      canonicalUrl: `https://www.youtube.com/${raw}/live`,
    };
  }

  // 支持直接输入 yt:UC... 或 bili:12345 / dy:12345 / hy:uzi 等简写
  const prefixMatch = raw.match(/^(bili|bilibili|dy|douyu|hy|huya|yt|youtube):(.+)$/i);
  if (prefixMatch) {
    const p = prefixMatch[1].toLowerCase();
    const id = prefixMatch[2].trim();
    if (!id) return null;
    if (p === 'bili' || p === 'bilibili') {
      return { platform: 'bilibili', roomId: id, canonicalUrl: `https://live.bilibili.com/${id}` };
    }
    if (p === 'dy' || p === 'douyu') {
      return { platform: 'douyu', roomId: id, canonicalUrl: `https://www.douyu.com/${id}` };
    }
    if (p === 'hy' || p === 'huya') {
      return { platform: 'huya', roomId: id, canonicalUrl: `https://www.huya.com/${id}` };
    }
    if (p === 'yt' || p === 'youtube') {
      const normalized = id.startsWith('@') || id.startsWith('UC') ? id : `@${id}`;
      return {
        platform: 'youtube',
        roomId: normalized,
        canonicalUrl: normalized.startsWith('UC')
          ? `https://www.youtube.com/channel/${normalized}/live`
          : `https://www.youtube.com/${normalized}/live`,
      };
    }
  }

  // 若缺少协议则自动补全 https://
  let urlStr = raw;
  if (!/^https?:\/\//i.test(urlStr)) {
    if (/^(live\.bilibili\.com|www\.douyu\.com|douyu\.com|m\.douyu\.com|www\.huya\.com|huya\.com|m\.huya\.com|www\.youtube\.com|youtube\.com|m\.youtube\.com|youtu\.be)\//i.test(urlStr)) {
      urlStr = `https://${urlStr}`;
    } else {
      return null;
    }
  }

  let parsed: URL;
  try {
    parsed = new URL(urlStr);
  } catch {
    return null;
  }

  const host = parsed.hostname.toLowerCase().replace(/^www\./, '');
  const pathname = parsed.pathname.replace(/\/+$/, '');

  // B站
  if (host === 'live.bilibili.com') {
    const match = pathname.match(/^\/(?:blanc\/|h5\/)?(\d+)/);
    if (!match) return null;
    const roomId = match[1];
    return {
      platform: 'bilibili',
      roomId,
      canonicalUrl: `https://live.bilibili.com/${roomId}`,
    };
  }

  // 斗鱼
  if (host === 'douyu.com' || host === 'm.douyu.com') {
    const ridQuery = parsed.searchParams.get('rid');
    if (ridQuery && /^\d+$/.test(ridQuery)) {
      return {
        platform: 'douyu',
        roomId: ridQuery,
        canonicalUrl: `https://www.douyu.com/${ridQuery}`,
      };
    }
    const match = pathname.match(/^\/(?:topic\/[^/?#]+|beta\/)?(\d+)/);
    if (match) {
      return {
        platform: 'douyu',
        roomId: match[1],
        canonicalUrl: `https://www.douyu.com/${match[1]}`,
      };
    }
    const slugMatch = pathname.match(/^\/([A-Za-z0-9_-]+)$/);
    if (slugMatch && !['directory', 'cate', 'g_all'].includes(slugMatch[1].toLowerCase())) {
      return {
        platform: 'douyu',
        roomId: slugMatch[1],
        canonicalUrl: `https://www.douyu.com/${slugMatch[1]}`,
      };
    }
    return null;
  }

  // 虎牙
  if (host === 'huya.com' || host === 'm.huya.com') {
    const match = pathname.match(/^\/([A-Za-z0-9_.-]+)/);
    if (!match) return null;
    const roomId = match[1];
    if (['g', 'cache.php', 'video', 'l'].includes(roomId.toLowerCase())) return null;
    return {
      platform: 'huya',
      roomId,
      canonicalUrl: `https://www.huya.com/${roomId}`,
    };
  }

  // 油管 youtu.be 短链
  if (host === 'youtu.be') {
    const match = pathname.match(/^\/([A-Za-z0-9_-]{11})/);
    if (!match) return null;
    return {
      platform: 'youtube',
      roomId: match[1],
      canonicalUrl: `https://www.youtube.com/watch?v=${match[1]}`,
      isDirectVideo: true,
    };
  }

  // 油管 youtube.com
  if (host === 'youtube.com' || host === 'm.youtube.com' || host === 'music.youtube.com') {
    // /watch?v=...
    if (pathname === '/watch') {
      const v = parsed.searchParams.get('v');
      if (v && /^[A-Za-z0-9_-]{6,}$/.test(v)) {
        return {
          platform: 'youtube',
          roomId: v,
          canonicalUrl: `https://www.youtube.com/watch?v=${v}`,
          isDirectVideo: true,
        };
      }
    }

    // /live/{videoId}
    const liveMatch = pathname.match(/^\/live\/([A-Za-z0-9_-]{6,})/);
    if (liveMatch) {
      return {
        platform: 'youtube',
        roomId: liveMatch[1],
        canonicalUrl: `https://www.youtube.com/watch?v=${liveMatch[1]}`,
        isDirectVideo: true,
      };
    }

    // /channel/UC...
    const channelMatch = pathname.match(/^\/channel\/(UC[A-Za-z0-9_-]+)/);
    if (channelMatch) {
      return {
        platform: 'youtube',
        roomId: channelMatch[1],
        canonicalUrl: `https://www.youtube.com/channel/${channelMatch[1]}/live`,
      };
    }

    // /@handle
    const handleMatch = pathname.match(/^\/(@[^/]+)/);
    if (handleMatch) {
      const handle = decodeURIComponent(handleMatch[1]);
      return {
        platform: 'youtube',
        roomId: handle,
        canonicalUrl: `https://www.youtube.com/${encodeURI(handle)}/live`,
      };
    }

    // /c/customName or /user/userName
    const customMatch = pathname.match(/^\/(c|user)\/([^/]+)/);
    if (customMatch) {
      const kind = customMatch[1];
      const name = decodeURIComponent(customMatch[2]);
      return {
        platform: 'youtube',
        roomId: `${kind}/${name}`,
        canonicalUrl: `https://www.youtube.com/${kind}/${encodeURIComponent(name)}/live`,
      };
    }
  }

  return null;
}
