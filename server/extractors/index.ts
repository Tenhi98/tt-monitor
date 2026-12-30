import type { AppSettings, Platform, StreamInfo } from '../../shared/types';
import { fetchBilibiliStatus, fetchBilibiliStream, type PlatformStatusResult } from './bilibili';
import { fetchDouyuStatus, fetchDouyuStream } from './douyu';
import { fetchHuyaStatus, fetchHuyaStream } from './huya';
import { fetchYouTubeStatus, fetchYouTubeStream } from './youtube';

export { parseLiveUrl } from './urlParser';
export { searchPlatformStreamers } from './search';
export type { PlatformStatusResult };

export async function fetchPlatformStatus(
  platform: Platform,
  roomId: string,
  settings?: AppSettings
): Promise<PlatformStatusResult & { liveVideoId?: string }> {
  switch (platform) {
    case 'bilibili':
      return fetchBilibiliStatus(roomId, settings);
    case 'douyu':
      return fetchDouyuStatus(roomId, settings);
    case 'huya':
      return fetchHuyaStatus(roomId, settings);
    case 'youtube':
      return fetchYouTubeStatus(roomId, settings);
  }
}

export async function fetchPlatformStream(
  platform: Platform,
  roomId: string,
  quality?: string,
  settings?: AppSettings
): Promise<StreamInfo> {
  switch (platform) {
    case 'bilibili':
      return fetchBilibiliStream(roomId, quality, settings);
    case 'douyu':
      return fetchDouyuStream(roomId, quality, settings);
    case 'huya':
      return fetchHuyaStream(roomId, quality, settings);
    case 'youtube':
      return fetchYouTubeStream(roomId, quality, settings);
  }
}
