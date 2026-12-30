export type FailureKind = 'error' | 'eof' | 'stall';

export const STALL_TIMEOUT_MS = 12_000;
export const INITIAL_LOAD_TIMEOUT_MS = 18_000;
export const FRESH_URL_MAX_AGE_MS = 5 * 60_000;
export const MAX_UNEXPECTED_PAUSE_RETRIES = 2;

export interface WatchdogInput {
  userPaused: boolean;
  videoPaused: boolean;
  ended: boolean;
  hasPlayedOnce: boolean;
  now: number;
  startedAt: number;
  lastAdvanceAt: number;
  unexpectedPauseCount: number;
}

export type WatchdogAction =
  | { action: 'ok' }
  | { action: 'resume_play'; reason: string }
  | { action: 'reconnect'; kind: 'eof' | 'stall'; reason: string };

/**
 * 计算重连退避延迟：1s -> 2s -> 4s -> 8s -> 15s 上限
 */
export function computeReconnectDelayMs(attempt: number): number {
  const safeAttempt = Math.max(0, Math.floor(attempt));
  return Math.min(15_000, 1000 * Math.pow(2, safeAttempt));
}

/**
 * 评估播放器当前健康状态：严格区分用户主动暂停与平台/浏览器意外暂停、EOF 与卡死
 */
export function evaluatePlaybackWatchdog(state: WatchdogInput): WatchdogAction {
  if (state.userPaused) {
    return { action: 'ok' };
  }
  if (state.ended) {
    return {
      action: 'reconnect',
      kind: 'eof',
      reason: '直播流已结束，正在重连',
    };
  }
  if (state.videoPaused) {
    if (state.unexpectedPauseCount < MAX_UNEXPECTED_PAUSE_RETRIES) {
      return {
        action: 'resume_play',
        reason: '检测到播放器意外暂停，正在恢复',
      };
    }
    return {
      action: 'reconnect',
      kind: 'stall',
      reason: '播放器持续意外暂停，正在重连',
    };
  }
  if (state.hasPlayedOnce && state.now - state.lastAdvanceAt >= STALL_TIMEOUT_MS) {
    return {
      action: 'reconnect',
      kind: 'stall',
      reason: '画面停滞超时，正在重连',
    };
  }
  if (!state.hasPlayedOnce && state.now - state.startedAt >= INITIAL_LOAD_TIMEOUT_MS) {
    return {
      action: 'reconnect',
      kind: 'stall',
      reason: '拉流超时，正在重连',
    };
  }
  return { action: 'ok' };
}

/**
 * 判断断流时是否应直接向后端强制重新签名拉取新流地址，而不是仅切同批次的旧线路
 */
export function shouldRefetchFreshStream(params: {
  kind: FailureKind;
  lineIdx: number;
  totalLines: number;
  streamAgeMs: number;
}): boolean {
  if (params.streamAgeMs >= FRESH_URL_MAX_AGE_MS) {
    return true;
  }
  if (params.kind === 'eof' && params.streamAgeMs >= 60_000) {
    return true;
  }
  if (params.lineIdx + 1 >= params.totalLines) {
    return true;
  }
  return false;
}
