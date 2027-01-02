import { create } from 'zustand';
import {
  DEFAULT_ACTIVE_SESSION,
  DEFAULT_GROUPS,
  DEFAULT_SETTINGS,
  type AppConfig,
  type AppSettings,
  type AudioMode,
  type DanmakuMessage,
  type FreeRect,
  type GridPreset,
  type LayoutMode,
  type LayoutPreset,
  type Platform,
  PLATFORM_META,
  type RoomRankInfo,
  type Streamer,
  type StreamerGroup,
} from '../../shared/types';
import { api, realtimeClient, triggerDesktopNotification } from '../api/client';
import { formatGroupLabel, getGroupSubtreeIds } from '../../shared/groupTree';
import { computeAudioModeSwitch, computeAudioToggle } from '../utils/audioMode';

export interface ToastItem {
  id: string;
  text: string;
  kind: 'info' | 'success' | 'error';
}

interface AppState {
  loading: boolean;
  initialized: boolean;
  groups: StreamerGroup[];
  streamers: Streamer[];
  layoutPresets: LayoutPreset[];
  settings: AppSettings;

  // 舞台与会话状态
  layoutMode: LayoutMode;
  gridPreset: GridPreset;
  watchedIds: string[];
  freeRects: Record<string, FreeRect>;
  soloStreamerId: string | null;
  audioMode: AudioMode;
  unmutedStreamerIds: string[];
  globalMuted: boolean;
  volume: number;

  // UI 状态
  sidebarOpen: boolean;
  cinemaMode: boolean;
  webFullscreenId: string | null;
  osFullscreen: boolean;
  osFullscreenEnteredFromWebFs: boolean;
  selectedPlatform: 'all' | Platform;
  selectedGroupId: string; // 'all' 或具体 groupId
  searchQuery: string;
  addModalOpen: boolean;
  groupManagerOpen: boolean;
  groupManagerTargetId: string | null;
  settingsModalOpen: boolean;
  editingStreamer: Streamer | null;
  perTileDanmaku: Record<string, boolean>;
  danmakuQueues: Record<string, DanmakuMessage[]>;
  danmakuStatus: Record<string, 'connected' | 'unavailable' | 'closed'>;
  roomRanks: Record<string, RoomRankInfo>;
  toasts: ToastItem[];
  refreshingAll: boolean;

  // 动作
  init: () => Promise<void>;
  toast: (text: string, kind?: ToastItem['kind']) => void;
  dismissToast: (id: string) => void;
  setSidebarOpen: (open: boolean) => void;
  toggleCinemaMode: () => void;
  setWebFullscreenId: (id: string | null) => void;
  setOsFullscreen: (active: boolean, enteredFromWebFs?: boolean) => void;
  switchFullscreenStreamer: (id: string) => void;
  setSelectedPlatform: (p: 'all' | Platform) => void;
  setSelectedGroupId: (id: string) => void;
  setSearchQuery: (q: string) => void;
  setAddModalOpen: (open: boolean) => void;
  setGroupManagerOpen: (open: boolean, targetGroupId?: string | null) => void;
  setSettingsModalOpen: (open: boolean) => void;
  setEditingStreamer: (s: Streamer | null) => void;

  // 主播与分组
  addStreamer: (payload: { url: string; alias?: string; groupId: string; pinned?: boolean; notifyOnLive?: boolean }) => Promise<Streamer>;
  updateStreamer: (id: string, payload: Partial<Pick<Streamer, 'alias' | 'groupId' | 'pinned' | 'notifyOnLive'>>) => Promise<void>;
  deleteStreamer: (id: string) => Promise<void>;
  refreshOne: (id: string) => Promise<void>;
  refreshAll: () => Promise<void>;
  addGroup: (name: string, options?: { parentId?: string; color?: string }) => Promise<StreamerGroup>;
  updateGroup: (
    id: string,
    payload: { name?: string; parentId?: string | null; color?: string | null }
  ) => Promise<void>;
  renameGroup: (id: string, name: string) => Promise<void>;
  reorderGroups: (ids: string[]) => Promise<void>;
  setGroupMembers: (groupId: string, streamerIds: string[]) => Promise<void>;
  moveStreamerToGroup: (streamerId: string, groupId: string) => Promise<void>;
  deleteGroup: (id: string) => Promise<void>;

