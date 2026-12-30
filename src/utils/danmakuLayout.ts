import type { DanmakuArea } from '../../shared/types';

export const DANMAKU_AREA_OPTIONS: Array<{
  id: DanmakuArea;
  label: string;
  shortLabel: string;
  ratio: number;
}> = [
  { id: 'quarter', label: '顶部 1/4', shortLabel: '1/4屏', ratio: 0.25 },
  { id: 'half', label: '半屏', shortLabel: '半屏', ratio: 0.5 },
  { id: 'threeQuarters', label: '3/4 屏', shortLabel: '3/4屏', ratio: 0.75 },
  { id: 'full', label: '全屏', shortLabel: '全屏', ratio: 1 },
];

export function getDanmakuAreaRatio(area?: DanmakuArea): number {
  const found = DANMAKU_AREA_OPTIONS.find((item) => item.id === area);
  return found ? found.ratio : 0.5;
}

export function computeDanmakuLanes(
  containerHeight: number,
  fontSize: number,
  area?: DanmakuArea
): { laneCount: number; laneHeight: number; topOffsetPx: number } {
  const topOffsetPx = 10;
  const laneHeight = Math.max(22, Math.round(fontSize * 1.48));
  const safeHeight = Math.max(120, containerHeight);
  const usableHeight = Math.max(
    laneHeight,
    Math.floor((safeHeight - topOffsetPx) * getDanmakuAreaRatio(area))
  );
  const laneCount = Math.max(1, Math.floor(usableHeight / laneHeight));
  return { laneCount, laneHeight, topOffsetPx };
}

export function estimateDanmakuWidth(text: string, fontSize: number): number {
  let width = 0;
  for (const ch of text) {
    const code = ch.codePointAt(0) ?? 0;
    width += code <= 0x7f ? fontSize * 0.6 : fontSize * 1.05;
  }
  return Math.ceil(width + 28);
}

export function computeDanmakuDurationSec(
  containerWidth: number,
  textWidth: number,
  speedPxPerSec = 185
): number {
  const totalDist = Math.max(320, containerWidth) + textWidth;
  return Number(Math.max(5.5, Math.min(11.5, totalDist / speedPxPerSec)).toFixed(2));
}

export function allocateDanmakuLane(
  laneReadyAt: number[],
  laneCount: number,
  now: number,
  textWidth: number,
  containerWidth: number,
  durationSec: number
): { lane: number; nextReadyAt: number; overlapped: boolean } {
  const count = Math.max(1, laneCount);
  let chosenLane = -1;
  let overlapped = false;

  for (let i = 0; i < count; i++) {
    if ((laneReadyAt[i] || 0) <= now) {
      chosenLane = i;
      break;
    }
  }

  if (chosenLane < 0) {
    overlapped = true;
    chosenLane = 0;
    let earliest = laneReadyAt[0] || 0;
    for (let i = 1; i < count; i++) {
      const readyAt = laneReadyAt[i] || 0;
      if (readyAt < earliest) {
        earliest = readyAt;
        chosenLane = i;
      }
    }
  }

  const totalDist = Math.max(320, containerWidth) + textWidth;
  const entryTimeMs = ((textWidth + 36) / totalDist) * durationSec * 1000;
  const nextReadyAt = now + Math.max(600, entryTimeMs);

  return { lane: chosenLane, nextReadyAt, overlapped };
}

/**
 * 判断容器尺寸是否发生显著跨级变化（如九宫格 <-> 全屏），触发清屏与轨道重置
 */
export function shouldResetDanmakuOnResize(
  prev: { width: number; height: number },
  next: { width: number; height: number }
): boolean {
  if (prev.width <= 0 || prev.height <= 0) {
    return false;
  }
  return Math.abs(next.width - prev.width) >= 40 || Math.abs(next.height - prev.height) >= 40;
}
