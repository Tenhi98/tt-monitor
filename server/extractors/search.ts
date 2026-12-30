import type {
  AppSettings,
  Platform,
  StreamerSearchItem,
  StreamerSearchResponse,
} from '../../shared/types';
import { buildPlatformHeaders, proxyFetch } from '../proxy';
import { extractJsonObject } from './youtube';

let cachedBuvid3: { value: string; expiresAt: number } | null = null;
const BUVId3_TTL_MS = 10 * 60 * 1000;

export function stripHtmlTags(raw: string): string {
  return raw
    .replace(/<[^>]*>/g, '')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&nbsp;/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

export function normalizeImageUrl(url?: string): string | undefined {
  if (!url || typeof url !== 'string') return undefined;
  const trimmed = url.trim();
  if (!trimmed) return undefined;
  if (trimmed.startsWith('//')) return `https:${trimmed}`;
  if (trimmed.startsWith('http://')) return `https://${trimmed.slice(7)}`;
  return trimmed;
}

export function formatCompactCount(num?: number): string | undefined {
  if (num === undefined || !Number.isFinite(num) || num <= 0) return undefined;
  if (num >= 10000) {
    return `${(num / 10000).toFixed(1)}万关注`;
  }
  return `${Math.round(num)}关注`;
}

export function parseBilibiliSearchResults(json: any, limit = 8): StreamerSearchItem[] {
  const list = Array.isArray(json?.data?.result) ? json.data.result : [];
  const seen = new Set<string>();
  const items: StreamerSearchItem[] = [];

  for (const raw of list) {
    const ridNum = Number(raw?.roomid);
    const roomId =
      Number.isFinite(ridNum) && ridNum > 0
        ? String(Math.floor(ridNum))
        : String(raw?.roomid || '').trim();
    if (!/^\d+$/.test(roomId) || seen.has(roomId)) continue;
    seen.add(roomId);

    const name = stripHtmlTags(String(raw?.uname || '')) || roomId;
    const title = stripHtmlTags(String(raw?.title || '')) || undefined;
    const areaName = stripHtmlTags(String(raw?.cate_name || '')) || undefined;
    const isLive = Boolean(raw?.is_live) || Number(raw?.live_status) === 1;
    const viewers = Number(raw?.online) > 0 ? Number(raw.online) : undefined;
    const followersText = formatCompactCount(Number(raw?.attentions));

    items.push({
      platform: 'bilibili',
      roomId,
      name,
      url: `https://live.bilibili.com/${roomId}`,
      avatar: normalizeImageUrl(raw?.uface || raw?.upic),
      title,
      areaName,
      isLive,
      viewers,
      followersText,
    });

    if (items.length >= limit) break;
  }

  return items;
}

export function parseDouyuSearchResults(
  showJson: any,
  userJson: any,
  limit = 8
): StreamerSearchItem[] {
  const showList = Array.isArray(showJson?.data?.relateShow) ? showJson.data.relateShow : [];
  const userList = Array.isArray(userJson?.data?.relateUser) ? userJson.data.relateUser : [];
  const map = new Map<string, StreamerSearchItem>();

  for (const raw of showList) {
    const roomId = String(raw?.rid || '').trim();
    if (!roomId || roomId === '0') continue;
    const existing = map.get(roomId);
    const name = stripHtmlTags(String(raw?.nickName || existing?.name || '')) || roomId;
    const title = stripHtmlTags(String(raw?.roomName || raw?.description || existing?.title || '')) || undefined;
    const areaName = stripHtmlTags(String(raw?.cateName || existing?.areaName || '')) || undefined;
    const isLive = Number(raw?.isLive) === 1 || Boolean(existing?.isLive);
    const hot = typeof raw?.hot === 'string' && raw.hot.trim() ? `热度 ${raw.hot.trim()}` : undefined;
    const fans = raw?.fansNumStr || raw?.followerCount;
    const followersText = fans ? `${String(fans).trim()}关注` : hot || existing?.followersText;

    map.set(roomId, {
      platform: 'douyu',
      roomId,
      name,
      url: `https://www.douyu.com/${roomId}`,
      avatar: normalizeImageUrl(raw?.avatar) || existing?.avatar,
      title,
      areaName,
      isLive,
      followersText,
    });
  }

  for (const entry of userList) {
    const raw = entry?.anchorInfo || entry;
    const roomId = String(raw?.rid || '').trim();
    if (!roomId || roomId === '0') continue;
    const existing = map.get(roomId);
    const name = stripHtmlTags(String(existing?.name || raw?.nickName || '')) || roomId;
    const title =
      existing?.title ||
      stripHtmlTags(String(raw?.roomName || raw?.description || '')) ||
      undefined;
    const areaName = existing?.areaName || stripHtmlTags(String(raw?.cateName || '')) || undefined;
    const isLive = Boolean(existing?.isLive) || Number(raw?.isLive) === 1;
    const fans = raw?.fansNumStr || raw?.followerCount;
    const followersText = fans
      ? `${String(fans).trim()}关注`
      : existing?.followersText || formatCompactCount(Number(raw?.fansNum));

    map.set(roomId, {
      platform: 'douyu',
      roomId,
      name,
      url: `https://www.douyu.com/${roomId}`,
      avatar: existing?.avatar || normalizeImageUrl(raw?.avatar),
      title,
      areaName,
      isLive,
      followersText,
    });
  }

  return Array.from(map.values()).slice(0, limit);
}

export function parseHuyaSearchResults(json: any, limit = 8): StreamerSearchItem[] {
  const docs3 = Array.isArray(json?.response?.['3']?.docs) ? json.response['3'].docs : [];
  const docs1 = Array.isArray(json?.response?.['1']?.docs) ? json.response['1'].docs : [];
  const map = new Map<string, StreamerSearchItem>();

  for (const doc of docs3) {
    const roomId = String(doc?.room_id || doc?.game_privateHost || '').trim();
    if (!roomId || roomId === '0') continue;
    const existing = map.get(roomId);
    const name = stripHtmlTags(String(doc?.game_nick || existing?.name || '')) || roomId;
    const title =
      stripHtmlTags(String(doc?.game_introduction || doc?.game_roomName || existing?.title || '')) ||
      undefined;
    const areaName = stripHtmlTags(String(doc?.gameName || existing?.areaName || '')) || undefined;
    const viewers =
      Number(doc?.game_total_count) > 0 ? Number(doc.game_total_count) : existing?.viewers;

    map.set(roomId, {
      platform: 'huya',
      roomId,
      name,
      url: `https://www.huya.com/${roomId}`,
      avatar: normalizeImageUrl(doc?.game_imgUrl) || existing?.avatar,
      title,
      areaName,
      isLive: true,
      viewers,
      followersText: existing?.followersText,
    });
  }

  for (const doc of docs1) {
    const roomId = String(doc?.room_id || doc?.game_privateHost || '').trim();
    if (!roomId || roomId === '0') continue;
    const existing = map.get(roomId);
    const name = stripHtmlTags(String(existing?.name || doc?.game_nick || '')) || roomId;
    const title =
      existing?.title ||
      stripHtmlTags(
        String(doc?.live_intro || doc?.game_roomName || doc?.recommended_text || '')
      ) ||
      undefined;
    const areaName =
      existing?.areaName ||
      stripHtmlTags(String(doc?.game_name || doc?.rec_game_name || '')) ||
      undefined;
    const isLive = Boolean(existing?.isLive) || Boolean(doc?.gameLiveOn);

    map.set(roomId, {
      platform: 'huya',
      roomId,
      name,
      url: `https://www.huya.com/${roomId}`,
      avatar:
        normalizeImageUrl(doc?.game_avatarUrl180 || doc?.game_avatarUrl52) ||
        existing?.avatar,
      title,
      areaName,
      isLive,
      viewers: existing?.viewers,
      followersText: existing?.followersText,
    });
  }

  return Array.from(map.values()).slice(0, limit);
}

export function parseYouTubeSearchHtml(html: string, limit = 8): StreamerSearchItem[] {
  const data =
    extractJsonObject(html, /var\s+ytInitialData\s*=\s*\{/) ||
    extractJsonObject(html, /ytInitialData\s*=\s*\{/);
  if (!data) return [];

  const sections =
    data?.contents?.twoColumnSearchResultsRenderer?.primaryContents?.sectionListRenderer?.contents || [];
  const seen = new Set<string>();
  const items: StreamerSearchItem[] = [];

  for (const sec of sections) {
    const list = sec?.itemSectionRenderer?.contents;
    if (!Array.isArray(list)) continue;
    for (const entry of list) {
      const ch = entry?.channelRenderer;
      if (!ch) continue;

      const channelId = String(ch.channelId || '').trim();
      const canonicalBaseUrl = String(
        ch?.navigationEndpoint?.browseEndpoint?.canonicalBaseUrl || ''
      ).trim();
      const roomId = canonicalBaseUrl.startsWith('/@')
        ? canonicalBaseUrl.slice(1)
        : channelId;
      if (!roomId) continue;

      const dedupKey = roomId.toLowerCase();
      if (seen.has(dedupKey)) continue;
      seen.add(dedupKey);

      const urlPath = canonicalBaseUrl || `/channel/${channelId}`;
      const name =
        stripHtmlTags(
          String(
            ch?.title?.simpleText ||
              (Array.isArray(ch?.title?.runs) ? ch.title.runs.map((r: any) => r.text).join('') : '') ||
              roomId
          )
        ) || roomId;

      const descRuns = Array.isArray(ch?.descriptionSnippet?.runs)
        ? ch.descriptionSnippet.runs.map((r: any) => r?.text || '').join('').trim()
        : '';
      const followersText =
        ch?.videoCountText?.simpleText || ch?.subscriberCountText?.simpleText || undefined;
      const thumbs = Array.isArray(ch?.thumbnail?.thumbnails) ? ch.thumbnail.thumbnails : [];
      const avatar = normalizeImageUrl(thumbs[thumbs.length - 1]?.url);

      items.push({
        platform: 'youtube',
        roomId,
        name,
        url: `https://www.youtube.com${urlPath}`,
        avatar,
        title: descRuns || undefined,
        isLive: false,
        followersText,
      });

      if (items.length >= limit) return items;
    }
  }

  return items;
}

export function rankSearchResults(
  items: StreamerSearchItem[],
  query: string
): StreamerSearchItem[] {
  const q = query.trim().toLowerCase();
  const score = (item: StreamerSearchItem): number => {
    if (!q) return 0;
    const name = item.name.toLowerCase();
    const roomId = item.roomId.toLowerCase();
    if (name === q || roomId === q) return 3;
    if (name.startsWith(q) || roomId.startsWith(q)) return 2;
    if (name.includes(q) || roomId.includes(q)) return 1;
    return 0;
  };

  return items
    .map((item, idx) => ({ item, idx, matchScore: score(item) }))
    .sort((a, b) => {
      if (a.matchScore !== b.matchScore) return b.matchScore - a.matchScore;
      if (a.item.isLive !== b.item.isLive) return a.item.isLive ? -1 : 1;
      return a.idx - b.idx;
    })
    .map((entry) => entry.item);
}

async function getBilibiliBuvid3(settings?: AppSettings): Promise<string> {
  const cookie = settings?.cookies?.bilibili || '';
  const match = cookie.match(/(?:^|;\s*)buvid3=([^;]+)/);
  if (match?.[1]) return match[1].trim();

  if (cachedBuvid3 && Date.now() < cachedBuvid3.expiresAt) {
    return cachedBuvid3.value;
  }

  try {
    const resp = await proxyFetch('https://api.bilibili.com/x/frontend/finger/spi', {
      headers: buildPlatformHeaders('bilibili'),
      timeoutMs: 6000,
    });
    if (resp.ok) {
      const json = JSON.parse(await resp.text());
      const val = typeof json?.data?.b_3 === 'string' ? json.data.b_3 : '';
      if (val) {
        cachedBuvid3 = { value: val, expiresAt: Date.now() + BUVId3_TTL_MS };
        return val;
      }
    }
  } catch {
    // 忽略 spi 获取失败，继续请求搜索接口
  }
  return '';
}

async function searchBilibili(
  query: string,
  settings?: AppSettings,
  limit = 8
): Promise<StreamerSearchItem[]> {
  const headers = buildPlatformHeaders('bilibili', settings);
  headers.Referer = 'https://search.bilibili.com/';
  headers.Origin = 'https://search.bilibili.com';

  const buvid3 = await getBilibiliBuvid3(settings);
  if (buvid3 && (!headers.Cookie || !/(?:^|;\s*)buvid3=/.test(headers.Cookie))) {
    headers.Cookie = headers.Cookie ? `${headers.Cookie}; buvid3=${buvid3}` : `buvid3=${buvid3}`;
  }

  const url = `https://api.bilibili.com/x/web-interface/search/type?search_type=live_user&keyword=${encodeURIComponent(query)}&page=1`;
  const resp = await proxyFetch(url, { headers, timeoutMs: 8000 });
  if (!resp.ok) {
    throw new Error(`HTTP ${resp.status}`);
  }
  const json = JSON.parse(await resp.text());
  if (json.code && json.code !== 0) {
    throw new Error(json.message || `B站搜索异常 (${json.code})`);
  }
  return parseBilibiliSearchResults(json, limit);
}

async function searchDouyu(query: string, limit = 8): Promise<StreamerSearchItem[]> {
  const headers = buildPlatformHeaders('douyu');
  headers.Referer = 'https://www.douyu.com/search/';
  const kw = encodeURIComponent(query);

  const [showRes, userRes] = await Promise.allSettled([
    proxyFetch(
      `https://www.douyu.com/japi/search/api/searchShow?kw=${kw}&page=1&pageSize=${limit}`,
      { headers, timeoutMs: 8000 }
    ),
    proxyFetch(
      `https://www.douyu.com/japi/search/api/searchUser?kw=${kw}&page=1&pageSize=${limit}`,
      { headers, timeoutMs: 8000 }
    ),
  ]);

  let showJson: any = null;
  let userJson: any = null;
  let lastErr = '';

  if (showRes.status === 'fulfilled' && showRes.value.ok) {
    showJson = JSON.parse(await showRes.value.text());
  } else if (showRes.status === 'rejected') {
    lastErr = showRes.reason?.message || '请求失败';
  }

  if (userRes.status === 'fulfilled' && userRes.value.ok) {
    userJson = JSON.parse(await userRes.value.text());
  } else if (userRes.status === 'rejected') {
    lastErr = userRes.reason?.message || '请求失败';
  }

  if (!showJson && !userJson) {
    throw new Error(lastErr || '斗鱼搜索失败');
  }

  return parseDouyuSearchResults(showJson, userJson, limit);
}

async function searchHuya(query: string, limit = 8): Promise<StreamerSearchItem[]> {
  const headers = buildPlatformHeaders('huya');
  headers.Referer = 'https://www.huya.com/search/';
  const url = `https://search.cdn.huya.com/?m=Search&do=getSearchContent&q=${encodeURIComponent(query)}&uid=0&v=4&typ=-5&livestate=0&rows=${limit}&start=0`;
  const resp = await proxyFetch(url, { headers, timeoutMs: 8000 });
  if (!resp.ok) {
    throw new Error(`HTTP ${resp.status}`);
  }
  const json = JSON.parse(await resp.text());
  return parseHuyaSearchResults(json, limit);
}

async function searchYouTube(
  query: string,
  settings?: AppSettings,
  limit = 6
): Promise<StreamerSearchItem[]> {
  const headers = buildPlatformHeaders('youtube', settings);
  const url = `https://www.youtube.com/results?search_query=${encodeURIComponent(query)}&sp=EgIQAg%3D%3D`;
  const resp = await proxyFetch(url, {
    headers,
    settings,
    useProxy: true,
    timeoutMs: 8000,
  });
  if (!resp.ok) {
    throw new Error(`HTTP ${resp.status}`);
  }
  const html = await resp.text();
  return parseYouTubeSearchHtml(html, limit);
}

export async function searchPlatformStreamers(
  query: string,
  platform: 'all' | Platform = 'all',
  settings?: AppSettings,
  limitPerPlatform = 8
): Promise<StreamerSearchResponse> {
  const cleanQuery = query.trim();
  if (!cleanQuery) {
    return { query: '', items: [] };
  }

  const targets: Platform[] =
    platform === 'all' ? ['bilibili', 'douyu', 'huya', 'youtube'] : [platform];

  const results = await Promise.allSettled(
    targets.map(async (p) => {
      switch (p) {
        case 'bilibili':
          return await searchBilibili(cleanQuery, settings, limitPerPlatform);
        case 'douyu':
          return await searchDouyu(cleanQuery, limitPerPlatform);
        case 'huya':
          return await searchHuya(cleanQuery, limitPerPlatform);
        case 'youtube':
          return await searchYouTube(
            cleanQuery,
            settings,
            platform === 'all' ? Math.min(limitPerPlatform, 6) : limitPerPlatform
          );
      }
    })
  );

  const allItems: StreamerSearchItem[] = [];
  const errors: Partial<Record<Platform, string>> = {};
  let hasErrors = false;

  targets.forEach((p, idx) => {
    const res = results[idx];
    if (res.status === 'fulfilled') {
      allItems.push(...res.value);
    } else {
      hasErrors = true;
      errors[p] = res.reason?.message || '搜索请求失败';
    }
  });

  return {
    query: cleanQuery,
    items: rankSearchResults(allItems, cleanQuery),
    ...(hasErrors ? { errors } : {}),
  };
}
