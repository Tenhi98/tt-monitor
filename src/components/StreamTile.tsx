import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  ChevronUp,
  Expand,
  ExternalLink,
  GripVertical,
  Maximize,
  Maximize2,
  MessageCircle,
  MessageSquare,
  MessageSquareOff,
  Minimize,
  PanelLeft,
  Pause,
  PictureInPicture2,
  Play,
  RefreshCw,
  Shrink,
  SlidersHorizontal,
  Users,
  Volume2,
  VolumeX,
  X,
} from 'lucide-react';
import { PLATFORM_META, type AppSettings, type Streamer, type StreamInfo } from '../../shared/types';
import { api, openExternalUrl, proxiedImageUrl, realtimeClient } from '../api/client';
import { useAppStore } from '../store/useAppStore';
import { VideoPlayer, type VideoPlayerHandle } from './VideoPlayer';
import { YouTubePlayer } from './YouTubePlayer';
import { DanmakuOverlay } from './DanmakuOverlay';
import { DanmakuChatDrawer } from './DanmakuChatDrawer';
import { DANMAKU_AREA_OPTIONS } from '../utils/danmakuLayout';
import {
  computeReconnectDelayMs,
  shouldRefetchFreshStream,
  type FailureKind,
} from '../utils/streamRecovery';
import { isStreamerAudible } from '../utils/audioMode';

interface StreamTileProps {
  streamer: Streamer;
  slotIndex: number;
  isMainSlot: boolean;
  isDragging?: boolean;
  isFreeCanvas?: boolean;
  onDragStart?: (e: React.DragEvent) => void;
  onDragEnd?: () => void;
  onDragOver?: (e: React.DragEvent) => void;
  onDrop?: (e: React.DragEvent) => void;
  onPointerDownHeader?: (e: React.PointerEvent) => void;
  compact?: boolean;
}

function formatViewers(v?: number): string {
  if (!v || v <= 0) return '';
  if (v >= 10000) return `${(v / 10000).toFixed(1)}万人`;
  return `${v}人`;
}

