import React, { useState } from 'react';
import type { GridPreset, Streamer } from '../../shared/types';
import { useAppStore } from '../store/useAppStore';
import { StreamTile } from './StreamTile';

interface StageGridProps {
  watchedStreamers: Streamer[];
  gridPreset: GridPreset;
}

export const StageGrid: React.FC<StageGridProps> = ({ watchedStreamers, gridPreset }) => {
  const swapWatched = useAppStore((s) => s.swapWatched);
  const watchStreamer = useAppStore((s) => s.watchStreamer);
  const [draggingId, setDraggingId] = useState<string | null>(null);

  const count = watchedStreamers.length;

  const getLayoutClasses = (): { gridClass: string; mainSpans?: string } => {
    if (gridPreset === '1' || count === 1) {
      return { gridClass: 'grid-cols-1 grid-rows-1' };
    }
    if (gridPreset === '2' || (gridPreset === 'auto' && count === 2)) {
      return { gridClass: 'grid-cols-2 grid-rows-1' };
    }
    if (gridPreset === '1+2') {
      return { gridClass: 'grid-cols-3 grid-rows-2', mainSpans: 'col-span-2 row-span-2' };
    }
    if (gridPreset === '1+3') {
      return { gridClass: 'grid-cols-4 grid-rows-3', mainSpans: 'col-span-3 row-span-3' };
    }
    if (gridPreset === '2x2' || (gridPreset === 'auto' && count <= 4)) {
      return { gridClass: 'grid-cols-2 grid-rows-2' };
    }
    if (gridPreset === '2x3' || (gridPreset === 'auto' && count <= 6)) {
      return { gridClass: 'grid-cols-3 grid-rows-2' };
    }
    if (gridPreset === 'auto' && count > 9) {
      return { gridClass: 'grid-cols-4 auto-rows-fr' };
    }
    return { gridClass: 'grid-cols-3 grid-rows-3' };
  };

  const { gridClass, mainSpans } = getLayoutClasses();

  const handleDropOnTile = (targetStreamer: Streamer, slotIndex: number) => (e: React.DragEvent) => {
    e.preventDefault();
    const sidebarStreamerId = e.dataTransfer.getData('application/x-laotou-streamer');
    const tileStreamerId = e.dataTransfer.getData('application/x-laotou-tile');
    setDraggingId(null);

    if (tileStreamerId) {
      swapWatched(tileStreamerId, targetStreamer.id);
    } else if (sidebarStreamerId) {
      watchStreamer(sidebarStreamerId, slotIndex);
    }
  };

  return (
    <div
      className={`relative z-0 isolate grid h-full w-full gap-1.5 p-1.5 ${gridClass}`}
      onDragOver={(e) => e.preventDefault()}
    >
      {watchedStreamers.map((streamer, idx) => {
        const isMain = idx === 0;
        const spanClass = isMain && mainSpans ? mainSpans : '';
        return (
          <div key={streamer.id} className={`min-h-0 min-w-0 ${spanClass}`}>
            <StreamTile
              streamer={streamer}
              slotIndex={idx}
              isMainSlot={isMain}
              compact={count >= 5 || (Boolean(mainSpans) && !isMain)}
              isDragging={draggingId === streamer.id}
              onDragStart={(e) => {
                e.dataTransfer.setData('application/x-laotou-tile', streamer.id);
                setDraggingId(streamer.id);
              }}
              onDragEnd={() => setDraggingId(null)}
              onDragOver={(e) => e.preventDefault()}
              onDrop={handleDropOnTile(streamer, idx)}
            />
          </div>
        );
      })}
    </div>
  );
};