  // 舞台操作
  watchStreamer: (id: string, targetSlotIndex?: number) => void;
  unwatchStreamer: (id: string) => void;
  watchAllLive: (platformFilter?: 'all' | Platform, groupIdFilter?: string) => void;
  clearStage: () => void;
  swapWatched: (fromId: string, toId: string) => void;
  promoteToMain: (id: string) => void;
  setLayoutMode: (mode: LayoutMode) => void;
  setGridPreset: (preset: GridPreset) => void;
  toggleSoloAudio: (id: string) => void;
  setAudioMode: (mode: AudioMode) => void;
  setGlobalMuted: (muted: boolean) => void;
  setVolume: (volume: number) => void;
  updateFreeRect: (id: string, rect: Partial<FreeRect>, persist?: boolean) => void;
  bringToFront: (id: string) => void;
  autoTidyFreeRects: (stageWidth: number, stageHeight: number) => void;

  // 布局预设
  savePreset: (name: string) => Promise<void>;
  applyPreset: (preset: LayoutPreset) => void;
  deletePreset: (id: string) => Promise<void>;

  // 设置与弹幕
  updateSettings: (partial: Partial<AppSettings>) => Promise<void>;
  reloadSettings: () => Promise<void>;
  toggleTileDanmaku: (streamerId: string) => void;
  appendLocalDanmaku: (roomKey: string, msg: DanmakuMessage) => void;
  applyImportedConfig: (config: AppConfig) => void;
}

let sessionSaveTimer: number | null = null;
function scheduleSessionSave(get: () => AppState): void {
  if (sessionSaveTimer) window.clearTimeout(sessionSaveTimer);
  sessionSaveTimer = window.setTimeout(() => {
    const st = get();
    void api.updateSession({
      mode: st.layoutMode,
      gridPreset: st.gridPreset,
      watchedIds: st.watchedIds,
      freeRects: st.freeRects,
      soloStreamerId: st.soloStreamerId,
      audioMode: st.audioMode,
      unmutedStreamerIds: st.unmutedStreamerIds,
      globalMuted: st.globalMuted,
      volume: st.volume,
    }).catch(() => {});
  }, 350);
}

function buildTiledRects(ids: string[], width: number, height: number): Record<string, FreeRect> {
  const count = ids.length;
  if (count === 0) return {};
  const cols = count === 1 ? 1 : count <= 4 ? 2 : count <= 9 ? 3 : 4;
  const rows = Math.ceil(count / cols);
  const pad = 10;
  const cellW = Math.max(300, Math.floor((width - pad * (cols + 1)) / cols));
  const cellH = Math.max(200, Math.floor((height - pad * (rows + 1)) / rows));
  const rects: Record<string, FreeRect> = {};
  ids.forEach((id, idx) => {
    const col = idx % cols;
    const row = Math.floor(idx / cols);
    rects[id] = {
      x: pad + col * (cellW + pad),
      y: pad + row * (cellH + pad),
      width: cellW,
      height: cellH,
      zIndex: idx + 1,
    };
  });
  return rects;
}

export function appendUniqueDanmaku(
  prev: DanmakuMessage[],
  msg: DanmakuMessage,
  windowMs = 2500
): DanmakuMessage[] | null {
  if (prev.some((item) => item.id === msg.id)) {
    return null;
  }
  if (!msg.isSelf) {
    const author = msg.author.trim();
    const text = msg.text.trim();
    const recentStart = Math.max(0, prev.length - 30);
    for (let i = prev.length - 1; i >= recentStart; i--) {
      const item = prev[i];
      if (
        !item.isSelf &&
        item.author.trim() === author &&
        item.text.trim() === text &&
        Math.abs(msg.timestamp - item.timestamp) <= windowMs
      ) {
        return null;
      }
    }
  }
  return [...prev.slice(-99), msg];
}