export const StreamTile: React.FC<StreamTileProps> = ({
  streamer,
  slotIndex,
  isMainSlot,
  isDragging,
  isFreeCanvas = false,
  onDragStart,
  onDragEnd,
  onDragOver,
  onDrop,
  onPointerDownHeader,
  compact = false,
}) => {
  const soloStreamerId = useAppStore((s) => s.soloStreamerId);
  const audioMode = useAppStore((s) => s.audioMode);
  const unmutedStreamerIds = useAppStore((s) => s.unmutedStreamerIds);
  const globalMuted = useAppStore((s) => s.globalMuted);
  const globalVolume = useAppStore((s) => s.volume);
  const webFullscreenId = useAppStore((s) => s.webFullscreenId);
  const setWebFullscreenId = useAppStore((s) => s.setWebFullscreenId);
  const osFullscreen = useAppStore((s) => s.osFullscreen);
  const setOsFullscreen = useAppStore((s) => s.setOsFullscreen);
  const sidebarOpen = useAppStore((s) => s.sidebarOpen);
  const setSidebarOpen = useAppStore((s) => s.setSidebarOpen);
  const settings = useAppStore((s) => s.settings);
  const perTileDanmaku = useAppStore((s) => s.perTileDanmaku);
  const danmakuQueues = useAppStore((s) => s.danmakuQueues);
  const danmakuStatusMap = useAppStore((s) => s.danmakuStatus);
  const toggleSoloAudio = useAppStore((s) => s.toggleSoloAudio);
  const unwatchStreamer = useAppStore((s) => s.unwatchStreamer);
  const promoteToMain = useAppStore((s) => s.promoteToMain);
  const toggleTileDanmaku = useAppStore((s) => s.toggleTileDanmaku);
  const updateSettings = useAppStore((s) => s.updateSettings);
  const refreshOne = useAppStore((s) => s.refreshOne);
  const toast = useAppStore((s) => s.toast);

  const tileRef = useRef<HTMLDivElement | null>(null);
  const videoHandleRef = useRef<VideoPlayerHandle | null>(null);
  const hideTimerRef = useRef<number | null>(null);
  const feedbackTimerRef = useRef<number | null>(null);
  const streamFetchedAtRef = useRef<number>(0);
  const reconnectAttemptRef = useRef<number>(0);
  const reconnectTimerRef = useRef<number | null>(null);
  const stableTimerRef = useRef<number | null>(null);
  const danmakuSaveTimerRef = useRef<number | null>(null);
  const danmakuMenuRef = useRef<HTMLDivElement | null>(null);
  const mountedRef = useRef<boolean>(true);

  const [streamInfo, setStreamInfo] = useState<StreamInfo | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [reconnecting, setReconnecting] = useState(false);
  const [reconnectNote, setReconnectNote] = useState<string | null>(null);
  const [selectedQuality, setSelectedQuality] = useState<string | undefined>(undefined);
  const [lineIdx, setLineIdx] = useState(0);
  const [reloadKey, setReloadKey] = useState(0);
  const [playerResetKey, setPlayerResetKey] = useState(0);
  const [showQualityMenu, setShowQualityMenu] = useState(false);
  const [showDanmakuMenu, setShowDanmakuMenu] = useState(false);
  const [danmakuDraft, setDanmakuDraft] = useState<{ fontSize: number; opacity: number } | null>(null);
  const [stats, setStats] = useState<{ speedKbps?: number; resolution?: string; height?: number }>({});

  // 传统直播播放器交互状态
  const [paused, setPaused] = useState(false);
  const pausedRef = useRef(paused);
  pausedRef.current = paused;
  const [buffering, setBuffering] = useState(false);
  const [fitMode, setFitMode] = useState<'contain' | 'cover'>('contain');
  const [tileVolume, setTileVolume] = useState<number>(globalVolume);
  const [chatOpen, setChatOpen] = useState(false);
  const [controlsVisible, setControlsVisible] = useState(false);
  const [feedback, setFeedback] = useState<string | null>(null);
  const [watchMinutes, setWatchMinutes] = useState<number>(() => {
    try {
      const raw = window.localStorage.getItem('laotou_watch_minutes');
      const map = raw ? (JSON.parse(raw) as Record<string, number>) : {};
      return map[`${streamer.platform}:${streamer.roomId}`] || 0;
    } catch {
      return 0;
    }
  });

  const webFullscreen = webFullscreenId === streamer.id;
  const setWebFullscreen = (next: boolean) => setWebFullscreenId(next ? streamer.id : null);
  const isFullscreen = osFullscreen && webFullscreen;

  const isAudioActive = isStreamerAudible(
    { audioMode, soloStreamerId, unmutedStreamerIds, globalMuted },
    streamer.id
  );
  const muted = !isAudioActive;
  const danmakuVisible = perTileDanmaku[streamer.id] ?? settings.danmakuEnabled;
  const meta = PLATFORM_META[streamer.platform];
  const displayName = streamer.alias || streamer.name || streamer.roomId;
  const liveTitle = streamInfo?.title || streamer.title || '';
  const liveViewers = streamInfo?.viewers ?? streamer.viewers;
  const isCompactView = compact && !webFullscreen && !isFullscreen;
  const pipSupported = typeof document !== 'undefined' && document.pictureInPictureEnabled && streamer.platform !== 'youtube';

  // 全局音量变化时（用户尚未独自大幅调整前）跟随同步
  useEffect(() => {
    setTileVolume(globalVolume);
  }, [globalVolume]);

  // 网页全屏 / IPC 模拟全屏下按 Esc 还原
  useEffect(() => {
    if (!webFullscreen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        if (document.fullscreenElement) {
          return;
        }
        e.stopPropagation();
        if (osFullscreen) {
          void window.electronAPI?.windowSetFullscreen?.(false);
          setOsFullscreen(false);
        } else {
          setWebFullscreen(false);
        }
      }
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [webFullscreen, osFullscreen]);

  const clearRecoveryTimers = () => {
    if (reconnectTimerRef.current) {
      window.clearTimeout(reconnectTimerRef.current);
      reconnectTimerRef.current = null;
    }
    if (stableTimerRef.current) {
      window.clearTimeout(stableTimerRef.current);
      stableTimerRef.current = null;
    }
  };

  // 清理定时器
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      if (hideTimerRef.current) window.clearTimeout(hideTimerRef.current);
      if (feedbackTimerRef.current) window.clearTimeout(feedbackTimerRef.current);
      if (danmakuSaveTimerRef.current) window.clearTimeout(danmakuSaveTimerRef.current);
      clearRecoveryTimers();
    };
  }, []);

  useEffect(() => {
    setDanmakuDraft(null);
  }, [settings.danmakuFontSize, settings.danmakuOpacity]);

  useEffect(() => {
    if (!showDanmakuMenu) return;
    const onPointerDown = (e: PointerEvent) => {
      if (danmakuMenuRef.current && !danmakuMenuRef.current.contains(e.target as Node)) {
        setShowDanmakuMenu(false);
      }
    };
    document.addEventListener('pointerdown', onPointerDown);
    return () => document.removeEventListener('pointerdown', onPointerDown);
  }, [showDanmakuMenu]);

  const effectiveDanmakuFontSize = danmakuDraft?.fontSize ?? settings.danmakuFontSize;
  const effectiveDanmakuOpacity = danmakuDraft?.opacity ?? settings.danmakuOpacity;

  const scheduleDanmakuPatch = (patch: Partial<Pick<AppSettings, 'danmakuFontSize' | 'danmakuOpacity'>>) => {
    setDanmakuDraft((prev) => ({
      fontSize: patch.danmakuFontSize ?? prev?.fontSize ?? settings.danmakuFontSize,
      opacity: patch.danmakuOpacity ?? prev?.opacity ?? settings.danmakuOpacity,
    }));
    if (danmakuSaveTimerRef.current) window.clearTimeout(danmakuSaveTimerRef.current);
    danmakuSaveTimerRef.current = window.setTimeout(() => {
      void updateSettings(patch);
    }, 180);
  };

  const showTransientFeedback = (label: string) => {
    setFeedback(label);
    if (feedbackTimerRef.current) window.clearTimeout(feedbackTimerRef.current);
    feedbackTimerRef.current = window.setTimeout(() => setFeedback(null), 900);
  };

  const revealControls = () => {
    setControlsVisible(true);
    if (hideTimerRef.current) window.clearTimeout(hideTimerRef.current);
    hideTimerRef.current = window.setTimeout(() => {
      setControlsVisible(false);
    }, 2500);
  };

  const handleMouseLeave = () => {
    if (hideTimerRef.current) window.clearTimeout(hideTimerRef.current);
    if (!showQualityMenu && !showDanmakuMenu) {
      setControlsVisible(false);
    }
  };

  // 副屏省流策略：当开启且不在主屏时，优先挑选低一档或中等画质
  const effectiveDefaultQuality = useMemo(() => {
    if (selectedQuality) return selectedQuality;
    if (settings.defaultQuality === 'low') return streamer.platform === 'bilibili' ? '80' : undefined;
    if (settings.subScreenLowQuality && !isMainSlot) {
      if (streamer.platform === 'bilibili') return '150'; // 高清
    }
    return undefined;
  }, [selectedQuality, settings.defaultQuality, settings.subScreenLowQuality, isMainSlot, streamer.platform]);

  const fetchStream = async (quality?: string, force = false, options?: { silent?: boolean }) => {
    const silent = Boolean(options?.silent);
    if (!silent) {
      setLoading(true);
      setError(null);
    }
    try {
      const info = await api.getStream(streamer.platform, streamer.roomId, quality, force);
      if (!mountedRef.current) return;
      streamFetchedAtRef.current = Date.now();
      setStreamInfo(info);
      setLineIdx(0);
      if (!silent) {
        setPaused(false);
      }
      if (!info.isLive) {
        clearRecoveryTimers();
        reconnectAttemptRef.current = 0;
        setReconnecting(false);
        setReconnectNote(null);
        setError(info.message || '主播暂未开播');
      } else {
        setError(null);
        setReconnecting(false);
        setReconnectNote(null);
        if (silent) {
          setPlayerResetKey((k) => k + 1);
        } else if (quality && info.currentQuality && quality !== info.currentQuality) {
          const actualLabel = info.qualities.find((q) => q.id === info.currentQuality)?.label || info.currentQuality;
          toast(`该清晰度需在设置中填写平台 Cookie，已使用当前最高可用画质：${actualLabel}`, 'info');
        }
      }
    } catch (err: any) {
      if (!mountedRef.current) return;
      if (silent) {
        const attempt = reconnectAttemptRef.current;
        reconnectAttemptRef.current = attempt + 1;
        const delayMs = computeReconnectDelayMs(attempt);
        setReconnecting(true);
        setReconnectNote(err?.message || '重连中，稍后自动重试…');
        if (!reconnectTimerRef.current) {
          reconnectTimerRef.current = window.setTimeout(() => {
            reconnectTimerRef.current = null;
            if (!mountedRef.current) return;
            if (pausedRef.current) {
              setReconnecting(false);
              setReconnectNote(null);
              return;
            }
            void fetchStream(effectiveDefaultQuality, true, { silent: true });
          }, delayMs);
        }
      } else {
        setError(err?.message || '解析直播流失败');
      }
    } finally {
      if (!silent && mountedRef.current) {
        setLoading(false);
      }
    }
  };

  useEffect(() => {
    clearRecoveryTimers();
    reconnectAttemptRef.current = 0;
    setReconnecting(false);
    setReconnectNote(null);
    void fetchStream(effectiveDefaultQuality, false);
    return () => {
      clearRecoveryTimers();
    };
  }, [streamer.platform, streamer.roomId, streamer.isLive, streamer.liveVideoId, effectiveDefaultQuality, reloadKey]);

  // 订阅实时弹幕（静默降级，绝不影响看播；开启/关闭右侧聊天框时若飘屏已在运行，不重复断连重连）
  const roomKey = `${streamer.platform}:${streamInfo?.realRoomId || streamer.realRoomId || streamer.roomId}`;
  const danmakuRealRoomId = streamInfo?.realRoomId || streamer.realRoomId;
  const wantDanmaku = (danmakuVisible || chatOpen) && Boolean(streamInfo?.isLive) && streamer.platform !== 'youtube';
  useEffect(() => {
    if (!wantDanmaku) return;
    const key = realtimeClient.subscribeDanmaku(
      streamer.platform,
      streamer.roomId,
      danmakuRealRoomId,
      streamInfo?.extra
    );
    return () => {
      realtimeClient.unsubscribeDanmaku(key);
    };
  }, [wantDanmaku, streamer.platform, streamer.roomId, danmakuRealRoomId]);

  const activeLine = streamInfo?.lines?.[lineIdx];
  const isPlayingLive = Boolean(!error && streamInfo?.isLive && (streamer.platform === 'youtube' ? (streamInfo.videoId || streamer.liveVideoId) : activeLine));

  // 本地统计每个主播累计观看分钟数（四平台通用，仅存本机 localStorage）
  useEffect(() => {
    if (!isPlayingLive || paused) return;
    const key = `${streamer.platform}:${streamer.roomId}`;
    const timer = window.setInterval(() => {
      try {
        const raw = window.localStorage.getItem('laotou_watch_minutes');
        const map = raw ? (JSON.parse(raw) as Record<string, number>) : {};
        const next = (map[key] || 0) + 1;
        map[key] = next;
        window.localStorage.setItem('laotou_watch_minutes', JSON.stringify(map));
        setWatchMinutes(next);
      } catch {
        // 忽略 localStorage 异常
      }
    }, 60_000);
    return () => window.clearInterval(timer);
  }, [isPlayingLive, paused, streamer.platform, streamer.roomId]);

  const currentQualityLabel = useMemo(() => {
    if (!streamInfo) return '自动';
    const match = streamInfo.qualities.find(
      (q) => q.id === (streamInfo.currentQuality || selectedQuality)
    );
    return match?.label || streamInfo.qualities[0]?.label || '自动';
  }, [streamInfo, selectedQuality]);

  const handlePlayerPlaying = () => {
    setReconnecting(false);
    setReconnectNote(null);
    setError(null);
    if (stableTimerRef.current) window.clearTimeout(stableTimerRef.current);
    stableTimerRef.current = window.setTimeout(() => {
      reconnectAttemptRef.current = 0;
    }, 10_000);
  };

  const handleFatalStreamError = (reason?: string, kind: FailureKind = 'error') => {
    if (pausedRef.current) return;
    const totalLines = streamInfo?.lines?.length || 0;
    const streamAgeMs = streamFetchedAtRef.current > 0 ? Date.now() - streamFetchedAtRef.current : 0;

    if (
      !shouldRefetchFreshStream({
        kind,
        lineIdx,
        totalLines,
        streamAgeMs,
      })
    ) {
      setLineIdx((idx) => idx + 1);
      showTransientFeedback('切换备用线路…');
      return;
    }

    if (reconnectTimerRef.current) return;
    const attempt = reconnectAttemptRef.current;
    reconnectAttemptRef.current = attempt + 1;
    const delayMs = computeReconnectDelayMs(attempt);

    setReconnecting(true);
    setReconnectNote(reason || '连接中断，正在自动重连…');
    if (stableTimerRef.current) {
      window.clearTimeout(stableTimerRef.current);
      stableTimerRef.current = null;
    }
    reconnectTimerRef.current = window.setTimeout(() => {
      reconnectTimerRef.current = null;
      if (!mountedRef.current) return;
      if (pausedRef.current) {
        setReconnecting(false);
        setReconnectNote(null);
        return;
      }
      void fetchStream(effectiveDefaultQuality, true, { silent: true });
    }, delayMs);
  };

  const handleToggleFullscreen = async () => {
    try {
      if (isFullscreen) {
        if (document.fullscreenElement) {
          await document.exitFullscreen();
        } else if (window.electronAPI?.windowSetFullscreen) {
          await window.electronAPI.windowSetFullscreen(false);
        }
        setOsFullscreen(false);
      } else {
        const alreadyWebFs = webFullscreen;
        setWebFullscreenId(streamer.id);
        try {
          await document.documentElement.requestFullscreen();
          setOsFullscreen(true, alreadyWebFs);
        } catch {
          const ok = await window.electronAPI?.windowSetFullscreen?.(true);
          if (ok) {
            setOsFullscreen(true, alreadyWebFs);
          } else {
            setWebFullscreenId(streamer.id);
          }
        }
      }
    } catch {
      setWebFullscreenId(streamer.id);
    }
  };

  const handleToggleSolo = () => {
    toggleSoloAudio(streamer.id);
    if (audioMode === 'mix') {
      showTransientFeedback(isAudioActive ? '已静音' : '已开启声音');
    } else {
      showTransientFeedback(isAudioActive ? '已静音' : '独奏声音');
    }
  };

  const handleVolumeChange = (nextVol: number) => {
    setTileVolume(nextVol);
    if (nextVol > 0 && !isAudioActive) {
      toggleSoloAudio(streamer.id);
    } else if (nextVol === 0 && isAudioActive) {
      toggleSoloAudio(streamer.id);
    }
  };

  const handleToggleFit = () => {
    const next = fitMode === 'contain' ? 'cover' : 'contain';
    setFitMode(next);
    showTransientFeedback(next === 'cover' ? '铺满画面' : '适应比例');
  };

  const handleJumpLive = () => {
    videoHandleRef.current?.jumpToLive();
    setPaused(false);
    showTransientFeedback('已回到实时');
  };

  const shouldShowControls =
    controlsVisible || showQualityMenu || showDanmakuMenu || paused || !isPlayingLive;

  const containerClass = webFullscreen
    ? 'absolute inset-0 z-[50] rounded-none border-0 bg-black'
    : `relative isolate h-full w-full overflow-hidden rounded-lg bg-black border transition-colors duration-200 ${
        isAudioActive
          ? 'border-sky-400/80 tile-solo-active'
          : 'border-white/[0.08] hover:border-white/20'
      } ${isDragging ? 'opacity-50 scale-[0.98]' : ''}`;

  const cursorClass = isFullscreen && !shouldShowControls ? 'cursor-none' : '';

  return (
    <div
      ref={tileRef}
      className={`group flex ${containerClass} ${cursorClass}`}
      onDragOver={onDragOver}
      onDrop={onDrop}
      onMouseEnter={revealControls}
      onMouseMove={revealControls}
      onMouseLeave={handleMouseLeave}
    >
      {/* 主视频播放区域 */}
      <div
        className="relative flex-1 min-w-0 h-full overflow-hidden bg-black"
        onDoubleClick={() => {
          if (isPlayingLive) void handleToggleFullscreen();
        }}
      >
        {loading && !streamInfo?.isLive ? (
          <div className="flex h-full w-full flex-col items-center justify-center gap-3 bg-[#0D1016] text-zinc-400">
            <div className="h-7 w-7 animate-spin rounded-full border-2 border-white/15 border-t-sky-400" />
            <span className="text-xs">正在解析 {meta.label} 直播流…</span>
          </div>
        ) : !error && streamInfo?.isLive && streamer.platform === 'youtube' && (streamInfo.videoId || streamer.liveVideoId) ? (
          <YouTubePlayer
            videoId={streamInfo.videoId || streamer.liveVideoId || streamer.roomId}
            muted={muted}
            volume={tileVolume}
            paused={paused}
            reloadKey={reloadKey + playerResetKey}
            showChat={chatOpen && !isCompactView}
            onPlaying={handlePlayerPlaying}
            onFatalError={handleFatalStreamError}
          />
        ) : !error && streamInfo?.isLive && activeLine ? (
          <VideoPlayer
            ref={videoHandleRef}
            line={activeLine}
            muted={muted}
            volume={tileVolume}
            paused={paused}
            fitMode={fitMode}
            reloadKey={reloadKey + playerResetKey}
            onPlaying={handlePlayerPlaying}
            onFatalError={handleFatalStreamError}
            onBufferingChange={setBuffering}
            onStats={setStats}
          />
        ) : (
          <div className="relative flex h-full w-full flex-col items-center justify-center gap-3 bg-[#0D1016] p-4 text-center">
            {streamer.cover && (
              <img
                src={proxiedImageUrl(streamer.cover)}
                alt={displayName}
                className="pointer-events-none absolute inset-0 h-full w-full object-cover opacity-15 blur-sm"
              />
            )}
            <div className="relative z-10 flex flex-col items-center gap-2">
              <span
                className="rounded-full px-2.5 py-0.5 text-[11px] font-semibold text-white"
                style={{ backgroundColor: `${meta.color}33`, color: meta.color }}
              >
                {meta.label} · {streamInfo?.isLive ? '连接中断' : streamer.isReplay ? '轮播中' : '未开播'}
              </span>
              <div className="text-sm font-medium text-zinc-200">{displayName}</div>
              <div className="max-w-[280px] text-xs text-zinc-400">{error || '当前暂无直播信号'}</div>
              <div className="mt-1 flex items-center gap-2">
                <button
                  onClick={() => {
                    void refreshOne(streamer.id);
                    clearRecoveryTimers();
                    reconnectAttemptRef.current = 0;
                    setReconnecting(false);
                    setReconnectNote(null);
                    setError(null);
                    void fetchStream(effectiveDefaultQuality, true);
                  }}
                  className="flex items-center gap-1.5 rounded-md bg-white/10 px-3 py-1.5 text-xs text-zinc-100 hover:bg-white/20 transition"
                >
                  <RefreshCw className="h-3.5 w-3.5" /> 重试检测
                </button>
                <button
                  onClick={() => openExternalUrl(streamer.url)}
                  className="flex items-center gap-1.5 rounded-md bg-white/5 px-3 py-1.5 text-xs text-zinc-300 hover:bg-white/15 transition"
                >
                  <ExternalLink className="h-3.5 w-3.5" /> 官方页面
                </button>
              </div>
            </div>
          </div>
        )}

        {/* B站/斗鱼/虎牙 实时滚屏弹幕 */}
        {danmakuVisible && streamer.platform !== 'youtube' && isPlayingLive && (
          <DanmakuOverlay
            messages={danmakuQueues[roomKey] || []}
            opacity={effectiveDanmakuOpacity}
            fontSize={effectiveDanmakuFontSize}
            area={settings.danmakuArea || 'half'}
          />
        )}

        {/* 断流无感自动重连胶囊 */}
        {reconnecting && !paused && isPlayingLive && (
          <div className="pointer-events-none absolute inset-0 z-20 flex items-center justify-center">
            <div className="flex items-center gap-2 rounded-full border border-sky-400/25 bg-black/75 px-3.5 py-2 text-xs text-sky-200 shadow-lg backdrop-blur-sm">
              <div className="h-3.5 w-3.5 animate-spin rounded-full border-2 border-white/20 border-t-sky-400" />
              <span>{reconnectNote || '自动重连中…'}</span>
            </div>
          </div>
        )}

        {/* 中央缓冲提示胶囊（不黑屏） */}
        {buffering && !reconnecting && !paused && isPlayingLive && streamer.platform !== 'youtube' && (
          <div className="pointer-events-none absolute inset-0 z-20 flex items-center justify-center">
            <div className="flex items-center gap-2 rounded-full bg-black/65 px-3.5 py-2 text-xs text-zinc-100 backdrop-blur-sm">
              <div className="h-4 w-4 animate-spin rounded-full border-2 border-white/20 border-t-sky-400" />
              <span>缓冲中…</span>
            </div>
          </div>
        )}

        {/* 暂停时居中大号播放按钮 */}
        {paused && isPlayingLive && (
          <button
            onClick={() => {
              setPaused(false);
              videoHandleRef.current?.jumpToLive();
            }}
            onDoubleClick={(e) => e.stopPropagation()}
            title="恢复实时直播"
            className="absolute inset-0 z-20 flex items-center justify-center bg-black/25 transition hover:bg-black/35"
          >
            <div className="flex h-16 w-16 items-center justify-center rounded-full border border-white/20 bg-black/65 text-white shadow-2xl backdrop-blur-sm transition hover:scale-105 hover:bg-sky-500/85">
              <Play className="h-7 w-7 translate-x-0.5 fill-current" />
            </div>
          </button>
        )}

        {/* 快捷操作瞬时微标反馈 */}
        {feedback && (
          <div className="pointer-events-none absolute left-1/2 top-1/2 z-40 -translate-x-1/2 -translate-y-1/2 rounded-full bg-black/75 px-3.5 py-1.5 text-xs font-medium text-white shadow-xl backdrop-blur">
            {feedback}
          </div>
        )}

        {/* 顶部沉浸式直播信息栏 */}
        <div
          onPointerDown={!webFullscreen && !isFullscreen ? onPointerDownHeader : undefined}
          className={`absolute inset-x-0 top-0 z-30 flex items-center justify-between gap-3 bg-gradient-to-b from-black/85 via-black/45 to-transparent px-3 pt-2.5 pb-6 transition-opacity duration-200 ${
            onPointerDownHeader && !webFullscreen && !isFullscreen ? 'cursor-move' : ''
          } ${shouldShowControls ? 'opacity-100' : 'opacity-0 pointer-events-none'}`}
        >
          {/* 仅此处作为宫格拖拽换位抓手，彻底隔离底部控制栏与音量滑块 */}
          <div
            className={`flex min-w-0 items-center gap-2 ${
              onDragStart && !webFullscreen && !isFullscreen ? 'cursor-grab active:cursor-grabbing' : ''
            }`}
            draggable={Boolean(onDragStart) && !webFullscreen && !isFullscreen}
            onDragStart={onDragStart}
            onDragEnd={onDragEnd}
            title={onDragStart && !webFullscreen && !isFullscreen ? '拖动此处可互换宫格位置' : undefined}
          >
            {(webFullscreen || isFullscreen) && (
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  setSidebarOpen(!sidebarOpen);
                }}
                onPointerDown={(e) => e.stopPropagation()}
                onDoubleClick={(e) => e.stopPropagation()}
                title={sidebarOpen ? '收起侧栏 (B)' : '展开侧栏切换主播 (B)'}
                className={`flex shrink-0 items-center gap-1 rounded-md border px-2 py-1 text-[11px] font-medium transition ${
                  sidebarOpen
                    ? 'border-sky-400/30 bg-sky-500/25 text-sky-300'
                    : 'border-white/15 bg-black/55 text-zinc-200 hover:bg-white/20'
                }`}
              >
                <PanelLeft className="h-3.5 w-3.5" />
                <span>{sidebarOpen ? '隐藏列表' : '主播列表'}</span>
              </button>
            )}
            {onDragStart && !webFullscreen && !isFullscreen && (
              <GripVertical className="h-3.5 w-3.5 shrink-0 text-zinc-400/80" />
            )}
            {streamer.avatar && !isCompactView && (
              <img
                src={proxiedImageUrl(streamer.avatar)}
                alt={displayName}
                className="h-7 w-7 shrink-0 rounded-full border border-white/15 object-cover"
              />
            )}
            <div className="flex min-w-0 flex-col">
              <div className="flex items-center gap-1.5 min-w-0">
                <span className="flex h-4 w-4 shrink-0 items-center justify-center rounded bg-white/15 text-[10px] font-bold text-zinc-100">
                  {slotIndex + 1}
                </span>
                <span
                  className="shrink-0 rounded px-1.5 py-0.5 text-[10px] font-semibold"
                  style={{ backgroundColor: `${meta.color}2e`, color: meta.color }}
                >
                  {meta.shortLabel}
                </span>
                <span className="shrink-0 text-xs font-semibold text-white">{displayName}</span>
                {liveViewers ? (
                  <span className="hidden sm:inline-flex shrink-0 items-center gap-0.5 text-[10px] text-zinc-300 tabular-nums">
                    <Users className="h-2.5 w-2.5 opacity-80" />
                    {formatViewers(liveViewers)}
                  </span>
                ) : null}
              </div>
              {liveTitle && !isCompactView && (
                <div className="mt-0.5 truncate text-[11px] text-zinc-300/90 max-w-[460px]">
                  {liveTitle}
                </div>
              )}
            </div>
          </div>

          <div
            className="flex shrink-0 items-center gap-1"
            onPointerDown={(e) => e.stopPropagation()}
            onDoubleClick={(e) => e.stopPropagation()}
          >
            {!isMainSlot && !webFullscreen && !isFullscreen && (
              <button
                onClick={() => promoteToMain(streamer.id)}
                title={audioMode === 'mix' ? '设为主屏并开启声音' : '设为主屏并独奏'}
                className="flex items-center gap-1 rounded-md bg-black/45 px-2 py-1 text-[11px] text-zinc-200 hover:bg-white/20 transition"
              >
                <Maximize2 className="h-3 w-3" />
                {!isCompactView && <span>主屏</span>}
              </button>
            )}
            <button
              onClick={() => openExternalUrl(streamer.url)}
              title="在浏览器打开官方直播间"
              className="rounded-md bg-black/45 p-1.5 text-zinc-200 hover:bg-white/20 transition"
            >
              <ExternalLink className="h-3.5 w-3.5" />
            </button>
            {!webFullscreen && !isFullscreen && (
              <button
                onClick={() => unwatchStreamer(streamer.id)}
                title="从舞台移除"
                className="rounded-md bg-black/45 p-1.5 text-zinc-300 hover:bg-rose-500/85 hover:text-white transition"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            )}
          </div>
        </div>

        {/* 底部经典传统直播播放器控制栏（彻底隔离指针与原生拖拽事件） */}
        {isPlayingLive && (
          <div
            draggable={false}
            onMouseDown={(e) => e.stopPropagation()}
            onPointerDown={(e) => e.stopPropagation()}
            onDragStart={(e) => {
              e.preventDefault();
              e.stopPropagation();
            }}
            onDoubleClick={(e) => e.stopPropagation()}
            className={`absolute inset-x-0 bottom-0 z-30 flex items-center justify-between gap-2 bg-gradient-to-t from-black/92 via-black/65 to-transparent pl-3 pt-8 pb-2.5 transition-opacity duration-200 ${
              isFreeCanvas && !webFullscreen && !isFullscreen ? 'pr-5' : 'pr-3'
            } ${shouldShowControls ? 'opacity-100' : 'opacity-0 pointer-events-none'}`}
          >
            {/* 左侧：播放/暂停、刷新、LIVE 标识、实时规格 */}
            <div className="flex items-center gap-1.5 min-w-0">
              <button
                onClick={() => {
                  const next = !paused;
                  setPaused(next);
                  if (!next) videoHandleRef.current?.jumpToLive();
                }}
                title={paused ? '继续播放（追至实时）' : '暂停'}
                className="rounded-md p-1.5 text-zinc-100 hover:bg-white/15 transition"
              >
                {paused ? <Play className="h-4 w-4 fill-current" /> : <Pause className="h-4 w-4 fill-current" />}
              </button>

              <button
                onClick={() => {
                  clearRecoveryTimers();
                  reconnectAttemptRef.current = 0;
                  setReconnecting(false);
                  setReconnectNote(null);
                  setError(null);
                  setPaused(false);
                  void fetchStream(effectiveDefaultQuality, true);
                  setPlayerResetKey((k) => k + 1);
                  showTransientFeedback('正在重连…');
                }}
                title="刷新重连直播流"
                className="rounded-md p-1.5 text-zinc-200 hover:bg-white/15 transition"
              >
                <RefreshCw className="h-3.5 w-3.5" />
              </button>

              <button
                onClick={handleJumpLive}
                title="点击回到最新直播画面"
                className="flex items-center gap-1.5 rounded-full bg-white/10 px-2 py-0.5 text-[10px] font-semibold tracking-wider text-zinc-100 hover:bg-white/20 transition"
              >
                <span className="h-1.5 w-1.5 rounded-full bg-rose-500 animate-pulse" />
                LIVE
              </button>

              {(stats.height || stats.speedKbps) && !isCompactView && (
                <span className="hidden md:inline truncate text-[11px] text-zinc-300/85 tabular-nums ml-1">
                  {stats.height ? `${stats.height}p` : stats.resolution}
                  {stats.speedKbps ? ` · ${stats.speedKbps} KB/s` : ''}
                </span>
              )}
            </div>

            {/* 右侧：音量/独奏(混音)、文字清晰度、弹幕、聊天栏、比例、PiP、网页全屏、系统全屏 */}
            <div className="flex shrink-0 items-center gap-1">
              {/* 单路独立音量滑块 + 独奏/混音开关 */}
              <div className="flex items-center gap-1 overflow-hidden rounded-full bg-white/[0.08] pl-1 pr-1.5 py-0.5 mr-0.5">
                <button
                  onClick={handleToggleSolo}
                  title={
                    audioMode === 'mix'
                      ? isAudioActive
                        ? '混音开启中（点击单独静音此路）'
                        : '点击开启此路声音（支持多路同时播放）'
                      : isAudioActive
                        ? '独奏中（点击静音）'
                        : '点击独奏此路声音'
                  }
                  className={`rounded-full p-1 transition ${
                    isAudioActive
                      ? 'bg-sky-500 text-white'
                      : 'text-zinc-200 hover:bg-white/15'
                  }`}
                >
                  {isAudioActive ? <Volume2 className="h-3.5 w-3.5" /> : <VolumeX className="h-3.5 w-3.5" />}
                </button>
                {!isCompactView && !chatOpen && (
                  <input
                    type="range"
                    min={0}
                    max={1}
                    step={0.05}
                    draggable={false}
                    value={muted ? 0 : tileVolume}
                    onMouseDown={(e) => e.stopPropagation()}
                    onPointerDown={(e) => e.stopPropagation()}
                    onDragStart={(e) => {
                      e.preventDefault();
                      e.stopPropagation();
                    }}
                    onChange={(e) => handleVolumeChange(Number(e.target.value))}
                    title={`单路音量：${Math.round((muted ? 0 : tileVolume) * 100)}%`}
                    className="hidden md:block w-12 shrink-0 accent-sky-400 cursor-pointer"
                  />
                )}
                {!isCompactView && (
                  <button
                    onClick={handleToggleSolo}
                    className={`shrink-0 px-1 text-[10px] font-medium transition ${
                      isAudioActive ? 'text-sky-300' : 'text-zinc-300 hover:text-white'
                    }`}
                  >
                    {audioMode === 'mix'
                      ? isAudioActive
                        ? '已开音'
                        : '开音'
                      : isAudioActive
                        ? '独奏中'
                        : '切音'}
                  </button>
                )}
              </div>

              {/* 清晰度文字胶囊按钮（向上弹出画质 + CDN 线路） */}
              {streamInfo && (streamInfo.qualities.length > 0 || streamInfo.lines.length > 1) && (
                <div className="relative">
                  <button
                    onClick={() => {
                      setShowDanmakuMenu(false);
                      setShowQualityMenu((v) => !v);
                    }}
                    title="切换清晰度与 CDN 线路"
                    className="flex items-center gap-0.5 rounded-md bg-white/10 px-2 py-1 text-[11px] font-semibold text-zinc-100 hover:bg-white/20 transition"
                  >
                    <span>{currentQualityLabel}</span>
                    <ChevronUp className={`h-3 w-3 transition-transform ${showQualityMenu ? 'rotate-180' : ''}`} />
                  </button>
                  {showQualityMenu && (
                    <div
                      className="absolute bottom-9 right-0 z-40 min-w-[164px] rounded-lg border border-white/15 bg-[#12161F]/95 p-1.5 shadow-2xl backdrop-blur-md"
                      onMouseLeave={() => setShowQualityMenu(false)}
                    >
                      {streamInfo.qualities.length > 0 && (
                        <>
                          <div className="px-2 py-1 text-[10px] font-medium text-zinc-400">清晰度</div>
                          {streamInfo.qualities.map((q) => {
                            const active = (streamInfo.currentQuality || selectedQuality) === q.id;
                            return (
                              <button
                                key={q.id}
                                onClick={() => {
                                  setError(null);
                                  setSelectedQuality(q.id);
                                  setShowQualityMenu(false);
                                }}
                                className={`flex w-full items-center justify-between rounded-md px-2 py-1.5 text-xs transition ${
                                  active ? 'bg-sky-500/25 font-medium text-sky-300' : 'text-zinc-200 hover:bg-white/10'
                                }`}
                              >
                                <span>{q.label}</span>
                                {active && <span className="text-[10px]">●</span>}
                              </button>
                            );
                          })}
                        </>
                      )}
                      {streamInfo.lines.length > 1 && (
                        <>
                          <div className="mt-1 border-t border-white/10 px-2 py-1 text-[10px] font-medium text-zinc-400">
                            CDN 线路
                          </div>
                          {streamInfo.lines.map((ln, idx) => (
                            <button
                              key={ln.id}
                              onClick={() => {
                                setError(null);
                                setLineIdx(idx);
                                setShowQualityMenu(false);
                              }}
                              className={`flex w-full items-center justify-between rounded-md px-2 py-1.5 text-xs transition ${
                                idx === lineIdx ? 'bg-sky-500/25 font-medium text-sky-300' : 'text-zinc-200 hover:bg-white/10'
                              }`}
                            >
                              <span>{ln.label}</span>
                              {idx === lineIdx && <span className="text-[10px]">●</span>}
                            </button>
                          ))}
                        </>
                      )}
                    </div>
                  )}
                </div>
              )}

              {/* 滚屏弹幕开关与快捷调节浮窗（非油管） */}
              {streamer.platform !== 'youtube' && (
                <div ref={danmakuMenuRef} className="relative flex items-center gap-0.5">
                  <button
                    onClick={() => toggleTileDanmaku(streamer.id)}
                    title={danmakuVisible ? '关闭滚屏弹幕' : '开启滚屏弹幕'}
                    className={`rounded-md p-1.5 transition ${
                      danmakuVisible
                        ? 'bg-emerald-500/25 text-emerald-300 hover:bg-emerald-500/35'
                        : 'text-zinc-300 hover:bg-white/15 hover:text-white'
                    }`}
                  >
                    {danmakuVisible ? <MessageSquare className="h-3.5 w-3.5" /> : <MessageSquareOff className="h-3.5 w-3.5" />}
                  </button>
                  <button
                    onClick={() => {
                      setShowQualityMenu(false);
                      setShowDanmakuMenu((v) => !v);
                    }}
                    title="弹幕设置（字号 / 透明度 / 显示区域）"
                    className={`rounded-md p-1.5 transition ${
                      showDanmakuMenu
                        ? 'bg-sky-500/25 text-sky-300'
                        : 'text-zinc-300 hover:bg-white/15 hover:text-white'
                    }`}
                  >
                    <SlidersHorizontal className="h-3.5 w-3.5" />
                  </button>

                  {showDanmakuMenu && (
                    <div className="absolute bottom-9 right-0 z-40 w-[240px] space-y-3 rounded-lg border border-white/15 bg-[#12161F]/95 p-3 text-xs shadow-2xl backdrop-blur-md">
                      <div>
                        <div className="mb-1.5 text-[11px] font-medium text-zinc-300">显示区域</div>
                        <div className="grid grid-cols-4 gap-1">
                          {DANMAKU_AREA_OPTIONS.map((opt) => {
                            const active = (settings.danmakuArea || 'half') === opt.id;
                            return (
                              <button
                                key={opt.id}
                                type="button"
                                onClick={() => void updateSettings({ danmakuArea: opt.id })}
                                className={`rounded px-1.5 py-1 text-[10px] font-medium transition ${
                                  active
                                    ? 'bg-sky-500/25 text-sky-300 border border-sky-500/50'
                                    : 'bg-white/5 text-zinc-400 border border-white/5 hover:bg-white/10 hover:text-zinc-200'
                                }`}
                              >
                                {opt.shortLabel}
                              </button>
                            );
                          })}
                        </div>
                      </div>

                      <div>
                        <div className="mb-1 flex items-center justify-between text-[11px] text-zinc-300">
                          <span>字号大小</span>
                          <span className="tabular-nums text-zinc-400">{effectiveDanmakuFontSize}px</span>
                        </div>
                        <input
                          type="range"
                          min={12}
                          max={28}
                          step={1}
                          value={effectiveDanmakuFontSize}
                          onChange={(e) =>
                            scheduleDanmakuPatch({ danmakuFontSize: Number(e.target.value) })
                          }
                          className="w-full accent-sky-400 cursor-pointer"
                        />
                        <div className="mt-1.5 grid grid-cols-4 gap-1">
                          {([
                            [14, '小'],
                            [16, '中'],
                            [20, '大'],
                            [24, '特大'],
                          ] as Array<[number, string]>).map(([sz, label]) => (
                            <button
                              key={sz}
                              type="button"
                              onClick={() => {
                                setDanmakuDraft(null);
                                void updateSettings({ danmakuFontSize: sz });
                              }}
                              className={`rounded px-1.5 py-0.5 text-[10px] transition ${
                                effectiveDanmakuFontSize === sz
                                  ? 'bg-sky-500/25 text-sky-300'
                                  : 'bg-white/5 text-zinc-400 hover:bg-white/10 hover:text-zinc-200'
                              }`}
                            >
                              {label}
                            </button>
                          ))}
                        </div>
                      </div>

                      <div>
                        <div className="mb-1 flex items-center justify-between text-[11px] text-zinc-300">
                          <span>不透明度</span>
                          <span className="tabular-nums text-zinc-400">
                            {Math.round(effectiveDanmakuOpacity * 100)}%
                          </span>
                        </div>
                        <input
                          type="range"
                          min={0.2}
                          max={1}
                          step={0.05}
                          value={effectiveDanmakuOpacity}
                          onChange={(e) =>
                            scheduleDanmakuPatch({ danmakuOpacity: Number(e.target.value) })
                          }
                          className="w-full accent-sky-400 cursor-pointer"
                        />
                      </div>

                      <label className="flex cursor-pointer items-center justify-between border-t border-white/10 pt-2 text-[11px] text-zinc-300">
                        <span>纯净过滤（屏蔽广告/刷屏）</span>
                        <input
                          type="checkbox"
                          checked={settings.danmakuPureMode}
                          onChange={(e) =>
                            void updateSettings({ danmakuPureMode: e.target.checked })
                          }
                          className="accent-emerald-500"
                        />
                      </label>
                    </div>
                  )}
                </div>
              )}

              {/* 右侧弹幕/聊天栏抽屉开关 */}
              {!isCompactView && (
                <button
                  onClick={() => setChatOpen((v) => !v)}
                  title={chatOpen ? '收起聊天栏' : '展开聊天栏'}
                  className={`rounded-md p-1.5 transition ${
                    chatOpen
                      ? 'bg-sky-500/25 text-sky-300 hover:bg-sky-500/35'
                      : 'text-zinc-300 hover:bg-white/15 hover:text-white'
                  }`}
                >
                  <MessageCircle className="h-3.5 w-3.5" />
                </button>
              )}

              {/* 画面适应 / 铺满切换（非油管） */}
              {streamer.platform !== 'youtube' && !isCompactView && (
                <button
                  onClick={handleToggleFit}
                  title={fitMode === 'cover' ? '切换为完整适应比例' : '铺满画面（去黑边）'}
                  className={`rounded-md px-1.5 py-1 text-[10px] font-medium transition ${
                    fitMode === 'cover'
                      ? 'bg-white/20 text-white'
                      : 'text-zinc-300 hover:bg-white/15 hover:text-white'
                  }`}
                >
                  {fitMode === 'cover' ? '铺满' : '适应'}
                </button>
              )}

              {/* 画中画 PiP */}
              {pipSupported && !isCompactView && (
                <button
                  onClick={() => void videoHandleRef.current?.togglePiP()}
                  title="系统画中画小窗 (PiP)"
                  className="rounded-md p-1.5 text-zinc-300 hover:bg-white/15 hover:text-white transition"
                >
                  <PictureInPicture2 className="h-3.5 w-3.5" />
                </button>
              )}

              {/* 网页全屏（窗口内铺满） */}
              <button
                onClick={() => {
                  if (isFullscreen) {
                    void handleToggleFullscreen();
                  }
                  setWebFullscreen(!webFullscreen);
                }}
                title={webFullscreen ? '退出网页全屏 (Esc)' : '网页全屏（窗口内铺满）'}
                className="rounded-md p-1.5 text-zinc-300 hover:bg-white/15 hover:text-white transition"
              >
                {webFullscreen ? <Shrink className="h-3.5 w-3.5" /> : <Expand className="h-3.5 w-3.5" />}
              </button>

              {/* 系统真全屏 */}
              <button
                onClick={() => void handleToggleFullscreen()}
                title={isFullscreen ? '退出全屏' : '进入显示器全屏'}
                className="rounded-md p-1.5 text-zinc-300 hover:bg-white/15 hover:text-white transition"
              >
                {isFullscreen ? <Minimize className="h-3.5 w-3.5" /> : <Maximize className="h-3.5 w-3.5" />}
              </button>
            </div>
          </div>
        )}

        {/* 控制栏隐藏时的极简声音常驻角标 */}
        {isAudioActive && !shouldShowControls && (
          <div className="pointer-events-none absolute bottom-2 left-2 z-20 flex items-center gap-1 rounded-full bg-sky-500/80 px-2 py-0.5 text-[10px] font-semibold text-white shadow">
            <Volume2 className="h-3 w-3" /> 声音
          </div>
        )}
      </div>

      {/* B站/斗鱼/虎牙 右侧可折叠双 Tab 互动抽屉（实时弹幕 + 贡献榜 + 发弹幕） */}
      {chatOpen && streamer.platform !== 'youtube' && isPlayingLive && !isCompactView && (
        <DanmakuChatDrawer
          streamer={streamer}
          realRoomId={streamInfo?.realRoomId || streamer.realRoomId}
          roomKey={roomKey}
          messages={danmakuQueues[roomKey] || []}
          status={danmakuStatusMap[roomKey]}
          pureMode={settings.danmakuPureMode}
          watchMinutes={watchMinutes}
          onClose={() => setChatOpen(false)}
        />
      )}
    </div>
  );
};
