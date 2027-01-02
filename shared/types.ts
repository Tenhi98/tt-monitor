export type Platform = 'bilibili' | 'douyu' | 'huya' | 'youtube';

export type LayoutMode = 'grid' | 'free';

export type AudioMode = 'solo' | 'mix';

export type GridPreset = 'auto' | '1' | '2' | '1+2' | '2x2' | '1+3' | '2x3' | '3x3';

export type ProxyMode = 'system' | 'direct' | 'custom';

export type DanmakuArea = 'quarter' | 'half' | 'threeQuarters' | 'full';

export interface PlatformMeta {
  label: string;
  shortLabel: string;
  color: string;
}

export const PLATFORM_META: Record<Platform, PlatformMeta> = {
  bilibili: { label: 'B站', shortLabel: 'B站', color: '#FB7299' },
  douyu: { label: '斗鱼', shortLabel: '斗鱼', color: '#FF6A1A' },
  huya: { label: '虎牙', shortLabel: '虎牙', color: '#FFB800' },
  youtube: { label: '油管', shortLabel: 'YT', color: '#FF3333' },
};

export interface StreamerGroup {
  id: string;
  name: string;
  order: number;
  parentId?: string;
  color?: string;
}

export const GROUP_COLOR_PRESETS = [
  '#38BDF8',
  '#34D399',
  '#FB7185',
  '#FBBF24',
  '#A78BFA',
  '#FB923C',
  '#2DD4BF',
  '#94A3B8',
] as const;

export interface Streamer {
  id: string;
  platform: Platform;
  roomId: string;        // 用户输入或解析出的 ID（如 B站房号、油管 @handle / UC... / videoId）
  realRoomId?: string;   // 平台内部真实长房号或数字房号
  url: string;           // 原始/规范化官方直播间地址
  alias?: string;        // 用户自定义备注名
  name: string;          // 平台主播昵称
  avatar?: string;
  cover?: string;
  title?: string;
  areaName?: string;
  groupId: string;
  pinned?: boolean;
  notifyOnLive?: boolean;
  isLive: boolean;
  isReplay?: boolean;
  liveVideoId?: string;  // 油管当前正在直播的 videoId
  viewers?: number;
  lastCheckedAt?: number;
  lastLiveAt?: number;
  lastError?: string;
  createdAt: number;
}

export interface ParsedTarget {
  platform: Platform;
  roomId: string;
  canonicalUrl: string;
  isDirectVideo?: boolean; // YouTube 直接视频/直播链接
}

export interface StreamerSearchItem {
  platform: Platform;
  roomId: string;
  name: string;
  url: string;
  avatar?: string;
  title?: string;
  areaName?: string;
  isLive: boolean;
  viewers?: number;
  followersText?: string;
}

export interface StreamerSearchResponse {
  query: string;
  items: StreamerSearchItem[];
  errors?: Partial<Record<Platform, string>>;
}

export interface QualityOption {
  id: string;            // 传回后端的清晰度参数（B站 qn / 斗鱼 rate / 虎牙 iBitRate）
  label: string;         // 如「原画」「蓝光」「超清」「高清」「流畅」
  bitrate?: number;
}

export interface StreamLine {
  id: string;
  label: string;
  type: 'flv' | 'hls' | 'youtube';
  url: string;           // 原始真实流地址
  proxyUrl?: string;     // 本地反代地址（前端直接使用）
  codec?: string;
}

export interface StreamInfo {
  platform: Platform;
  roomId: string;
  realRoomId?: string;
  isLive: boolean;
  isReplay?: boolean;
  title?: string;
  name?: string;
  avatar?: string;
  cover?: string;
  viewers?: number;
  videoId?: string;      // YouTube embed videoId
  qualities: QualityOption[];
  currentQuality?: string;
  lines: StreamLine[];
  extra?: Record<string, string>; // 弹幕需要的额外信息（如虎牙 uid/topSid/subSid）
  message?: string;
}

export interface FreeRect {
  x: number;
  y: number;
  width: number;
  height: number;
  zIndex: number;
}

