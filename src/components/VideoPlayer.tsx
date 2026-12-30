import React, { forwardRef, useEffect, useImperativeHandle, useRef } from 'react';
import mpegts from 'mpegts.js';
import Hls from 'hls.js';
import type { StreamLine } from '../../shared/types';
import { evaluatePlaybackWatchdog, type FailureKind } from '../utils/streamRecovery';

export interface VideoPlayerHandle {
  togglePiP: () => Promise<void>;
  jumpToLive: () => void;
}

interface VideoPlayerProps {
  line: StreamLine;
  muted: boolean;
  volume: number;
  paused: boolean;
  fitMode: 'contain' | 'cover';
  reloadKey: number;
  onFatalError: (reason?: string, kind?: FailureKind) => void;
  onPlaying?: () => void;
  onBufferingChange?: (buffering: boolean) => void;
  onStats?: (stats: { speedKbps?: number; resolution?: string; height?: number }) => void;
}

function jumpElementToLiveEdge(video: HTMLVideoElement, minGapSec = 1.2): void {
  try {
    if (video.buffered.length > 0) {
      const liveEdge = video.buffered.end(video.buffered.length - 1);
      if (liveEdge - video.currentTime > minGapSec) {
        video.currentTime = Math.max(0, liveEdge - 0.35);
      }
    }
  } catch {
    // 忽略追帧异常
  }
}

