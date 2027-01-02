import React, { useEffect, useMemo, useState } from 'react';
import { Minimize2, Plus, ShieldCheck, Tv } from 'lucide-react';
import { useAppStore } from './store/useAppStore';
import { TitleBar } from './components/TitleBar';
import { Sidebar } from './components/Sidebar';
import { StageGrid } from './components/StageGrid';
import { StageFreeCanvas } from './components/StageFreeCanvas';
import { AddStreamerModal } from './components/AddStreamerModal';
import { GroupManagerModal } from './components/GroupManagerModal';
import { SettingsModal } from './components/SettingsModal';

export default function App() {
  const init = useAppStore((s) => s.init);
  const streamers = useAppStore((s) => s.streamers);
  const watchedIds = useAppStore((s) => s.watchedIds);
  const layoutMode = useAppStore((s) => s.layoutMode);
  const gridPreset = useAppStore((s) => s.gridPreset);
  const sidebarOpen = useAppStore((s) => s.sidebarOpen);
  const cinemaMode = useAppStore((s) => s.cinemaMode);
  const osFullscreen = useAppStore((s) => s.osFullscreen);
  const toasts = useAppStore((s) => s.toasts);
  const settings = useAppStore((s) => s.settings);

  const setSidebarOpen = useAppStore((s) => s.setSidebarOpen);
  const setOsFullscreen = useAppStore((s) => s.setOsFullscreen);
  const toggleCinemaMode = useAppStore((s) => s.toggleCinemaMode);
  const toggleSoloAudio = useAppStore((s) => s.toggleSoloAudio);
  const setGlobalMuted = useAppStore((s) => s.setGlobalMuted);
  const updateSettings = useAppStore((s) => s.updateSettings);
  const setAddModalOpen = useAppStore((s) => s.setAddModalOpen);
  const addStreamer = useAppStore((s) => s.addStreamer);
  const watchAllLive = useAppStore((s) => s.watchAllLive);
  const watchStreamer = useAppStore((s) => s.watchStreamer);
  const toast = useAppStore((s) => s.toast);

  const [quickUrl, setQuickUrl] = useState('');
  const [quickAdding, setQuickAdding] = useState(false);

  useEffect(() => {
    void init();
  }, [init]);

  // 同步文档级原生全屏状态变化（Esc / F11 / 显示器全屏）
  useEffect(() => {
    const onFsChange = () => {
      const active = Boolean(document.fullscreenElement);
      if (active) {
        setOsFullscreen(true);
      } else if (useAppStore.getState().osFullscreen) {
        setOsFullscreen(false);
      }
    };
    document.addEventListener('fullscreenchange', onFsChange);
    return () => document.removeEventListener('fullscreenchange', onFsChange);
  }, [setOsFullscreen]);

  const watchedStreamers = useMemo(() => {
    const map = new Map(streamers.map((s) => [s.id, s]));
    return watchedIds.map((id) => map.get(id)).filter((s): s is NonNullable<typeof s> => Boolean(s));
  }, [streamers, watchedIds]);

  // 全局快捷键：1-9 独奏、M 静音、B 侧栏、D 弹幕、F 影院全屏
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      if (target && ['INPUT', 'TEXTAREA', 'SELECT'].includes(target.tagName)) return;
      if (e.metaKey || e.ctrlKey || e.altKey) return;

      if (e.key >= '1' && e.key <= '9') {
        const idx = Number(e.key) - 1;
        const st = useAppStore.getState();
        const sid = st.watchedIds[idx];
        if (sid) st.toggleSoloAudio(sid);
      } else if (e.key === 'm' || e.key === 'M') {
        const st = useAppStore.getState();
        setGlobalMuted(!st.globalMuted);
      } else if (e.key === 'b' || e.key === 'B') {
        setSidebarOpen(!useAppStore.getState().sidebarOpen);
      } else if (e.key === 'd' || e.key === 'D') {
        const cur = useAppStore.getState().settings.danmakuEnabled;
        void updateSettings({ danmakuEnabled: !cur });
      } else if (e.key === 'f' || e.key === 'F') {
        toggleCinemaMode();
      } else if (e.key === 'Escape' && useAppStore.getState().cinemaMode) {
        toggleCinemaMode();
      }
    };

    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);

  const handleQuickAdd = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!quickUrl.trim()) return;
    setQuickAdding(true);
    try {
      await addStreamer({ url: quickUrl.trim(), groupId: 'default' });
      setQuickUrl('');
    } catch (err: any) {
      toast(err?.message || '添加失败', 'error');
    } finally {
      setQuickAdding(false);
    }
  };

  const liveCount = streamers.filter((s) => s.isLive).length;

  return (
    <div className="flex h-screen w-screen flex-col overflow-hidden bg-[#0B0D11] text-zinc-100">
      {!cinemaMode && !osFullscreen && <TitleBar />}

      <div className="relative flex min-h-0 flex-1 overflow-hidden">
        {!cinemaMode && sidebarOpen && <Sidebar />}

        <main
          className="relative flex-1 min-w-0 min-h-0 bg-[#0B0D11]"
          onDragOver={(e) => e.preventDefault()}
          onDrop={(e) => {
            if (watchedStreamers.length === 0) {
              e.preventDefault();
              const sid = e.dataTransfer.getData('application/x-laotou-streamer');
              if (sid) watchStreamer(sid);
            }
          }}
        >
          {watchedStreamers.length > 0 ? (
            layoutMode === 'free' ? (
              <StageFreeCanvas watchedStreamers={watchedStreamers} />
            ) : (
              <StageGrid watchedStreamers={watchedStreamers} gridPreset={gridPreset} />
            )
          ) : (
            /* 暗黑影院空状态引导页 */
            <div className="flex h-full w-full flex-col items-center justify-center p-8 text-center">
              <div className="max-w-lg w-full space-y-6">
                <div className="mx-auto flex h-14 w-14 items-center justify-center rounded-2xl border border-white/10 bg-[#141821] shadow-xl">
                  <Tv className="h-7 w-7 text-sky-400" />
                </div>
                <div className="space-y-2">
                  <h1 className="text-xl font-bold tracking-tight text-white">老头监控器</h1>
                  <p className="text-xs leading-relaxed text-zinc-400">
                    无广告多画面直播监控 · 支持油管 / 斗鱼 / 虎牙 / B站
                    <br />
                    智能宫格 + 自由画布双模式 · 一键独奏切音 · 纯净实时弹幕
                  </p>
                </div>

                <form onSubmit={handleQuickAdd} className="flex gap-2">
                  <input
                    value={quickUrl}
                    onChange={(e) => setQuickUrl(e.target.value)}
                    placeholder="粘贴 B站 / 斗鱼 / 虎牙 / 油管 直播间或频道链接…"
                    className="flex-1 rounded-xl border border-white/10 bg-[#12151C] px-4 py-3 text-xs text-white placeholder:text-zinc-500 focus:border-sky-500/70 focus:outline-none"
                  />
                  <button
                    type="submit"
                    disabled={quickAdding || !quickUrl.trim()}
                    className="flex shrink-0 items-center gap-1.5 rounded-xl bg-sky-500 px-5 py-3 text-xs font-semibold text-white hover:bg-sky-400 disabled:opacity-40 transition"
                  >
                    <Plus className="h-4 w-4" /> 添加
                  </button>
                </form>

                <div className="flex flex-wrap items-center justify-center gap-2 text-[11px] text-zinc-500">
                  <span className="rounded-full border border-white/[0.08] bg-white/[0.03] px-2.5 py-1">
                    B站: <code className="text-zinc-300">live.bilibili.com/房号</code>
                  </span>
                  <span className="rounded-full border border-white/[0.08] bg-white/[0.03] px-2.5 py-1">
                    斗鱼: <code className="text-zinc-300">douyu.com/房号</code>
                  </span>
                  <span className="rounded-full border border-white/[0.08] bg-white/[0.03] px-2.5 py-1">
                    虎牙: <code className="text-zinc-300">huya.com/房号</code>
                  </span>
                  <span className="rounded-full border border-white/[0.08] bg-white/[0.03] px-2.5 py-1">
                    油管: <code className="text-zinc-300">@频道名</code>
                  </span>
                </div>

                {streamers.length > 0 && (
                  <div className="flex items-center justify-center gap-3 pt-2">
                    <button
                      onClick={() => watchAllLive('all')}
                      className="rounded-lg bg-emerald-500/20 px-4 py-2 text-xs font-medium text-emerald-300 hover:bg-emerald-500/30 transition"
                    >
                      一键打开当前开播 ({liveCount})
                    </button>
                    <button
                      onClick={() => setAddModalOpen(true)}
                      className="rounded-lg border border-white/10 px-4 py-2 text-xs text-zinc-300 hover:bg-white/10 transition"
                    >
                      完整添加弹窗
                    </button>
                  </div>
                )}

                {settings.adBlockEnabled && (
                  <div className="inline-flex items-center gap-1.5 text-[11px] text-emerald-400/80">
                    <ShieldCheck className="h-3.5 w-3.5" /> 直链流原生零广告 · 已开启油管广告请求拦截
                  </div>
                )}
              </div>
            </div>
          )}

          {/* 影院全屏模式退出浮标 */}
          {cinemaMode && (
            <button
              onClick={toggleCinemaMode}
              title="退出影院全屏 (Esc / F)"
              className="absolute right-3 top-3 z-[75] flex items-center gap-1.5 rounded-full border border-white/15 bg-black/75 px-3 py-1.5 text-xs text-zinc-200 opacity-30 hover:opacity-100 transition backdrop-blur"
            >
              <Minimize2 className="h-3.5 w-3.5" /> 退出影院
            </button>
          )}
        </main>
      </div>

      {/* 全局 Toast 提示 */}
      <div className="pointer-events-none fixed bottom-4 right-4 z-[100] flex flex-col items-end gap-2">
        {toasts.map((t) => (
          <div
            key={t.id}
            className={`rounded-lg border px-3.5 py-2 text-xs shadow-xl backdrop-blur ${
              t.kind === 'error'
                ? 'border-rose-500/40 bg-rose-950/90 text-rose-200'
                : t.kind === 'success'
                  ? 'border-emerald-500/40 bg-emerald-950/90 text-emerald-200'
                  : 'border-white/15 bg-[#141821]/95 text-zinc-200'
            }`}
          >
            {t.text}
          </div>
        ))}
      </div>

      <AddStreamerModal />
      <GroupManagerModal />
      <SettingsModal />
    </div>
  );
}
