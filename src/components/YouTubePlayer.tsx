import React, { useEffect, useRef, useState } from 'react';
import type { FailureKind } from '../utils/streamRecovery';

declare global {
  interface Window {
    YT?: any;
    onYouTubeIframeAPIReady?: () => void;
  }
}

let ytApiPromise: Promise<void> | null = null;
function loadYouTubeIframeApi(): Promise<void> {
  if (window.YT?.Player) return Promise.resolve();
  if (ytApiPromise) return ytApiPromise;
  ytApiPromise = new Promise((resolve) => {
    const prev = window.onYouTubeIframeAPIReady;
    window.onYouTubeIframeAPIReady = () => {
      prev?.();
      resolve();
    };
    const script = document.createElement('script');
    script.src = 'https://www.youtube.com/iframe_api';
    script.async = true;
    document.head.appendChild(script);
  });
  return ytApiPromise;
}

interface YouTubePlayerProps {
  videoId: string;
  muted: boolean;
  volume: number;
  paused?: boolean;
  reloadKey: number;
  showChat: boolean;
  onPlaying?: () => void;
  onFatalError?: (reason?: string, kind?: FailureKind) => void;
}

export const YouTubePlayer: React.FC<YouTubePlayerProps> = ({
  videoId,
  muted,
  volume,
  paused = false,
  reloadKey,
  showChat,
  onPlaying,
  onFatalError,
}) => {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const playerRef = useRef<any>(null);
  const pausedRef = useRef(paused);
  const onPlayingRef = useRef(onPlaying);
  const onFatalErrorRef = useRef(onFatalError);
  const lastPointerAtRef = useRef<number>(0);
  const bufferingSinceRef = useRef<number | null>(null);
  const [fallbackIframe, setFallbackIframe] = useState(false);

  pausedRef.current = paused;
  onPlayingRef.current = onPlaying;
  onFatalErrorRef.current = onFatalError;

  // 同步全局独奏静音与音量到 YouTube IFrame API
  useEffect(() => {
    const p = playerRef.current;
    if (!p || typeof p.mute !== 'function') return;
    try {
      p.setVolume(Math.round(Math.max(0, Math.min(1, volume)) * 100));
      if (muted) p.mute();
      else p.unMute();
    } catch {
      // IFrame 尚未就绪时忽略
    }
  }, [muted, volume]);

  // 同步播放/暂停控制到 YouTube IFrame API
  useEffect(() => {
    const p = playerRef.current;
    if (!p || typeof p.playVideo !== 'function') return;
    try {
      if (paused) p.pauseVideo();
      else p.playVideo();
    } catch {
      // IFrame 尚未就绪时忽略
    }
  }, [paused]);

  useEffect(() => {
    let cancelled = false;
    let resumeTimer: number | null = null;
    bufferingSinceRef.current = null;
    setFallbackIframe(false);

    const mountPlayer = async () => {
      try {
        await loadYouTubeIframeApi();
        if (cancelled || !containerRef.current) return;
        containerRef.current.innerHTML = '';
        const target = document.createElement('div');
        target.style.width = '100%';
        target.style.height = '100%';
        containerRef.current.appendChild(target);

        playerRef.current = new window.YT.Player(target, {
          videoId,
          host: 'https://www.youtube-nocookie.com',
          playerVars: {
            autoplay: 1,
            mute: muted ? 1 : 0,
            controls: 1,
            rel: 0,
            modestbranding: 1,
            iv_load_policy: 3, // 关闭视频注释广告卡片
            playsinline: 1,
            origin: window.location.origin,
          },
          events: {
            onReady: (ev: any) => {
              if (cancelled) return;
              ev.target.setVolume(Math.round(volume * 100));
              if (muted) ev.target.mute();
              else ev.target.unMute();
              if (!pausedRef.current) {
                ev.target.playVideo();
              }
              onPlayingRef.current?.();
            },
            onStateChange: (ev: any) => {
              if (cancelled) return;
              const state = ev?.data;
              if (state === 1) {
                bufferingSinceRef.current = null;
                onPlayingRef.current?.();
              } else if (state === 3) {
                if (!bufferingSinceRef.current) {
                  bufferingSinceRef.current = Date.now();
                }
              } else if (state === 2) {
                bufferingSinceRef.current = null;
                // 若非用户主动暂停且最近无窗口内交互，自动恢复播放防止长时间观看被平台自动暂停
                if (!pausedRef.current && Date.now() - lastPointerAtRef.current > 4000) {
                  if (resumeTimer) window.clearTimeout(resumeTimer);
                  resumeTimer = window.setTimeout(() => {
                    if (cancelled || pausedRef.current || playerRef.current !== ev.target) return;
                    try {
                      ev.target.playVideo();
                    } catch {
                      // 忽略恢复异常
                    }
                  }, 300);
                }
              } else if (state === 0) {
                bufferingSinceRef.current = null;
                if (!pausedRef.current) {
                  onFatalErrorRef.current?.('YouTube 直播流中断，正在检测恢复', 'eof');
                }
              }
            },
            onError: () => {
              if (!cancelled) setFallbackIframe(true);
            },
          },
        });
      } catch {
        if (!cancelled) setFallbackIframe(true);
      }
    };

    void mountPlayer();

    const watchdogTimer = window.setInterval(() => {
      if (cancelled || pausedRef.current || bufferingSinceRef.current === null) return;
      const elapsed = Date.now() - bufferingSinceRef.current;
      if (elapsed > 30_000) {
        bufferingSinceRef.current = null;
        onFatalErrorRef.current?.('YouTube 缓冲超时，正在重连', 'stall');
      } else if (elapsed > 20_000) {
        try {
          playerRef.current?.playVideo?.();
        } catch {
          // 忽略拉起异常
        }
      }
    }, 5000);

    return () => {
      cancelled = true;
      window.clearInterval(watchdogTimer);
      if (resumeTimer) window.clearTimeout(resumeTimer);
      if (playerRef.current?.destroy) {
        try {
          playerRef.current.destroy();
        } catch {
          // 忽略销毁异常
        }
      }
      playerRef.current = null;
    };
  }, [videoId, reloadKey]);

  const chatOrigin = window.location.hostname || '127.0.0.1';

  return (
    <div
      className="flex h-full w-full bg-black"
      onPointerDownCapture={() => {
        lastPointerAtRef.current = Date.now();
      }}
    >
      <div className="relative flex-1 min-w-0 h-full">
        {fallbackIframe ? (
          <iframe
            key={`${videoId}-${reloadKey}`}
            src={`https://www.youtube-nocookie.com/embed/${encodeURIComponent(videoId)}?autoplay=1&mute=${muted ? 1 : 0}&rel=0&modestbranding=1&iv_load_policy=3`}
            className="h-full w-full border-0"
            allow="autoplay; encrypted-media; picture-in-picture; fullscreen"
            allowFullScreen
            title={`YouTube ${videoId}`}
          />
        ) : (
          <div ref={containerRef} className="h-full w-full" />
        )}
      </div>

      {showChat && (
        <div className="w-[260px] shrink-0 border-l border-white/10 bg-[#0F1218]">
          <iframe
            src={`https://www.youtube.com/live_chat?v=${encodeURIComponent(videoId)}&embed_domain=${encodeURIComponent(chatOrigin)}&dark_theme=1`}
            className="h-full w-full border-0"
            title="YouTube Live Chat"
          />
        </div>
      )}
    </div>
  );
};
