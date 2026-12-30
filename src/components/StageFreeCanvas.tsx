import React, { useEffect, useRef, useState } from 'react';
import { LayoutGrid } from 'lucide-react';
import type { Streamer } from '../../shared/types';
import { useAppStore } from '../store/useAppStore';
import { StreamTile } from './StreamTile';

interface StageFreeCanvasProps {
  watchedStreamers: Streamer[];
}

export const StageFreeCanvas: React.FC<StageFreeCanvasProps> = ({ watchedStreamers }) => {
  const stageRef = useRef<HTMLDivElement | null>(null);
  const freeRects = useAppStore((s) => s.freeRects);
  const webFullscreenId = useAppStore((s) => s.webFullscreenId);
  const updateFreeRect = useAppStore((s) => s.updateFreeRect);
  const bringToFront = useAppStore((s) => s.bringToFront);
  const autoTidyFreeRects = useAppStore((s) => s.autoTidyFreeRects);
  const watchStreamer = useAppStore((s) => s.watchStreamer);

  const [interaction, setInteraction] = useState<{
    id: string;
    kind: 'drag' | 'resize';
    startX: number;
    startY: number;
    originX: number;
    originY: number;
    originW: number;
    originH: number;
  } | null>(null);

  const freeRectsRef = useRef(freeRects);
  freeRectsRef.current = freeRects;

  // 在 window 级监听指针移动与松开，确保拖出窗口边界也不会卡死或粘连
  useEffect(() => {
    if (!interaction) return;

    const handleMove = (e: PointerEvent) => {
      if (!stageRef.current) return;
      const stageRect = stageRef.current.getBoundingClientRect();
      const dx = e.clientX - interaction.startX;
      const dy = e.clientY - interaction.startY;

      if (interaction.kind === 'drag') {
        const nextX = Math.max(0, Math.min(stageRect.width - 120, interaction.originX + dx));
        const nextY = Math.max(0, Math.min(stageRect.height - 80, interaction.originY + dy));
        updateFreeRect(interaction.id, { x: nextX, y: nextY });
      } else {
        const nextW = Math.max(280, Math.min(stageRect.width - interaction.originX, interaction.originW + dx));
        const nextH = Math.max(180, Math.min(stageRect.height - interaction.originY, interaction.originH + dy));
        updateFreeRect(interaction.id, { width: nextW, height: nextH });
      }
    };

    const handleUp = () => {
      const rect = freeRectsRef.current[interaction.id];
      if (rect) updateFreeRect(interaction.id, rect, true);
      setInteraction(null);
    };

    window.addEventListener('pointermove', handleMove);
    window.addEventListener('pointerup', handleUp);
    window.addEventListener('pointercancel', handleUp);
    return () => {
      window.removeEventListener('pointermove', handleMove);
      window.removeEventListener('pointerup', handleUp);
      window.removeEventListener('pointercancel', handleUp);
    };
  }, [interaction, updateFreeRect]);

  const handleDropOnCanvas = (e: React.DragEvent) => {
    e.preventDefault();
    const streamerId = e.dataTransfer.getData('application/x-laotou-streamer');
    if (!streamerId || !stageRef.current) return;
    const bounds = stageRef.current.getBoundingClientRect();
    watchStreamer(streamerId);
    updateFreeRect(
      streamerId,
      {
        x: Math.max(0, e.clientX - bounds.left - 240),
        y: Math.max(0, e.clientY - bounds.top - 140),
        width: 520,
        height: 310,
      },
      true
    );
  };

  return (
    <div
      ref={stageRef}
      className="relative z-0 isolate h-full w-full overflow-hidden bg-[#090B0F]"
      style={{
        backgroundImage: 'radial-gradient(rgba(255,255,255,0.06) 1px, transparent 1px)',
        backgroundSize: '24px 24px',
      }}
      onDragOver={(e) => e.preventDefault()}
      onDrop={handleDropOnCanvas}
    >
      {/* 自由画布快捷整理浮标（窗口 zIndex 归一化 1..N，低于 z-30） */}
      {!webFullscreenId && (
        <button
          onClick={() => {
            if (!stageRef.current) return;
            const b = stageRef.current.getBoundingClientRect();
            autoTidyFreeRects(b.width, b.height);
          }}
          className="absolute bottom-3 right-3 z-30 flex items-center gap-1.5 rounded-full border border-white/15 bg-[#151923]/90 px-3 py-1.5 text-xs text-zinc-200 shadow-lg backdrop-blur hover:bg-white/15 transition"
        >
          <LayoutGrid className="h-3.5 w-3.5" /> 自动铺满整理
        </button>
      )}

      {watchedStreamers.map((streamer, idx) => {
        const isWebFs = webFullscreenId === streamer.id;
        const rect = freeRects[streamer.id] || {
          x: 24 + (idx % 3) * 40,
          y: 24 + (idx % 3) * 36,
          width: 540,
          height: 320,
          zIndex: idx + 1,
        };

        const wrapperStyle: React.CSSProperties = isWebFs
          ? {
              position: 'absolute',
              inset: 0,
              zIndex: 50,
            }
          : {
              position: 'absolute',
              left: rect.x,
              top: rect.y,
              width: rect.width,
              height: rect.height,
              zIndex: Math.min(25, Math.max(1, rect.zIndex || 1)),
            };

        return (
          <div
            key={streamer.id}
            style={wrapperStyle}
            onPointerDown={() => {
              if (!isWebFs) bringToFront(streamer.id);
            }}
            className={isWebFs ? 'bg-black' : 'shadow-2xl'}
          >
            <StreamTile
              streamer={streamer}
              slotIndex={idx}
              isMainSlot={idx === 0}
              isFreeCanvas
              compact={rect.width < 420}
              onPointerDownHeader={(e) => {
                if (isWebFs) return;
                e.stopPropagation();
                bringToFront(streamer.id);
                setInteraction({
                  id: streamer.id,
                  kind: 'drag',
                  startX: e.clientX,
                  startY: e.clientY,
                  originX: rect.x,
                  originY: rect.y,
                  originW: rect.width,
                  originH: rect.height,
                });
              }}
            />

            {/* 右下角贴角缩放手柄（配合底部控制栏 pr-5，不与全屏按钮重叠） */}
            {!isWebFs && (
              <div
                onPointerDown={(e) => {
                  e.stopPropagation();
                  bringToFront(streamer.id);
                  setInteraction({
                    id: streamer.id,
                    kind: 'resize',
                    startX: e.clientX,
                    startY: e.clientY,
                    originX: rect.x,
                    originY: rect.y,
                    originW: rect.width,
                    originH: rect.height,
                  });
                }}
                title="拖拽调整窗口大小"
                className="absolute bottom-0 right-0 z-40 h-3.5 w-3.5 cursor-nwse-resize rounded-br-lg bg-gradient-to-tl from-white/40 via-white/10 to-transparent opacity-40 hover:opacity-100 transition-opacity"
              />
            )}
          </div>
        );
      })}
    </div>
  );
};
