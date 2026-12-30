import React, { useEffect, useRef, useState } from 'react';
import type { DanmakuArea, DanmakuMessage } from '../../shared/types';
import {
  allocateDanmakuLane,
  computeDanmakuDurationSec,
  computeDanmakuLanes,
  estimateDanmakuWidth,
  shouldResetDanmakuOnResize,
} from '../utils/danmakuLayout';

interface DanmakuOverlayProps {
  messages: DanmakuMessage[];
  opacity: number;
  fontSize: number;
  area: DanmakuArea;
}

interface ActiveDanmakuItem {
  id: string;
  text: string;
  color: string;
  topPx: number;
  durationSec: number;
  expiresAt: number;
}

const MAX_ACTIVE_DANMAKU = 120;

export const DanmakuOverlay: React.FC<DanmakuOverlayProps> = ({
  messages,
  opacity,
  fontSize,
  area,
}) => {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const seenIdsRef = useRef<Set<string>>(new Set());
  const initializedRef = useRef(false);
  const laneReadyAtRef = useRef<number[]>([]);
  const prevSizeRef = useRef<{ width: number; height: number }>({ width: 0, height: 0 });
  const activeCountRef = useRef(0);

  const [size, setSize] = useState<{ width: number; height: number }>({ width: 0, height: 0 });
  const [activeItems, setActiveItems] = useState<ActiveDanmakuItem[]>([]);

  useEffect(() => {
    activeCountRef.current = activeItems.length;
  }, [activeItems.length]);

  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;

    const updateSize = () => {
      const rect = el.getBoundingClientRect();
      const w = Math.round(rect.width);
      const h = Math.round(rect.height);
      if (w > 0 && h > 0) {
        const nextSize = { width: w, height: h };
        if (shouldResetDanmakuOnResize(prevSizeRef.current, nextSize)) {
          laneReadyAtRef.current = [];
        }
        prevSizeRef.current = nextSize;
        setSize((prev) => (prev.width === w && prev.height === h ? prev : nextSize));
      }
    };

    const scheduleSizeUpdate = () => {
      window.requestAnimationFrame(updateSize);
    };

    updateSize();
    window.addEventListener('resize', scheduleSizeUpdate);
    document.addEventListener('fullscreenchange', scheduleSizeUpdate);
    const observer = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(updateSize) : null;
    observer?.observe(el);
    return () => {
      observer?.disconnect();
      window.removeEventListener('resize', scheduleSizeUpdate);
      document.removeEventListener('fullscreenchange', scheduleSizeUpdate);
    };
  }, []);

  useEffect(() => {
    laneReadyAtRef.current = [];
  }, [area, fontSize]);

  useEffect(() => {
    const timer = window.setInterval(() => {
      const now = Date.now();
      setActiveItems((prev) => {
        const filtered = prev.filter((item) => item.expiresAt > now);
        return filtered.length === prev.length ? prev : filtered;
      });
    }, 2000);
    return () => window.clearInterval(timer);
  }, []);

  useEffect(() => {
    if (!initializedRef.current) {
      initializedRef.current = true;
      for (const msg of messages) {
        seenIdsRef.current.add(msg.id);
      }
      return;
    }

    if (size.width <= 0 || size.height <= 0) {
      return;
    }

    const incoming = messages.filter((msg) => !seenIdsRef.current.has(msg.id));
    if (incoming.length === 0) return;

    if (seenIdsRef.current.size > 400) {
      const currentSet = new Set(messages.map((m) => m.id));
      for (const id of seenIdsRef.current) {
        if (!currentSet.has(id)) seenIdsRef.current.delete(id);
      }
    }

    const now = Date.now();
    const { laneCount, laneHeight, topOffsetPx } = computeDanmakuLanes(size.height, fontSize, area);
    const spawned: ActiveDanmakuItem[] = [];

    // 单次批量最多渲染最新 12 条，避免切回页面瞬间堆积
    const batch = incoming.slice(-12);
    for (const msg of incoming) {
      seenIdsRef.current.add(msg.id);
    }

    const softCap = Math.max(24, laneCount * 4);

    for (const msg of batch) {
      if (activeCountRef.current + spawned.length >= MAX_ACTIVE_DANMAKU) {
        break;
      }
      const textWidth = estimateDanmakuWidth(msg.text, fontSize);
      const durationSec = computeDanmakuDurationSec(size.width, textWidth);
      const alloc = allocateDanmakuLane(
        laneReadyAtRef.current,
        laneCount,
        now,
        textWidth,
        size.width,
        durationSec
      );
      if (alloc.overlapped && activeCountRef.current + spawned.length >= softCap) {
        continue;
      }
      laneReadyAtRef.current[alloc.lane] = alloc.nextReadyAt;

      spawned.push({
        id: msg.id,
        text: msg.text,
        color: msg.color || '#ffffff',
        topPx: topOffsetPx + alloc.lane * laneHeight,
        durationSec,
        expiresAt: now + durationSec * 1000 + 1500,
      });
    }

    if (spawned.length > 0) {
      activeCountRef.current += spawned.length;
      setActiveItems((prev) => [...prev, ...spawned]);
    }
  }, [messages, size.width, size.height, fontSize, area]);

  return (
    <div
      ref={containerRef}
      className="danmaku-stage pointer-events-none absolute inset-0 overflow-hidden z-10"
      style={{ opacity }}
    >
      {size.width > 0 &&
        activeItems.map((item) => (
          <div
            key={item.id}
            className="danmaku-item"
            onAnimationEnd={() => {
              setActiveItems((prev) => prev.filter((it) => it.id !== item.id));
            }}
            style={{
              top: `${item.topPx}px`,
              fontSize: `${fontSize}px`,
              color: item.color,
              animationDuration: `${item.durationSec}s`,
            }}
          >
            {item.text}
          </div>
        ))}
    </div>
  );
};