export const VideoPlayer = forwardRef<VideoPlayerHandle, VideoPlayerProps>(
  (
    {
      line,
      muted,
      volume,
      paused,
      fitMode,
      reloadKey,
      onFatalError,
      onPlaying,
      onBufferingChange,
      onStats,
    },
    ref
  ) => {
    const videoRef = useRef<HTMLVideoElement | null>(null);
    const errorCallbackRef = useRef(onFatalError);
    const playingCallbackRef = useRef(onPlaying);
    const bufferingCallbackRef = useRef(onBufferingChange);
    const statsCallbackRef = useRef(onStats);
    const pausedRef = useRef(paused);

    errorCallbackRef.current = onFatalError;
    playingCallbackRef.current = onPlaying;
    bufferingCallbackRef.current = onBufferingChange;
    statsCallbackRef.current = onStats;
    pausedRef.current = paused;

    useImperativeHandle(ref, () => ({
      togglePiP: async () => {
        const video = videoRef.current;
        if (!video || !document.pictureInPictureEnabled) return;
        try {
          if (document.pictureInPictureElement === video) {
            await document.exitPictureInPicture();
          } else {
            await video.requestPictureInPicture();
          }
        } catch {
          // 忽略浏览器不支持或用户取消画中画
        }
      },
      jumpToLive: () => {
        const video = videoRef.current;
        if (!video) return;
        jumpElementToLiveEdge(video, 1.2);
      },
    }));

    useEffect(() => {
      const video = videoRef.current;
      if (!video) return;
      video.muted = muted;
      video.volume = Math.max(0, Math.min(1, volume));
    }, [muted, volume]);

    // 响应播放/暂停状态变化，恢复播放时自动追到最新直播进度
    useEffect(() => {
      const video = videoRef.current;
      if (!video) return;
      if (paused) {
        video.pause();
      } else {
        jumpElementToLiveEdge(video, 1.5);
        video.play().catch(() => {});
      }
    }, [paused]);

    useEffect(() => {
      const video = videoRef.current;
      const rawPlayUrl = line.proxyUrl || line.url;
      if (!video || !rawPlayUrl) return;

      // Web Worker (blob:) 内无法解析相对路径，必须转为同源绝对 URL；
      // FLV 反代流自动走 WebSocket 二进制推流 (/ws/stream)，彻底绕过浏览器同源 6 路 HTTP/1.1 连接上限
      const parsedPlayUrl = new URL(rawPlayUrl, window.location.origin);
      const authToken = window.electronAPI?.authToken;
      const authHeaders = authToken ? { 'X-Laotou-Token': authToken } : undefined;

      let flvPlayUrl = parsedPlayUrl.toString();
      if (line.type === 'flv' && rawPlayUrl.startsWith('/api/proxy/stream?')) {
        const wsProto = parsedPlayUrl.protocol === 'https:' ? 'wss:' : 'ws:';
        const wsUrl = new URL(`${wsProto}//${parsedPlayUrl.host}/ws/stream${parsedPlayUrl.search}`);
        if (authToken) {
          wsUrl.searchParams.set('token', authToken);
        }
        flvPlayUrl = wsUrl.toString();
      }
      const playUrl = parsedPlayUrl.toString();

      let flvPlayer: mpegts.Player | null = null;
      let hlsPlayer: Hls | null = null;
      let disposed = false;
      let reportedFailure = false;

      const startedAt = Date.now();
      let hasPlayedOnce = false;
      let lastTime = video.currentTime || 0;
      let lastAdvanceAt = startedAt;
      let unexpectedPauseCount = 0;
      let unexpectedPauseTimer: number | null = null;

      const reportFailure = (reason?: string, kind: FailureKind = 'error') => {
        if (disposed || reportedFailure || pausedRef.current) return;
        reportedFailure = true;
        bufferingCallbackRef.current?.(false);
        errorCallbackRef.current(reason, kind);
      };

      bufferingCallbackRef.current?.(true);

      const handleCanPlay = () => {
        if (pausedRef.current) return;
        video.play().catch(() => {
          if (!video.muted) {
            video.muted = true;
            video.play().catch(() => {});
          }
        });
      };

      const handlePlaying = () => {
        hasPlayedOnce = true;
        lastAdvanceAt = Date.now();
        lastTime = video.currentTime || lastTime;
        unexpectedPauseCount = 0;
        bufferingCallbackRef.current?.(false);
        playingCallbackRef.current?.();
        if (video.videoWidth && video.videoHeight) {
          statsCallbackRef.current?.({
            resolution: `${video.videoWidth}x${video.videoHeight}`,
            height: video.videoHeight,
          });
        }
      };

      const handleWaiting = () => {
        if (!pausedRef.current) {
          bufferingCallbackRef.current?.(true);
        }
      };

      const handleEnded = () => {
        if (!disposed && !pausedRef.current) {
          reportFailure('直播流已结束，正在重连', 'eof');
        }
      };

      const handleUnexpectedPause = () => {
        if (disposed || pausedRef.current || video.ended) return;
        if (unexpectedPauseTimer) window.clearTimeout(unexpectedPauseTimer);
        unexpectedPauseTimer = window.setTimeout(() => {
          if (disposed || pausedRef.current || !video.paused || video.ended) return;
          jumpElementToLiveEdge(video, 1.5);
          video.play().catch(() => {});
        }, 250);
      };

      const handleVisibilityChange = () => {
        if (disposed || document.visibilityState !== 'visible' || pausedRef.current) return;
        if (video.paused && !video.ended) {
          jumpElementToLiveEdge(video, 1.5);
          video.play().catch(() => {});
        }
      };

      video.addEventListener('canplay', handleCanPlay);
      video.addEventListener('playing', handlePlaying);
      video.addEventListener('waiting', handleWaiting);
      video.addEventListener('ended', handleEnded);
      video.addEventListener('pause', handleUnexpectedPause);
      document.addEventListener('visibilitychange', handleVisibilityChange);

      if (line.type === 'flv' && mpegts.isSupported()) {
        flvPlayer = mpegts.createPlayer(
          {
            type: 'flv',
            isLive: true,
            url: flvPlayUrl,
            cors: false,
            withCredentials: true,
            hasAudio: true,
            hasVideo: true,
          },
          {
            enableWorker: true,
            enableStashBuffer: false,
            stashInitialSize: 128,
            liveBufferLatencyChasing: true,
            liveBufferLatencyMaxLatency: 3.5,
            liveBufferLatencyMinRemain: 0.8,
            autoCleanupSourceBuffer: true,
            autoCleanupMaxBackwardDuration: 20,
            autoCleanupMinBackwardDuration: 10,
            headers: authHeaders,
          }
        );

        flvPlayer.attachMediaElement(video);
        flvPlayer.load();
        if (!pausedRef.current) {
          flvPlayer.play();
        }

        flvPlayer.on(mpegts.Events.STATISTICS_INFO, (info: { speed?: number }) => {
          if (!disposed && info?.speed !== undefined) {
            statsCallbackRef.current?.({
              speedKbps: Math.round(info.speed),
              resolution:
                video.videoWidth && video.videoHeight
                  ? `${video.videoWidth}x${video.videoHeight}`
                  : undefined,
              height: video.videoHeight || undefined,
            });
          }
        });

        flvPlayer.on(mpegts.Events.LOADING_COMPLETE, () => {
          if (!disposed && !pausedRef.current) {
            reportFailure('CDN 流连接结束，正在重连', 'eof');
          }
        });

        flvPlayer.on(mpegts.Events.ERROR, (errorType: string, errorDetail: string) => {
          console.warn('[VideoPlayer FLV Error]', errorType, errorDetail);
          if (!disposed) {
            reportFailure(`${errorType}: ${errorDetail}`, 'error');
          }
        });
      } else if (line.type === 'hls' && Hls.isSupported()) {
        hlsPlayer = new Hls({
          lowLatencyMode: true,
          liveSyncDurationCount: 3,
          maxBufferLength: 10,
          xhrSetup: (xhr) => {
            xhr.withCredentials = true;
            if (authToken) {
              xhr.setRequestHeader('X-Laotou-Token', authToken);
            }
          },
        });
        hlsPlayer.loadSource(playUrl);
        hlsPlayer.attachMedia(video);
        hlsPlayer.on(Hls.Events.MANIFEST_PARSED, () => {
          if (!pausedRef.current) {
            video.play().catch(() => {});
          }
        });
        hlsPlayer.on(Hls.Events.ERROR, (_event, data) => {
          if (!disposed && data.fatal) {
            console.warn('[VideoPlayer HLS Error]', data.type, data.details);
            reportFailure(`${data.type}: ${data.details}`, 'error');
          }
        });
      } else if (video.canPlayType('application/vnd.apple.mpegurl')) {
        video.src = playUrl;
        if (!pausedRef.current) {
          video.play().catch(() => {});
        }
      } else {
        reportFailure('当前环境不支持该流格式', 'error');
      }

      const watchdogTimer = window.setInterval(() => {
        if (disposed || reportedFailure) return;
        const now = Date.now();
        if (pausedRef.current) {
          lastAdvanceAt = now;
          unexpectedPauseCount = 0;
          return;
        }
        const curTime = video.currentTime || 0;
        if (Math.abs(curTime - lastTime) >= 0.05) {
          lastTime = curTime;
          lastAdvanceAt = now;
          hasPlayedOnce = true;
          unexpectedPauseCount = 0;
        }
        const decision = evaluatePlaybackWatchdog({
          userPaused: pausedRef.current,
          videoPaused: video.paused,
          ended: video.ended,
          hasPlayedOnce,
          now,
          startedAt,
          lastAdvanceAt,
          unexpectedPauseCount,
        });
        if (decision.action === 'resume_play') {
          unexpectedPauseCount += 1;
          jumpElementToLiveEdge(video, 1.5);
          video.play().catch(() => {});
        } else if (decision.action === 'reconnect') {
          reportFailure(decision.reason, decision.kind);
        }
      }, 3000);

      return () => {
        disposed = true;
        window.clearInterval(watchdogTimer);
        if (unexpectedPauseTimer) window.clearTimeout(unexpectedPauseTimer);
        video.removeEventListener('canplay', handleCanPlay);
        video.removeEventListener('playing', handlePlaying);
        video.removeEventListener('waiting', handleWaiting);
        video.removeEventListener('ended', handleEnded);
        video.removeEventListener('pause', handleUnexpectedPause);
        document.removeEventListener('visibilitychange', handleVisibilityChange);
        if (flvPlayer) {
          try {
            flvPlayer.pause();
            flvPlayer.unload();
            flvPlayer.detachMediaElement();
            flvPlayer.destroy();
          } catch {
            // 忽略销毁时异常
          }
        }
        if (hlsPlayer) {
          try {
            hlsPlayer.destroy();
          } catch {
            // 忽略销毁时异常
          }
        }
      };
    }, [line.id, line.proxyUrl, line.url, line.type, reloadKey]);

    return (
      <video
        ref={videoRef}
        className={`h-full w-full bg-black ${fitMode === 'cover' ? 'object-cover' : 'object-contain'}`}
        playsInline
        autoPlay
        muted={muted}
      />
    );
  }
);

VideoPlayer.displayName = 'VideoPlayer';
