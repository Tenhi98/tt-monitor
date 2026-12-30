import React, { useState } from 'react';
import {
  AudioLines,
  Bookmark,
  Grid,
  Headphones,
  Maximize,
  MessageSquare,
  Minus,
  Move,
  PanelLeft,
  Settings,
  ShieldCheck,
  Square,
  Trash2,
  Volume2,
  VolumeX,
  X,
} from 'lucide-react';
import type { GridPreset } from '../../shared/types';
import { useAppStore } from '../store/useAppStore';

const GRID_OPTIONS: Array<{ id: GridPreset; label: string }> = [
  { id: 'auto', label: '自动' },
  { id: '1', label: '1' },
  { id: '2', label: '2' },
  { id: '1+2', label: '1+2' },
  { id: '2x2', label: '2×2' },
  { id: '1+3', label: '1+3' },
  { id: '2x3', label: '2×3' },
  { id: '3x3', label: '3×3' },
];

export const TitleBar: React.FC = () => {
  const sidebarOpen = useAppStore((s) => s.sidebarOpen);
  const layoutMode = useAppStore((s) => s.layoutMode);
  const gridPreset = useAppStore((s) => s.gridPreset);
  const globalMuted = useAppStore((s) => s.globalMuted);
  const volume = useAppStore((s) => s.volume);
  const audioMode = useAppStore((s) => s.audioMode);
  const unmutedStreamerIds = useAppStore((s) => s.unmutedStreamerIds);
  const settings = useAppStore((s) => s.settings);
  const layoutPresets = useAppStore((s) => s.layoutPresets);
  const watchedIds = useAppStore((s) => s.watchedIds);

  const setSidebarOpen = useAppStore((s) => s.setSidebarOpen);
  const setLayoutMode = useAppStore((s) => s.setLayoutMode);
  const setGridPreset = useAppStore((s) => s.setGridPreset);
  const setAudioMode = useAppStore((s) => s.setAudioMode);
  const setGlobalMuted = useAppStore((s) => s.setGlobalMuted);
  const setVolume = useAppStore((s) => s.setVolume);
  const updateSettings = useAppStore((s) => s.updateSettings);
  const toggleCinemaMode = useAppStore((s) => s.toggleCinemaMode);
  const setSettingsModalOpen = useAppStore((s) => s.setSettingsModalOpen);
  const savePreset = useAppStore((s) => s.savePreset);
  const applyPreset = useAppStore((s) => s.applyPreset);
  const deletePreset = useAppStore((s) => s.deletePreset);
  const clearStage = useAppStore((s) => s.clearStage);

  const [presetMenuOpen, setPresetMenuOpen] = useState(false);
  const [presetName, setPresetName] = useState('');

  const isMacElectron = window.electronAPI?.isElectron && window.electronAPI.platform === 'darwin';
  const isWinElectron = window.electronAPI?.isElectron && window.electronAPI.platform !== 'darwin';
  const activeMixCount = unmutedStreamerIds.filter((id) => watchedIds.includes(id)).length;

  const handleSavePreset = async () => {
    const trimmed = presetName.trim();
    if (!trimmed) return;
    await savePreset(trimmed);
    setPresetName('');
  };

  return (
    <header
      className={`drag-region relative z-30 flex h-11 shrink-0 items-center justify-between border-b border-white/[0.07] bg-[#0F1218] px-3 ${
        isMacElectron ? 'pl-[78px]' : ''
      }`}
    >
      {/* 左侧：品牌 & 侧栏开关 */}
      <div className="no-drag flex items-center gap-2.5">
        <button
          onClick={() => setSidebarOpen(!sidebarOpen)}
          title="展开/收起侧栏 (B)"
          className={`rounded-md p-1.5 transition ${
            sidebarOpen ? 'bg-white/10 text-white' : 'text-zinc-400 hover:bg-white/10 hover:text-white'
          }`}
        >
          <PanelLeft className="h-4 w-4" />
        </button>

        <div className="flex items-center gap-2">
          <img
            src="./favicon.png"
            alt="老头监控器"
            className="h-5 w-5 rounded-[5px] object-cover shadow-sm"
            draggable={false}
          />
          <span className="text-xs font-bold tracking-wide text-zinc-100">老头监控器</span>
          {settings.adBlockEnabled && (
            <span
              title="已启用无广告拦截与直链纯净播放"
              className="hidden sm:inline-flex items-center gap-1 rounded-full bg-emerald-500/12 px-2 py-0.5 text-[10px] font-medium text-emerald-400"
            >
              <ShieldCheck className="h-3 w-3" /> 0广告
            </span>
          )}
        </div>
      </div>

      {/* 中间：双模式切换 & 宫格预设 */}
      <div className="no-drag flex items-center gap-2">
        <div className="flex items-center rounded-md border border-white/[0.08] bg-[#0B0D11] p-0.5">
          <button
            onClick={() => setLayoutMode('grid')}
            className={`flex items-center gap-1 rounded px-2 py-1 text-[11px] font-medium transition ${
              layoutMode === 'grid' ? 'bg-white/15 text-white' : 'text-zinc-400 hover:text-zinc-200'
            }`}
          >
            <Grid className="h-3 w-3" /> 宫格
          </button>
          <button
            onClick={() => setLayoutMode('free')}
            className={`flex items-center gap-1 rounded px-2 py-1 text-[11px] font-medium transition ${
              layoutMode === 'free' ? 'bg-white/15 text-white' : 'text-zinc-400 hover:text-zinc-200'
            }`}
          >
            <Move className="h-3 w-3" /> 自由画布
          </button>
        </div>

        {layoutMode === 'grid' && (
          <div className="hidden md:flex items-center gap-0.5 rounded-md border border-white/[0.08] bg-[#0B0D11] p-0.5">
            {GRID_OPTIONS.map((opt) => (
              <button
                key={opt.id}
                onClick={() => setGridPreset(opt.id)}
                className={`rounded px-2 py-1 text-[11px] font-medium transition ${
                  gridPreset === opt.id ? 'bg-sky-500/25 text-sky-300' : 'text-zinc-400 hover:text-zinc-200'
                }`}
              >
                {opt.label}
              </button>
            ))}
          </div>
        )}

        {/* 布局预设菜单 */}
        <div className="relative">
          <button
            onClick={() => setPresetMenuOpen((v) => !v)}
            className="flex items-center gap-1 rounded-md border border-white/[0.08] bg-[#0B0D11] px-2 py-1 text-[11px] text-zinc-300 hover:bg-white/10 transition"
          >
            <Bookmark className="h-3 w-3 text-sky-400" />
            <span className="hidden sm:inline">预设</span>
          </button>
          {presetMenuOpen && (
            <div
              className="absolute right-0 top-9 z-50 w-60 rounded-lg border border-white/10 bg-[#141821] p-2.5 shadow-2xl"
              onMouseLeave={() => setPresetMenuOpen(false)}
            >
              <div className="mb-2 text-[11px] font-semibold text-zinc-300">保存当前布局预设</div>
              <div className="flex gap-1.5">
                <input
                  value={presetName}
                  onChange={(e) => setPresetName(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') void handleSavePreset();
                  }}
                  placeholder="如：晚间四开"
                  className="flex-1 rounded border border-white/10 bg-[#0B0D11] px-2 py-1 text-xs text-white focus:border-sky-500/60 focus:outline-none"
                />
                <button
                  onClick={() => void handleSavePreset()}
                  disabled={watchedIds.length === 0 || !presetName.trim()}
                  className="rounded bg-sky-500 px-2.5 py-1 text-xs font-medium text-white hover:bg-sky-400 disabled:opacity-40"
                >
                  存
                </button>
              </div>
              <div className="mt-2.5 max-h-48 space-y-1 overflow-y-auto border-t border-white/10 pt-2">
                {layoutPresets.length === 0 ? (
                  <div className="py-2 text-center text-[11px] text-zinc-500">暂无预设</div>
                ) : (
                  layoutPresets.map((p) => (
                    <div
                      key={p.id}
                      className="flex items-center justify-between rounded px-2 py-1.5 hover:bg-white/10"
                    >
                      <button
                        onClick={() => {
                          applyPreset(p);
                          setPresetMenuOpen(false);
                        }}
                        className="flex-1 truncate text-left text-xs text-zinc-200"
                      >
                        {p.name}
                        <span className="ml-1.5 text-[10px] text-zinc-500">
                          ({p.mode === 'free' ? '画布' : p.gridPreset} · {p.streamerIds.length}路)
                        </span>
                      </button>
                      <button
                        onClick={() => void deletePreset(p.id)}
                        className="p-1 text-zinc-500 hover:text-rose-400"
                      >
                        <Trash2 className="h-3 w-3" />
                      </button>
                    </div>
                  ))
                )}
              </div>
              {watchedIds.length > 0 && (
                <button
                  onClick={() => {
                    clearStage();
                    setPresetMenuOpen(false);
                  }}
                  className="mt-2 w-full rounded border border-white/10 py-1 text-[11px] text-zinc-400 hover:bg-rose-500/15 hover:text-rose-300 transition"
                >
                  清空当前舞台
                </button>
              )}
            </div>
          )}
        </div>
      </div>

      {/* 右侧：音频模式切换、音量、弹幕、影院、设置 */}
      <div className="no-drag flex items-center gap-1.5">
        <div className="flex items-center rounded-md border border-white/[0.08] bg-[#0B0D11] p-0.5 mr-0.5">
          <button
            onClick={() => setAudioMode('solo')}
            title="独奏模式：同时仅播放一路声音，切换时自动静音其他直播间"
            className={`flex items-center gap-1 rounded px-2 py-1 text-[11px] font-medium transition ${
              audioMode === 'solo'
                ? 'bg-sky-500/25 text-sky-300'
                : 'text-zinc-400 hover:text-zinc-200'
            }`}
          >
            <Headphones className="h-3 w-3" />
            <span>独奏</span>
          </button>
          <button
            onClick={() => setAudioMode('mix')}
            title="多路混音（解禁独奏）：允许同时开启多个直播间的声音并独立调节音量"
            className={`flex items-center gap-1 rounded px-2 py-1 text-[11px] font-medium transition ${
              audioMode === 'mix'
                ? 'bg-emerald-500/25 text-emerald-300'
                : 'text-zinc-400 hover:text-zinc-200'
            }`}
          >
            <AudioLines className="h-3 w-3" />
            <span>多路混音</span>
            {audioMode === 'mix' && !globalMuted && activeMixCount > 0 && (
              <span className="rounded-full bg-emerald-500/30 px-1.5 py-[1px] text-[9px] font-bold leading-none text-emerald-200 tabular-nums">
                {activeMixCount}
              </span>
            )}
          </button>
        </div>

        <div className="hidden lg:flex items-center gap-1.5 mr-1">
          <button
            onClick={() => setGlobalMuted(!globalMuted)}
            title="全局静音切换 (M)"
            className={`rounded-md p-1.5 transition ${
              globalMuted ? 'text-rose-400 bg-rose-500/15' : 'text-zinc-300 hover:bg-white/10'
            }`}
          >
            {globalMuted ? <VolumeX className="h-4 w-4" /> : <Volume2 className="h-4 w-4" />}
          </button>
          <input
            type="range"
            min={0}
            max={1}
            step={0.05}
            value={globalMuted ? 0 : volume}
            onChange={(e) => setVolume(Number(e.target.value))}
            className="w-16 accent-sky-400 cursor-pointer"
          />
        </div>

        <button
          onClick={() => void updateSettings({ danmakuEnabled: !settings.danmakuEnabled })}
          title="全局弹幕开关 (D)"
          className={`rounded-md p-1.5 transition ${
            settings.danmakuEnabled
              ? 'bg-emerald-500/15 text-emerald-400'
              : 'text-zinc-400 hover:bg-white/10 hover:text-white'
          }`}
        >
          <MessageSquare className="h-4 w-4" />
        </button>

        <button
          onClick={toggleCinemaMode}
          title="影院全屏模式 (F)"
          className="rounded-md p-1.5 text-zinc-400 hover:bg-white/10 hover:text-white transition"
        >
          <Maximize className="h-4 w-4" />
        </button>

        <button
          onClick={() => setSettingsModalOpen(true)}
          title="设置与导入导出"
          className="rounded-md p-1.5 text-zinc-400 hover:bg-white/10 hover:text-white transition"
        >
          <Settings className="h-4 w-4" />
        </button>

        {isWinElectron && (
          <div className="ml-1 flex items-center border-l border-white/10 pl-1.5">
            <button
              onClick={() => void window.electronAPI?.windowMinimize()}
              className="rounded p-1.5 text-zinc-400 hover:bg-white/10 hover:text-white"
            >
              <Minus className="h-3.5 w-3.5" />
            </button>
            <button
              onClick={() => void window.electronAPI?.windowToggleMaximize()}
              className="rounded p-1.5 text-zinc-400 hover:bg-white/10 hover:text-white"
            >
              <Square className="h-3 w-3" />
            </button>
            <button
              onClick={() => void window.electronAPI?.windowClose()}
              className="rounded p-1.5 text-zinc-400 hover:bg-rose-500 hover:text-white"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          </div>
        )}
      </div>
    </header>
  );
};