let wsUnsub: (() => void) | null = null;

export const useAppStore = create<AppState>((set, get) => ({
  loading: false,
  initialized: false,
  groups: DEFAULT_GROUPS,
  streamers: [],
  layoutPresets: [],
  settings: DEFAULT_SETTINGS,

  layoutMode: DEFAULT_ACTIVE_SESSION.mode,
  gridPreset: DEFAULT_ACTIVE_SESSION.gridPreset,
  watchedIds: DEFAULT_ACTIVE_SESSION.watchedIds,
  freeRects: DEFAULT_ACTIVE_SESSION.freeRects,
  soloStreamerId: DEFAULT_ACTIVE_SESSION.soloStreamerId,
  audioMode: DEFAULT_ACTIVE_SESSION.audioMode || 'solo',
  unmutedStreamerIds: DEFAULT_ACTIVE_SESSION.unmutedStreamerIds || [],
  globalMuted: DEFAULT_ACTIVE_SESSION.globalMuted,
  volume: DEFAULT_ACTIVE_SESSION.volume,

  sidebarOpen: true,
  cinemaMode: false,
  webFullscreenId: null,
  osFullscreen: false,
  osFullscreenEnteredFromWebFs: false,
  selectedPlatform: 'all',
  selectedGroupId: 'all',
  searchQuery: '',
  addModalOpen: false,
  groupManagerOpen: false,
  groupManagerTargetId: null,
  settingsModalOpen: false,
  editingStreamer: null,
  perTileDanmaku: {},
  danmakuQueues: {},
  danmakuStatus: {},
  roomRanks: {},
  toasts: [],
  refreshingAll: false,

  init: async () => {
    if (get().initialized) return;
    set({ loading: true });
    try {
      const cfg = await api.getConfig();
      const validIds = new Set(cfg.streamers.map((s) => s.id));
      const watchedIds = (cfg.activeSession.watchedIds || []).filter((id) => validIds.has(id));
      const watchedSet = new Set(watchedIds);
      const validUnmuted = (cfg.activeSession.unmutedStreamerIds || []).filter((id) => watchedSet.has(id));
      const audioMode: AudioMode = cfg.activeSession.audioMode === 'mix' ? 'mix' : 'solo';
      set({
        groups: cfg.groups,
        streamers: cfg.streamers,
        layoutPresets: cfg.layoutPresets,
        settings: cfg.settings,
        layoutMode: cfg.activeSession.mode,
        gridPreset: cfg.activeSession.gridPreset,
        watchedIds,
        freeRects: cfg.activeSession.freeRects || {},
        soloStreamerId:
          cfg.activeSession.soloStreamerId && watchedIds.includes(cfg.activeSession.soloStreamerId)
            ? cfg.activeSession.soloStreamerId
            : watchedIds[0] || null,
        audioMode,
        unmutedStreamerIds: validUnmuted,
        globalMuted: cfg.activeSession.globalMuted,
        volume: cfg.activeSession.volume ?? 0.8,
        initialized: true,
      });

      realtimeClient.connect();
      if (wsUnsub) wsUnsub();
      wsUnsub = realtimeClient.onEvent((event) => {
        if (event.type === 'status_batch') {
          set((state) => {
            const map = new Map(event.streamers.map((s) => [s.id, s]));
            return {
              streamers: state.streamers.map((s) => map.get(s.id) || s),
            };
          });
        } else if (event.type === 'streamer_live') {
          const s = event.streamer;
          const displayName = s.alias || s.name;
          if (get().settings.enableNotifications) {
            triggerDesktopNotification(`${displayName} 开播啦！`, s.title || `${displayName} 正在直播`);
          }
          get().toast(`${displayName} 刚刚开播`, 'success');
        } else if (event.type === 'danmaku') {
          const msg = event.message;
          set((state) => {
            const prev = state.danmakuQueues[msg.roomKey] || [];
            const next = appendUniqueDanmaku(prev, msg);
            if (!next) {
              return state;
            }
            return {
              danmakuQueues: {
                ...state.danmakuQueues,
                [msg.roomKey]: next,
              },
            };
          });
        } else if (event.type === 'danmaku_status') {
          set((state) => ({
            danmakuStatus: {
              ...state.danmakuStatus,
              [event.roomKey]: event.status,
            },
          }));
        } else if (event.type === 'rank_update') {
          set((state) => ({
            roomRanks: {
              ...state.roomRanks,
              [event.roomKey]: event.rank,
            },
          }));
        }
      });
    } catch (err: any) {
      get().toast(err?.message || '连接本地服务失败', 'error');
    } finally {
      set({ loading: false });
    }
  },

  toast: (text, kind = 'info') => {
    const id = `${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
    set((state) => ({ toasts: [...state.toasts.slice(-3), { id, text, kind }] }));
    window.setTimeout(() => {
      get().dismissToast(id);
    }, 3200);
  },

  dismissToast: (id) => set((state) => ({ toasts: state.toasts.filter((t) => t.id !== id) })),

  setSidebarOpen: (open) => set({ sidebarOpen: open }),
  toggleCinemaMode: () => set((state) => ({ cinemaMode: !state.cinemaMode })),
  setWebFullscreenId: (id) => set({ webFullscreenId: id }),
  setOsFullscreen: (active, enteredFromWebFs) => {
    if (active) {
      set({
        osFullscreen: true,
        ...(enteredFromWebFs !== undefined ? { osFullscreenEnteredFromWebFs: enteredFromWebFs } : {}),
      });
    } else {
      set((state) => ({
        osFullscreen: false,
        osFullscreenEnteredFromWebFs: false,
        webFullscreenId: state.osFullscreenEnteredFromWebFs ? state.webFullscreenId : null,
      }));
    }
  },
  switchFullscreenStreamer: (id) => {
    set((state) => {
      const nextWatched = state.watchedIds.includes(id)
        ? state.watchedIds
        : [...state.watchedIds, id];
      const nextRects = { ...state.freeRects };
      if (!nextRects[id]) {
        const count = Object.keys(nextRects).length;
        const maxZ = Math.max(0, ...Object.values(nextRects).map((r) => r.zIndex || 0));
        nextRects[id] = {
          x: 24 + (count % 4) * 44,
          y: 24 + (count % 4) * 36,
          width: 560,
          height: 340,
          zIndex: maxZ + 1,
        };
      }
      return {
        watchedIds: nextWatched,
        freeRects: nextRects,
        webFullscreenId: id,
        soloStreamerId: id,
        unmutedStreamerIds:
          state.audioMode === 'mix' && !state.unmutedStreamerIds.includes(id)
            ? [...state.unmutedStreamerIds, id]
            : state.unmutedStreamerIds,
      };
    });
    scheduleSessionSave(get);
  },
  setSelectedPlatform: (p) => set({ selectedPlatform: p }),
  setSelectedGroupId: (id) => set({ selectedGroupId: id }),
  setSearchQuery: (q) => set({ searchQuery: q }),
  setAddModalOpen: (open) => set({ addModalOpen: open }),
  setGroupManagerOpen: (open, targetGroupId) =>
    set({
      groupManagerOpen: open,
      groupManagerTargetId: open ? (targetGroupId ?? null) : null,
    }),
  setSettingsModalOpen: (open) => set({ settingsModalOpen: open }),
  setEditingStreamer: (s) => set({ editingStreamer: s }),

  addStreamer: async (payload) => {
    const { streamer } = await api.addStreamer(payload);
    set((state) => ({ streamers: [streamer, ...state.streamers] }));
    if (streamer.isLive) {
      get().watchStreamer(streamer.id);
    }
    get().toast(`已添加 ${streamer.alias || streamer.name}`, 'success');
    return streamer;
  },

  updateStreamer: async (id, payload) => {
    const { streamer } = await api.updateStreamer(id, payload);
    set((state) => ({
      streamers: state.streamers.map((s) => (s.id === id ? streamer : s)),
    }));
    get().toast('已保存主播信息', 'success');
  },

  deleteStreamer: async (id) => {
    await api.deleteStreamer(id);
    set((state) => {
      const nextWatched = state.watchedIds.filter((wid) => wid !== id);
      const nextRects = { ...state.freeRects };
      delete nextRects[id];
      return {
        streamers: state.streamers.filter((s) => s.id !== id),
        watchedIds: nextWatched,
        freeRects: nextRects,
        soloStreamerId: state.soloStreamerId === id ? nextWatched[0] || null : state.soloStreamerId,
        unmutedStreamerIds: state.unmutedStreamerIds.filter((uid) => uid !== id),
        webFullscreenId: state.webFullscreenId === id ? null : state.webFullscreenId,
      };
    });
    scheduleSessionSave(get);
    get().toast('已移除主播', 'info');
  },

  refreshOne: async (id) => {
    const { streamer } = await api.refreshStreamer(id);
    set((state) => ({
      streamers: state.streamers.map((s) => (s.id === id ? streamer : s)),
    }));
  },

  refreshAll: async () => {
    if (get().refreshingAll) return;
    set({ refreshingAll: true });
    try {
      const { streamers } = await api.refreshAllStreamers();
      set({ streamers });
      get().toast(`已刷新 ${streamers.length} 位主播状态`, 'success');
    } catch (err: any) {
      get().toast(err?.message || '刷新失败', 'error');
    } finally {
      set({ refreshingAll: false });
    }
  },

  addGroup: async (name, options) => {
    const { group, groups } = await api.addGroup(name, options);
    set({ groups });
    get().toast(`已新建分组「${formatGroupLabel(groups, group.id)}」`, 'success');
    return group;
  },

  updateGroup: async (id, payload) => {
    const { groups } = await api.updateGroup(id, payload);
    set({ groups });
    get().toast('已更新分组设置', 'success');
  },

  renameGroup: async (id, name) => {
    const trimmed = name.trim();
    const { groups } = await api.renameGroup(id, trimmed);
    set({ groups });
    get().toast(`已重命名分组为「${trimmed}」`, 'success');
  },

  reorderGroups: async (ids) => {
    const { groups } = await api.reorderGroups(ids);
    set({ groups });
  },

  setGroupMembers: async (groupId, streamerIds) => {
    const { streamers } = await api.setGroupMembers(groupId, streamerIds);
    set({ streamers });
    const label = formatGroupLabel(get().groups, groupId);
    get().toast(`已更新「${label}」分组的成员`, 'success');
  },

  moveStreamerToGroup: async (streamerId, groupId) => {
    const state = get();
    const targetStreamer = state.streamers.find((s) => s.id === streamerId);
    if (!targetStreamer) return;
    const validGroupIds = new Set(state.groups.map((g) => g.id));
    const currentGroupId = validGroupIds.has(targetStreamer.groupId) ? targetStreamer.groupId : 'default';
    if (currentGroupId === groupId) return;
    const { streamer } = await api.updateStreamer(streamerId, { groupId });
    set((st) => ({
      streamers: st.streamers.map((s) => (s.id === streamerId ? streamer : s)),
    }));
    const displayName = targetStreamer.alias || targetStreamer.name || targetStreamer.roomId;
    const label = formatGroupLabel(state.groups, groupId);
    get().toast(`已将「${displayName}」移至「${label}」`, 'success');
  },

  deleteGroup: async (id) => {
    const { groups, streamers } = await api.deleteGroup(id);
    set((state) => ({
      groups,
      streamers,
      selectedGroupId: state.selectedGroupId === id ? 'all' : state.selectedGroupId,
    }));
    get().toast('已删除分组，原分组主播已归入默认分组', 'info');
  },

  watchStreamer: (id, targetSlotIndex) => {
    set((state) => {
      const next = [...state.watchedIds];
      const existingIdx = next.indexOf(id);

      if (targetSlotIndex !== undefined && targetSlotIndex >= 0) {
        if (existingIdx >= 0) {
          if (targetSlotIndex < next.length) {
            [next[existingIdx], next[targetSlotIndex]] = [next[targetSlotIndex], next[existingIdx]];
          }
        } else {
          if (targetSlotIndex < next.length) {
            next[targetSlotIndex] = id;
          } else {
            next.push(id);
          }
        }
      } else if (existingIdx < 0) {
        next.push(id);
      }

      const nextRects = { ...state.freeRects };
      if (!nextRects[id]) {
        const count = Object.keys(nextRects).length;
        const maxZ = Math.max(0, ...Object.values(nextRects).map((r) => r.zIndex || 0));
        nextRects[id] = {
          x: 24 + (count % 4) * 44,
          y: 24 + (count % 4) * 36,
          width: 560,
          height: 340,
          zIndex: maxZ + 1,
        };
      }

      return {
        watchedIds: next,
        freeRects: nextRects,
        soloStreamerId: state.soloStreamerId || id,
        unmutedStreamerIds:
          state.audioMode === 'mix' && state.unmutedStreamerIds.length === 0
            ? [id]
            : state.unmutedStreamerIds,
      };
    });
    scheduleSessionSave(get);
  },

  unwatchStreamer: (id) => {
    set((state) => {
      const next = state.watchedIds.filter((wid) => wid !== id);
      return {
        watchedIds: next,
        soloStreamerId: state.soloStreamerId === id ? next[0] || null : state.soloStreamerId,
        unmutedStreamerIds: state.unmutedStreamerIds.filter((uid) => uid !== id),
        webFullscreenId: state.webFullscreenId === id ? null : state.webFullscreenId,
      };
    });
    scheduleSessionSave(get);
  },

  watchAllLive: (platformFilter, groupIdFilter) => {
    const state = get();
    const activePlatform = platformFilter ?? state.selectedPlatform;
    const validGroupIds = new Set(state.groups.map((g) => g.id));
    const activeGroup = groupIdFilter && groupIdFilter !== 'all' ? groupIdFilter : undefined;
    const targetGroupIds = activeGroup ? getGroupSubtreeIds(state.groups, activeGroup) : null;
    const liveIds = state.streamers
      .filter((s) => {
        if (!s.isLive) return false;
        if (activePlatform !== 'all' && s.platform !== activePlatform) return false;
        if (targetGroupIds) {
          const normalizedGroup = validGroupIds.has(s.groupId) ? s.groupId : 'default';
          if (!targetGroupIds.has(normalizedGroup)) return false;
        }
        return true;
      })
      .sort((a, b) => Number(Boolean(b.pinned)) - Number(Boolean(a.pinned)))
      .map((s) => s.id);
    const label = activePlatform === 'all' ? '' : PLATFORM_META[activePlatform].label;
    const groupName = activeGroup ? formatGroupLabel(state.groups, activeGroup) : undefined;
    if (liveIds.length === 0) {
      const msg = groupName
        ? `当前「${groupName}」没有正在开播的主播`
        : activePlatform === 'all'
          ? '当前没有正在开播的主播'
          : `当前没有正在开播的${label}主播`;
      get().toast(msg, 'info');
      return;
    }
    const capped = liveIds.slice(0, 9);
    set((st) => {
      const cappedSet = new Set(capped);
      const validUnmuted = st.unmutedStreamerIds.filter((id) => cappedSet.has(id));
      return {
        watchedIds: capped,
        soloStreamerId:
          st.soloStreamerId && capped.includes(st.soloStreamerId) ? st.soloStreamerId : capped[0],
        unmutedStreamerIds:
          st.audioMode === 'mix' && !st.globalMuted && validUnmuted.length === 0
            ? [capped[0]]
            : validUnmuted,
      };
    });
    scheduleSessionSave(get);
    const okMsg = groupName
      ? `已同屏打开「${groupName}」中的 ${capped.length} 个${label}直播间`
      : `已同屏打开 ${capped.length} 个${label}直播间`;
    get().toast(okMsg, 'success');
  },

  clearStage: () => {
    set({ watchedIds: [], soloStreamerId: null, unmutedStreamerIds: [], webFullscreenId: null });
    scheduleSessionSave(get);
  },

  swapWatched: (fromId, toId) => {
    if (fromId === toId) return;
    set((state) => {
      const next = [...state.watchedIds];
      const i = next.indexOf(fromId);
      const j = next.indexOf(toId);
      if (i < 0 || j < 0) return state;
      [next[i], next[j]] = [next[j], next[i]];
      return { watchedIds: next };
    });
    scheduleSessionSave(get);
  },

  promoteToMain: (id) => {
    set((state) => {
      const next = state.watchedIds.filter((wid) => wid !== id);
      next.unshift(id);
      return {
        watchedIds: next,
        soloStreamerId: id,
        unmutedStreamerIds:
          state.audioMode === 'mix' && !state.unmutedStreamerIds.includes(id)
            ? [...state.unmutedStreamerIds, id]
            : state.unmutedStreamerIds,
      };
    });
    scheduleSessionSave(get);
  },

  setLayoutMode: (mode) => {
    set((state) => {
      if (mode === 'free' && state.watchedIds.length > 0) {
        const missing = state.watchedIds.some((id) => !state.freeRects[id]);
        if (missing) {
          const w = Math.max(900, window.innerWidth - (state.sidebarOpen ? 280 : 0));
          const h = Math.max(520, window.innerHeight - 52);
          return {
            layoutMode: mode,
            freeRects: { ...state.freeRects, ...buildTiledRects(state.watchedIds, w, h) },
          };
        }
      }
      return { layoutMode: mode };
    });
    scheduleSessionSave(get);
  },

  setGridPreset: (preset) => {
    set({ gridPreset: preset, layoutMode: 'grid' });
    scheduleSessionSave(get);
  },

  toggleSoloAudio: (id) => {
    set((state) => computeAudioToggle(state, id));
    scheduleSessionSave(get);
  },

  setAudioMode: (mode) => {
    if (get().audioMode === mode) return;
    set((state) => computeAudioModeSwitch(state, mode));
    scheduleSessionSave(get);
    get().toast(
      mode === 'mix'
        ? '已开启多路混音：可同时收听多个直播间声音'
        : '已切回独奏模式：同时仅播放一路声音',
      'info'
    );
  },

  setGlobalMuted: (muted) => {
    set({ globalMuted: muted });
    scheduleSessionSave(get);
  },

  setVolume: (volume) => {
    const v = Math.max(0, Math.min(1, volume));
    set({ volume: v, globalMuted: v === 0 ? true : false });
    scheduleSessionSave(get);
  },

  updateFreeRect: (id, rect, persist = false) => {
    set((state) => {
      const prev = state.freeRects[id] || { x: 20, y: 20, width: 520, height: 320, zIndex: 1 };
      return {
        freeRects: {
          ...state.freeRects,
          [id]: { ...prev, ...rect },
        },
      };
    });
    if (persist) scheduleSessionSave(get);
  },

  bringToFront: (id) => {
    set((state) => {
      if (!state.freeRects[id]) return state;
      // 归一化重排所有窗口 zIndex 为紧凑的 1..N，避免无限递增压过顶栏与弹窗
      const entries = Object.entries(state.freeRects).sort(
        (a, b) => (a[1].zIndex || 0) - (b[1].zIndex || 0)
      );
      const topEntry = entries[entries.length - 1];
      if (topEntry && topEntry[0] === id && topEntry[1].zIndex === entries.length) {
        return state;
      }
      const nextRects: Record<string, FreeRect> = {};
      let rank = 1;
      for (const [key, rect] of entries) {
        if (key === id) continue;
        nextRects[key] = { ...rect, zIndex: rank++ };
      }
      nextRects[id] = { ...state.freeRects[id], zIndex: rank };
      return { freeRects: nextRects };
    });
    scheduleSessionSave(get);
  },

  autoTidyFreeRects: (stageWidth, stageHeight) => {
    set((state) => ({
      freeRects: buildTiledRects(state.watchedIds, stageWidth, stageHeight),
    }));
    scheduleSessionSave(get);
  },

  savePreset: async (name) => {
    const st = get();
    const { layoutPresets } = await api.addPreset({
      name,
      mode: st.layoutMode,
      gridPreset: st.gridPreset,
      streamerIds: st.watchedIds,
      freeRects: st.freeRects,
    });
    set({ layoutPresets });
    get().toast(`已保存布局「${name}」`, 'success');
  },

  applyPreset: (preset) => {
    const validIds = new Set(get().streamers.map((s) => s.id));
    const watchedIds = preset.streamerIds.filter((id) => validIds.has(id));
    const watchedSet = new Set(watchedIds);
    set((state) => {
      const validUnmuted = state.unmutedStreamerIds.filter((id) => watchedSet.has(id));
      return {
        layoutMode: preset.mode,
        gridPreset: preset.gridPreset,
        watchedIds,
        freeRects: preset.freeRects || {},
        soloStreamerId: watchedIds[0] || null,
        unmutedStreamerIds:
          state.audioMode === 'mix' && validUnmuted.length === 0 && watchedIds[0]
            ? [watchedIds[0]]
            : validUnmuted,
      };
    });
    scheduleSessionSave(get);
    get().toast(`已切换布局「${preset.name}」`, 'success');
  },

  deletePreset: async (id) => {
    const { layoutPresets } = await api.deletePreset(id);
    set({ layoutPresets });
    get().toast('已删除布局预设', 'info');
  },

  updateSettings: async (partial) => {
    const { settings } = await api.updateSettings(partial);
    set({ settings });
    get().toast('设置已保存并生效', 'success');
  },

  reloadSettings: async () => {
    const cfg = await api.getConfig();
    set({ settings: cfg.settings });
  },

  appendLocalDanmaku: (roomKey, msg) => {
    set((state) => {
      const prev = state.danmakuQueues[roomKey] || [];
      return {
        danmakuQueues: {
          ...state.danmakuQueues,
          [roomKey]: [...prev.slice(-49), msg],
        },
      };
    });
  },

  toggleTileDanmaku: (streamerId) => {
    set((state) => {
      const current = state.perTileDanmaku[streamerId] ?? state.settings.danmakuEnabled;
      return {
        perTileDanmaku: {
          ...state.perTileDanmaku,
          [streamerId]: !current,
        },
      };
    });
  },

  applyImportedConfig: (config) => {
    const validIds = new Set(config.streamers.map((s) => s.id));
    const watchedIds = (config.activeSession.watchedIds || []).filter((id) => validIds.has(id));
    const watchedSet = new Set(watchedIds);
    const validUnmuted = (config.activeSession.unmutedStreamerIds || []).filter((id) => watchedSet.has(id));
    set({
      groups: config.groups,
      streamers: config.streamers,
      layoutPresets: config.layoutPresets,
      settings: config.settings,
      layoutMode: config.activeSession.mode,
      gridPreset: config.activeSession.gridPreset,
      watchedIds,
      freeRects: config.activeSession.freeRects || {},
      soloStreamerId:
        config.activeSession.soloStreamerId && watchedSet.has(config.activeSession.soloStreamerId)
          ? config.activeSession.soloStreamerId
          : watchedIds[0] || null,
      audioMode: config.activeSession.audioMode === 'mix' ? 'mix' : 'solo',
      unmutedStreamerIds: validUnmuted,
    });
    get().toast('配置已导入并同步', 'success');
  },
}));
