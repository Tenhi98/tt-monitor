import type { Streamer } from '../shared/types';
import { fetchPlatformStatus } from './extractors';
import type { ConfigStore } from './store';
import type { RealtimeHub } from './danmaku/manager';

export class LivePoller {
  private store: ConfigStore;
  private hub: RealtimeHub;
  private timer: NodeJS.Timeout | null = null;
  private running = false;
  private stopped = false;

  constructor(store: ConfigStore, hub: RealtimeHub) {
    this.store = store;
    this.hub = hub;
  }

  start(): void {
    this.stopped = false;
    this.scheduleNext(1500);
  }

  stop(): void {
    this.stopped = true;
    if (this.timer) {
      clearTimeout(this.timer);
      this.timer = null;
    }
  }

  private scheduleNext(delayMs?: number): void {
    if (this.stopped) return;
    if (this.timer) clearTimeout(this.timer);
    const intervalSec = Math.max(20, Math.min(300, this.store.getSettings().pollIntervalSec || 45));
    this.timer = setTimeout(async () => {
      if (this.stopped) return;
      await this.pollAll();
      if (!this.stopped) {
        this.scheduleNext();
      }
    }, delayMs ?? intervalSec * 1000);
  }

  async refreshOne(streamerId: string): Promise<Streamer | null> {
    const target = this.store.getStreamerById(streamerId);
    if (!target) return null;
    const settings = this.store.getSettings();
    const wasLive = target.isLive;

    try {
      const status = await fetchPlatformStatus(target.platform, target.roomId, settings);
      let updated: Streamer | null = null;
      this.store.update((draft) => {
        const s = draft.streamers.find((item) => item.id === streamerId);
        if (!s) return;
        s.realRoomId = status.realRoomId || s.realRoomId;
        s.name = status.name || s.name;
        s.avatar = status.avatar || s.avatar;
        s.cover = status.cover || s.cover;
        s.title = status.title ?? s.title;
        s.areaName = status.areaName ?? s.areaName;
        s.isLive = status.isLive;
        s.isReplay = status.isReplay;
        s.liveVideoId = status.liveVideoId;
        s.viewers = status.viewers;
        s.url = status.url || s.url;
        s.lastCheckedAt = Date.now();
        s.lastError = undefined;
        if (status.isLive) s.lastLiveAt = Date.now();
        updated = structuredClone(s);
      });

      if (updated) {
        const u = updated as Streamer;
        this.hub.broadcast({ type: 'status_batch', streamers: [u] });
        if (!wasLive && u.isLive && u.notifyOnLive !== false) {
          this.hub.broadcast({ type: 'streamer_live', streamer: u });
        }
      }
      return updated;
    } catch (err: any) {
      let updated: Streamer | null = null;
      this.store.update((draft) => {
        const s = draft.streamers.find((item) => item.id === streamerId);
        if (!s) return;
        s.lastCheckedAt = Date.now();
        s.lastError = err?.message || '状态获取失败';
        updated = structuredClone(s);
      });
      if (updated) {
        this.hub.broadcast({ type: 'status_batch', streamers: [updated as Streamer] });
      }
      return updated;
    }
  }

  async pollAll(): Promise<Streamer[]> {
    if (this.running) return this.store.getStreamers();
    this.running = true;
    try {
      const list = this.store.getStreamers();
      if (list.length === 0) return [];

      // 控制并发为 4，避免短时间触发平台限流
      const concurrency = 4;
      const results: Streamer[] = [];
      let index = 0;

      const worker = async () => {
        while (index < list.length) {
          const current = list[index++];
          const updated = await this.refreshOne(current.id);
          if (updated) results.push(updated);
        }
      };

      await Promise.all(Array.from({ length: Math.min(concurrency, list.length) }, () => worker()));
      return results;
    } finally {
      this.running = false;
    }
  }
}