export interface LayoutPreset {
  id: string;
  name: string;
  mode: LayoutMode;
  gridPreset: GridPreset;
  streamerIds: string[];
  freeRects: Record<string, FreeRect>;
  createdAt: number;
}

export interface ActiveSession {
  mode: LayoutMode;
  gridPreset: GridPreset;
  watchedIds: string[];
  freeRects: Record<string, FreeRect>;
  soloStreamerId: string | null;
  audioMode?: AudioMode;
  unmutedStreamerIds?: string[];
  globalMuted: boolean;
  volume: number;
}

export interface AppSettings {
  proxyMode: ProxyMode;
  proxyUrl: string;
  pollIntervalSec: number;
  enableNotifications: boolean;
  adBlockEnabled: boolean;
  subScreenLowQuality: boolean;
  danmakuEnabled: boolean;
  danmakuOpacity: number;    // 0.2 ~ 1
  danmakuFontSize: number;   // 12 ~ 28
  danmakuArea: DanmakuArea;  // 显示区域：1/4屏 / 半屏 / 3/4屏 / 全屏
  danmakuPureMode: boolean;  // 纯净模式：过滤礼物/进场/广告/抽奖
  defaultQuality: 'highest' | 'balanced' | 'low';
  cookies: {
    bilibili: string;
    douyu: string;
    huya: string;
  };
}

export interface AppConfig {
  version: number;
  groups: StreamerGroup[];
  streamers: Streamer[];
  layoutPresets: LayoutPreset[];
  settings: AppSettings;
  activeSession: ActiveSession;
}

export interface DanmakuMessage {
  id: string;
  roomKey: string;
  platform: Platform;
  author: string;
  text: string;
  color: string;
  timestamp: number;
  isSelf?: boolean;
}

export interface RankUserItem {
  rank: number;
  uid: string;
  name: string;
  avatar?: string;
  score: number;
  scoreText?: string;
  badgeName?: string;
  badgeLevel?: number;
  guardLevel?: number; // 1=总督 2=提督 3=舰长
}

export interface RoomRankInfo {
  platform: Platform;
  roomId: string;
  onlineCount?: number;
  onlineLabel?: string;
  sourceLabel?: string;
  items: RankUserItem[];
  updatedAt: number;
  note?: string;
}

export type ServerWsEvent =
  | { type: 'status_batch'; streamers: Streamer[] }
  | { type: 'streamer_live'; streamer: Streamer }
  | { type: 'danmaku'; message: DanmakuMessage }
  | { type: 'danmaku_status'; roomKey: string; status: 'connected' | 'unavailable' | 'closed'; reason?: string }
  | { type: 'rank_update'; roomKey: string; rank: RoomRankInfo };

export const DEFAULT_SETTINGS: AppSettings = {
  proxyMode: 'system',
  proxyUrl: '',
  pollIntervalSec: 45,
  enableNotifications: true,
  adBlockEnabled: true,
  subScreenLowQuality: true,
  danmakuEnabled: true,
  danmakuOpacity: 0.85,
  danmakuFontSize: 15,
  danmakuArea: 'half',
  danmakuPureMode: true,
  defaultQuality: 'highest',
  cookies: {
    bilibili: '',
    douyu: '',
    huya: '',
  },
};

export const DEFAULT_GROUPS: StreamerGroup[] = [
  { id: 'default', name: '常用老头', order: 0 },
  { id: 'esports', name: '赛事/解说', order: 1 },
  { id: 'chat', name: '杂谈/下饭', order: 2 },
];

export const DEFAULT_ACTIVE_SESSION: ActiveSession = {
  mode: 'grid',
  gridPreset: 'auto',
  watchedIds: [],
  freeRects: {},
  soloStreamerId: null,
  audioMode: 'solo',
  unmutedStreamerIds: [],
  globalMuted: false,
  volume: 0.8,
};

export const DEFAULT_CONFIG: AppConfig = {
  version: 1,
  groups: DEFAULT_GROUPS,
  streamers: [],
  layoutPresets: [],
  settings: DEFAULT_SETTINGS,
  activeSession: DEFAULT_ACTIVE_SESSION,
};
