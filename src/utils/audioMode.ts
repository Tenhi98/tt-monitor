import type { AudioMode } from '../../shared/types';

export interface AudioStateSnapshot {
  audioMode: AudioMode;
  soloStreamerId: string | null;
  unmutedStreamerIds: string[];
  globalMuted: boolean;
}

export function isStreamerAudible(state: AudioStateSnapshot, streamerId: string): boolean {
  if (state.globalMuted) return false;
  if (state.audioMode === 'mix') {
    return state.unmutedStreamerIds.includes(streamerId);
  }
  return state.soloStreamerId === streamerId;
}

export function computeAudioModeSwitch(
  state: AudioStateSnapshot & { watchedIds: string[] },
  nextMode: AudioMode
): { audioMode: AudioMode; soloStreamerId: string | null; unmutedStreamerIds: string[] } {
  const watchedSet = new Set(state.watchedIds);
  const validUnmuted = state.unmutedStreamerIds.filter((id) => watchedSet.has(id));

  if (nextMode === 'mix') {
    const nextUnmuted = [...validUnmuted];
    if (
      !state.globalMuted &&
      state.soloStreamerId &&
      watchedSet.has(state.soloStreamerId) &&
      !nextUnmuted.includes(state.soloStreamerId)
    ) {
      nextUnmuted.push(state.soloStreamerId);
    }
    if (!state.globalMuted && nextUnmuted.length === 0 && state.watchedIds.length > 0) {
      nextUnmuted.push(state.watchedIds[0]);
    }
    const soloStreamerId =
      state.soloStreamerId && watchedSet.has(state.soloStreamerId)
        ? state.soloStreamerId
        : nextUnmuted[0] || state.watchedIds[0] || null;
    return {
      audioMode: 'mix',
      soloStreamerId,
      unmutedStreamerIds: nextUnmuted,
    };
  }

  let soloStreamerId: string | null = null;
  if (state.soloStreamerId && validUnmuted.includes(state.soloStreamerId) && watchedSet.has(state.soloStreamerId)) {
    soloStreamerId = state.soloStreamerId;
  } else if (validUnmuted.length > 0) {
    soloStreamerId = validUnmuted[0];
  } else if (state.soloStreamerId && watchedSet.has(state.soloStreamerId)) {
    soloStreamerId = state.soloStreamerId;
  } else {
    soloStreamerId = state.watchedIds[0] || null;
  }

  return {
    audioMode: 'solo',
    soloStreamerId,
    unmutedStreamerIds: validUnmuted,
  };
}

export function computeAudioToggle(
  state: AudioStateSnapshot,
  streamerId: string
): { soloStreamerId: string | null; unmutedStreamerIds: string[]; globalMuted: boolean } {
  if (state.audioMode === 'solo') {
    if (state.soloStreamerId === streamerId && !state.globalMuted) {
      return {
        soloStreamerId: state.soloStreamerId,
        unmutedStreamerIds: state.unmutedStreamerIds,
        globalMuted: true,
      };
    }
    return {
      soloStreamerId: streamerId,
      unmutedStreamerIds: state.unmutedStreamerIds,
      globalMuted: false,
    };
  }

  if (state.globalMuted) {
    const nextUnmuted = state.unmutedStreamerIds.includes(streamerId)
      ? state.unmutedStreamerIds
      : [...state.unmutedStreamerIds, streamerId];
    return {
      soloStreamerId: streamerId,
      unmutedStreamerIds: nextUnmuted,
      globalMuted: false,
    };
  }

  if (state.unmutedStreamerIds.includes(streamerId)) {
    return {
      soloStreamerId: state.soloStreamerId,
      unmutedStreamerIds: state.unmutedStreamerIds.filter((id) => id !== streamerId),
      globalMuted: false,
    };
  }

  return {
    soloStreamerId: streamerId,
    unmutedStreamerIds: [...state.unmutedStreamerIds, streamerId],
    globalMuted: false,
  };
}
