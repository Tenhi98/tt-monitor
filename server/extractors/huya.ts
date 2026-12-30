import crypto from 'node:crypto';
import type { AppSettings, QualityOption, StreamInfo, StreamLine } from '../../shared/types';
import { buildPlatformHeaders, buildStreamProxyPath, MOBILE_UA, proxyFetch } from '../proxy';
import type { PlatformStatusResult } from './bilibili';

function md5(input: string): string {
  return crypto.createHash('md5').update(input).digest('hex');
}

export function signHuyaAntiCode(
  antiCode: string,
  streamName: string,
  ratio?: number,
  cookieStr?: string
): string {
  const params = new URLSearchParams(antiCode);
  const fmEncoded = params.get('fm');
  if (!fmEncoded) {
    if (ratio && ratio > 0) {
      params.set('ratio', String(ratio));
      return params.toString();
    }
    return antiCode;
  }

  const cookieUidMatch = cookieStr?.match(/(?:^|;\s*)yyuid=(\d+)/i);
  const uid = cookieUidMatch?.[1]
    ? cookieUidMatch[1]
    : String(1463983692000 + Math.floor(Math.random() * 100000));
  const seqid = (BigInt(uid) + BigInt(Date.now())).toString();
  const ctype = params.get('ctype') || 'huya_live';
  const t = params.get('t') || '100';
  const fs = params.get('fs') || 'bgct';
  const sv = params.get('sv') || '';
  const wsTime = Math.floor(Date.now() / 1000 + 21600).toString(16);

  const ss = md5(`${seqid}|${ctype}|${t}`);
  let fmDecoded = '';
  try {
    fmDecoded = Buffer.from(decodeURIComponent(fmEncoded), 'base64').toString('utf-8');
  } catch {
    fmDecoded = Buffer.from(fmEncoded, 'base64').toString('utf-8');
  }

  const wsSecretRaw = fmDecoded
    .replace(/\$0/g, uid)
    .replace(/\$1/g, streamName)
    .replace(/\$2/g, ss)
    .replace(/\$3/g, wsTime);
  const wsSecret = md5(wsSecretRaw);

  const out = new URLSearchParams(params);
  out.delete('fm');
  out.set('wsSecret', wsSecret);
  out.set('wsTime', wsTime);
  out.set('seqid', seqid);
  out.set('ctype', ctype);
  out.set('ver', '1');
  out.set('fs', fs);
  out.set('u', uid);
  out.set('t', t);
  if (sv) out.set('sv', sv);
  if (ratio && ratio > 0) {
    out.set('ratio', String(ratio));
  } else {
    out.delete('ratio');
  }
  return out.toString();
}

async function resolveHuyaNumericRoomId(roomId: string, settings?: AppSettings): Promise<string> {
  if (/^\d+$/.test(roomId)) return roomId;
  const headers = buildPlatformHeaders('huya', settings, roomId, { 'User-Agent': MOBILE_UA });
  const resp = await proxyFetch(`https://m.huya.com/${encodeURIComponent(roomId)}`, {
    headers,
    timeoutMs: 10000,
  });
  if (!resp.ok) {
    throw new Error(`虎牙短房号解析失败: HTTP ${resp.status}`);
  }
  const html = await resp.text();
  const match =
    html.match(/"lProfileRoom"\s*:\s*(\d+)/) ||
    html.match(/"profileRoom"\s*:\s*(\d+)/) ||
    html.match(/data-roomid="(\d+)"/);
  if (!match) {
    throw new Error(`未能解析虎牙房间 ${roomId} 的数字房号`);
  }
  return match[1];
}

async function fetchHuyaProfileRoom(roomId: string, settings?: AppSettings): Promise<any> {
  const numericId = await resolveHuyaNumericRoomId(roomId, settings);
  const headers = buildPlatformHeaders('huya', settings, numericId, {
    'User-Agent': MOBILE_UA,
  });
  const resp = await proxyFetch(
    `https://mp.huya.com/cache.php?m=Live&do=profileRoom&roomid=${encodeURIComponent(numericId)}`,
    { headers, timeoutMs: 10000 }
  );
  if (!resp.ok) {
    throw new Error(`虎牙房间接口异常: HTTP ${resp.status}`);
  }
  const json = JSON.parse(await resp.text());
  if (json.status !== 200 || !json.data) {
    throw new Error(json.message || `虎牙房间 ${roomId} 不存在`);
  }
  return json.data;
}

export async function fetchHuyaStatus(roomId: string, settings?: AppSettings): Promise<PlatformStatusResult> {
  const data = await fetchHuyaProfileRoom(roomId, settings);
  const profile = data.profileInfo || {};
  const liveData = data.liveData || {};
  const realRoomId = String(profile.profileRoom || roomId);
  const liveStatus = String(data.liveStatus || '').toUpperCase();
  const isLive = liveStatus === 'ON';
  const isReplay = liveStatus === 'REPLAY';

  return {
    roomId,
    realRoomId,
    name: profile.nick || `虎牙房间 ${realRoomId}`,
    avatar: profile.avatar180 ? String(profile.avatar180).replace(/^http:/, 'https:') : undefined,
    cover: liveData.screenshot ? String(liveData.screenshot).replace(/^http:/, 'https:') : undefined,
    title: liveData.introduction || liveData.roomName || '',
    areaName: liveData.gameFullName || '',
    isLive,
    isReplay,
    viewers: typeof liveData.totalCount === 'number' ? liveData.totalCount : undefined,
    url: `https://www.huya.com/${realRoomId}`,
  };
}

export async function fetchHuyaStream(
  roomId: string,
  quality?: string,
  settings?: AppSettings
): Promise<StreamInfo> {
  const data = await fetchHuyaProfileRoom(roomId, settings);
  const profile = data.profileInfo || {};
  const liveData = data.liveData || {};
  const realRoomId = String(profile.profileRoom || roomId);
  const liveStatus = String(data.liveStatus || '').toUpperCase();
  const isLive = liveStatus === 'ON';

  const baseInfo = {
    platform: 'huya' as const,
    roomId,
    realRoomId,
    title: liveData.introduction || liveData.roomName || '',
    name: profile.nick || `虎牙房间 ${realRoomId}`,
    avatar: profile.avatar180 ? String(profile.avatar180).replace(/^http:/, 'https:') : undefined,
    cover: liveData.screenshot ? String(liveData.screenshot).replace(/^http:/, 'https:') : undefined,
    viewers: typeof liveData.totalCount === 'number' ? liveData.totalCount : undefined,
    extra: {
      uid: String(profile.uid || ''),
      topSid: String(liveData.channel || profile.uid || ''),
      subSid: String(liveData.liveChannel || profile.uid || ''),
    },
  };

  if (!isLive) {
    return {
      ...baseInfo,
      isLive: false,
      isReplay: liveStatus === 'REPLAY',
      qualities: [],
      lines: [],
      message: liveStatus === 'REPLAY' ? '当前为录像轮播' : '主播暂未开播',
    };
  }

  // 注意：虎牙接口字段原样拼写为 baseSteamInfoList（非 Stream）
  const streamList: any[] = data.stream?.baseSteamInfoList || [];
  const multiList: Array<{ sDisplayName: string; iBitRate: number }> = data.stream?.vMultiStreamInfo || [];
  if (streamList.length === 0) {
    throw new Error('虎牙未返回可用直播流列表');
  }

  const qualities: QualityOption[] =
    multiList.length > 0
      ? multiList.map((m) => ({
          id: String(m.iBitRate),
          label: m.sDisplayName || `${m.iBitRate}k`,
          bitrate: m.iBitRate,
        }))
      : [{ id: '0', label: '原画' }];

  const selectedRatio = quality && /^\d+$/.test(quality) ? Number(quality) : 0;
  const CDN_PRIORITY: Record<string, number> = { TX: 0, AL: 1, HS: 2 };
  const sortedStreamList = [...streamList].sort((a, b) => {
    const pa = CDN_PRIORITY[String(a?.sCdnType || '').toUpperCase()] ?? 99;
    const pb = CDN_PRIORITY[String(b?.sCdnType || '').toUpperCase()] ?? 99;
    return pa - pb;
  });

  const flvLines: StreamLine[] = [];
  const hlsLines: StreamLine[] = [];

  for (let i = 0; i < sortedStreamList.length; i++) {
    const s = sortedStreamList[i];
    const cdn = s.sCdnType || `CDN${i + 1}`;
    const streamName = s.sStreamName;
    if (!streamName) continue;

    if (s.sFlvUrl && s.sFlvAntiCode) {
      const host = String(s.sFlvUrl).replace(/^http:/, 'https:').replace(/\/+$/, '');
      const suffix = s.sFlvUrlSuffix || 'flv';
      const signed = signHuyaAntiCode(
        s.sFlvAntiCode,
        streamName,
        selectedRatio,
        settings?.cookies?.huya
      );
      const rawUrl = `${host}/${streamName}.${suffix}?${signed}`;
      flvLines.push({
        id: `huya-flv-${cdn}`,
        label: `FLV (${cdn})`,
        type: 'flv',
        url: rawUrl,
        proxyUrl: buildStreamProxyPath(rawUrl, 'huya', realRoomId),
      });
    }

    if (s.sHlsUrl && s.sHlsAntiCode) {
      const host = String(s.sHlsUrl).replace(/^http:/, 'https:').replace(/\/+$/, '');
      const suffix = s.sHlsUrlSuffix || 'm3u8';
      const signed = signHuyaAntiCode(
        s.sHlsAntiCode,
        streamName,
        selectedRatio,
        settings?.cookies?.huya
      );
      const rawUrl = `${host}/${streamName}.${suffix}?${signed}`;
      hlsLines.push({
        id: `huya-hls-${cdn}`,
        label: `HLS (${cdn})`,
        type: 'hls',
        url: rawUrl,
        proxyUrl: buildStreamProxyPath(rawUrl, 'huya', realRoomId),
      });
    }
  }

  return {
    ...baseInfo,
    isLive: true,
    qualities,
    currentQuality: selectedRatio > 0 ? String(selectedRatio) : qualities[0]?.id,
    lines: [...flvLines.slice(0, 3), ...hlsLines.slice(0, 3)],
  };
}
