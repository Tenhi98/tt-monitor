import React, { useMemo, useState } from 'react';
import {
  ExternalLink,
  FolderPlus,
  LayoutGrid,
  Pencil,
  Pin,
  Play,
  Plus,
  RefreshCw,
  Search,
  Trash2,
  Tv,
  X,
} from 'lucide-react';
import { PLATFORM_META, type Platform, type Streamer } from '../../shared/types';
import { openExternalUrl, proxiedImageUrl } from '../api/client';
import { useAppStore } from '../store/useAppStore';
import { PlatformIcon } from './PlatformIcon';

const PLATFORM_RAIL_ITEMS: Array<{ id: Platform; shortText: string; heading: string }> = [
  { id: 'douyu', shortText: '斗鱼', heading: '斗鱼主播' },
  { id: 'bilibili', shortText: 'B站', heading: 'B站主播' },
  { id: 'huya', shortText: '虎牙', heading: '虎牙主播' },
  { id: 'youtube', shortText: '油管', heading: '油管频道' },
];

function formatViewers(v?: number): string {
  if (!v || v <= 0) return '';
  if (v >= 10000) return `${(v / 10000).toFixed(1)}万`;
  return String(v);
}

export const Sidebar: React.FC = () => {
  const groups = useAppStore((s) => s.groups);
  const streamers = useAppStore((s) => s.streamers);
  const watchedIds = useAppStore((s) => s.watchedIds);
  const audioMode = useAppStore((s) => s.audioMode);
  const webFullscreenId = useAppStore((s) => s.webFullscreenId);
  const osFullscreen = useAppStore((s) => s.osFullscreen);
  const setWebFullscreenId = useAppStore((s) => s.setWebFullscreenId);
  const switchFullscreenStreamer = useAppStore((s) => s.switchFullscreenStreamer);
  const selectedPlatform = useAppStore((s) => s.selectedPlatform);
  const selectedGroupId = useAppStore((s) => s.selectedGroupId);
  const searchQuery = useAppStore((s) => s.searchQuery);
  const refreshingAll = useAppStore((s) => s.refreshingAll);

  const setSelectedPlatform = useAppStore((s) => s.setSelectedPlatform);
  const setSelectedGroupId = useAppStore((s) => s.setSelectedGroupId);
  const setSearchQuery = useAppStore((s) => s.setSearchQuery);
  const setAddModalOpen = useAppStore((s) => s.setAddModalOpen);
  const setEditingStreamer = useAppStore((s) => s.setEditingStreamer);
  const watchStreamer = useAppStore((s) => s.watchStreamer);
  const unwatchStreamer = useAppStore((s) => s.unwatchStreamer);
  const watchAllLive = useAppStore((s) => s.watchAllLive);
  const refreshAll = useAppStore((s) => s.refreshAll);
  const updateStreamer = useAppStore((s) => s.updateStreamer);
  const deleteStreamer = useAppStore((s) => s.deleteStreamer);
  const addGroup = useAppStore((s) => s.addGroup);
  const deleteGroup = useAppStore((s) => s.deleteGroup);

  const [addingGroup, setAddingGroup] = useState(false);
  const [groupDraft, setGroupDraft] = useState('');

  // 按平台统计开播数与总数
  const platformStats = useMemo(() => {
    const stats: Record<'all' | Platform, { live: number; total: number }> = {
      all: { live: 0, total: 0 },
      douyu: { live: 0, total: 0 },
      bilibili: { live: 0, total: 0 },
      huya: { live: 0, total: 0 },
      youtube: { live: 0, total: 0 },
    };
    for (const s of streamers) {
      stats.all.total += 1;
      stats[s.platform].total += 1;
      if (s.isLive) {
        stats.all.live += 1;
        stats[s.platform].live += 1;
      }
    }
    return stats;
  }, [streamers]);

  const currentStat = platformStats[selectedPlatform];
  const currentHeading =
    selectedPlatform === 'all'
      ? '老头名单'
      : PLATFORM_RAIL_ITEMS.find((item) => item.id === selectedPlatform)?.heading || '老头名单';
  const currentPlatformLabel =
    selectedPlatform === 'all' ? '' : PLATFORM_META[selectedPlatform].label;

  const filtered = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return streamers
      .filter((s) => selectedPlatform === 'all' || s.platform === selectedPlatform)
      .filter((s) => selectedGroupId === 'all' || s.groupId === selectedGroupId)
      .filter((s) => {
        if (!q) return true;
        return (
          (s.alias || '').toLowerCase().includes(q) ||
          s.name.toLowerCase().includes(q) ||
          (s.title || '').toLowerCase().includes(q) ||
          s.roomId.toLowerCase().includes(q)
        );
      })
      .sort((a, b) => {
        if (Boolean(a.pinned) !== Boolean(b.pinned)) return a.pinned ? -1 : 1;
        if (a.isLive !== b.isLive) return a.isLive ? -1 : 1;
        return (b.viewers || 0) - (a.viewers || 0);
      });
  }, [streamers, selectedPlatform, selectedGroupId, searchQuery]);

  const handleToggleWatch = (s: Streamer) => {
    if (webFullscreenId) {
      if (webFullscreenId === s.id) {
        if (!osFullscreen) setWebFullscreenId(null);
        return;
      }
      switchFullscreenStreamer(s.id);
      return;
    }
    if (watchedIds.includes(s.id)) unwatchStreamer(s.id);
    else watchStreamer(s.id);
  };

  const handleCreateGroup = async () => {
    const name = groupDraft.trim();
    if (!name) return;
    await addGroup(name);
    setGroupDraft('');
    setAddingGroup(false);
  };

  return (
    <aside className="relative z-20 flex h-full w-[322px] shrink-0 border-r border-white/[0.07] bg-[#12151C]">
      {/* 最左侧：斗鱼 / B站 / 虎牙 / 油管 平台快捷导航竖轨 */}
      <nav
        aria-label="平台筛选"
        className="flex w-[52px] shrink-0 flex-col items-center gap-1.5 border-r border-white/[0.06] bg-[#0D1016] py-2.5 px-1"
      >
        {/* 全部 */}
        <button
          onClick={() => setSelectedPlatform('all')}
          title={`全部平台：${platformStats.all.live}/${platformStats.all.total} 直播中`}
          className={`relative flex w-10 flex-col items-center justify-center gap-0.5 rounded-lg py-1.5 transition ${
            selectedPlatform === 'all'
              ? 'bg-sky-500/20 text-sky-300'
              : 'text-zinc-400 hover:bg-white/[0.06] hover:text-zinc-200'
          }`}
        >
          {selectedPlatform === 'all' && (
            <span className="absolute -left-1 top-1/2 h-5 w-[3px] -translate-y-1/2 rounded-r-full bg-sky-400" />
          )}
          <LayoutGrid className="h-4 w-4" />
          <span className="text-[9px] font-medium leading-tight">全部</span>
          {platformStats.all.live > 0 && (
            <span className="absolute -right-0.5 -top-0.5 flex h-3.5 min-w-[14px] items-center justify-center rounded-full bg-emerald-500 px-1 text-[8px] font-bold text-black tabular-nums shadow">
              {platformStats.all.live}
            </span>
          )}
        </button>

        <div className="my-0.5 h-px w-6 bg-white/[0.08]" />

        {/* 四大平台 */}
        {PLATFORM_RAIL_ITEMS.map((item) => {
          const meta = PLATFORM_META[item.id];
          const stat = platformStats[item.id];
          const active = selectedPlatform === item.id;
          return (
            <button
              key={item.id}
              onClick={() => setSelectedPlatform(item.id)}
              title={`${meta.label}：${stat.live}/${stat.total} 直播中`}
              style={active ? { backgroundColor: `${meta.color}24`, color: meta.color } : undefined}
              className={`relative flex w-10 flex-col items-center justify-center gap-1 rounded-lg py-2 transition ${
                active
                  ? ''
                  : 'text-zinc-400 hover:bg-white/[0.06] hover:text-zinc-200'
              }`}
            >
              {active && (
                <span
                  className="absolute -left-1 top-1/2 h-5 w-[3px] -translate-y-1/2 rounded-r-full"
                  style={{ backgroundColor: meta.color }}
                />
              )}
              <div
                className="transition-transform group-hover:scale-105"
                style={{
                  opacity: active ? 1 : stat.live > 0 ? 0.95 : 0.72,
                  filter: active || stat.live > 0 ? `drop-shadow(0 0 6px ${meta.color}66)` : undefined,
                }}
              >
                <PlatformIcon platform={item.id} className="h-6 w-6" />
              </div>
              <span className="text-[10px] font-semibold leading-none">{item.shortText}</span>
              {stat.live > 0 ? (
                <span className="absolute -right-0.5 -top-0.5 flex h-3.5 min-w-[14px] items-center justify-center rounded-full bg-emerald-500 px-1 text-[8px] font-bold text-black tabular-nums shadow">
                  {stat.live}
                </span>
              ) : stat.total > 0 ? (
                <span className="text-[8px] leading-none text-zinc-600 tabular-nums">
                  {stat.total}
                </span>
              ) : null}
            </button>
          );
        })}
      </nav>

      {/* 右侧：主播名单主面板 */}
      <div className="flex min-w-0 flex-1 flex-col">
        {/* 顶部操作与搜索 */}
        <div className="space-y-2.5 border-b border-white/[0.06] p-3">
          <div className="flex items-center justify-between">
            <div className="flex items-center gap-2 min-w-0">
              <span className="text-xs font-semibold text-zinc-200 truncate">{currentHeading}</span>
              <span className="shrink-0 rounded-full bg-emerald-500/15 px-1.5 py-0.5 text-[10px] font-medium text-emerald-400 tabular-nums">
                {currentStat.live}/{currentStat.total} 直播中
              </span>
            </div>
            <div className="flex shrink-0 items-center gap-1">
              <button
                onClick={() => void refreshAll()}
                disabled={refreshingAll}
                title="刷新全部开播状态"
                className="rounded-md p-1.5 text-zinc-400 hover:bg-white/10 hover:text-white transition"
              >
                <RefreshCw className={`h-3.5 w-3.5 ${refreshingAll ? 'animate-spin text-sky-400' : ''}`} />
              </button>
              <button
                onClick={() => setAddModalOpen(true)}
                title="添加主播"
                className="flex items-center gap-1 rounded-md bg-sky-500 px-2 py-1 text-[11px] font-semibold text-white hover:bg-sky-400 transition"
              >
                <Plus className="h-3.5 w-3.5" /> 添加
              </button>
            </div>
          </div>

          <div className="relative">
            <Search className="pointer-events-none absolute left-2.5 top-2 h-3.5 w-3.5 text-zinc-500" />
            <input
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="搜索备注 / 昵称 / 标题…"
              className="w-full rounded-md border border-white/[0.08] bg-[#0B0D11] py-1.5 pl-8 pr-7 text-xs text-zinc-100 placeholder:text-zinc-500 focus:border-sky-500/60 focus:outline-none"
            />
            {searchQuery && (
              <button
                onClick={() => setSearchQuery('')}
                className="absolute right-2 top-2 text-zinc-500 hover:text-zinc-200"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            )}
          </div>

          <button
            onClick={() => watchAllLive(selectedPlatform)}
            className="flex w-full items-center justify-center gap-1.5 rounded-md border border-white/[0.08] bg-white/[0.04] py-1.5 text-xs font-medium text-zinc-200 hover:bg-white/10 transition"
          >
            <Tv className="h-3.5 w-3.5 text-emerald-400" />
            一键拉全{currentPlatformLabel}开播 ({currentStat.live})
          </button>
        </div>

        {/* 分组标签栏（隐藏粗横向滚动条） */}
        <div className="no-scrollbar flex items-center gap-1 overflow-x-auto border-b border-white/[0.06] px-2.5 py-2">
          <button
            onClick={() => setSelectedGroupId('all')}
            className={`shrink-0 rounded-full px-2.5 py-1 text-[11px] font-medium transition ${
              selectedGroupId === 'all'
                ? 'bg-sky-500/20 text-sky-300'
                : 'text-zinc-400 hover:bg-white/5 hover:text-zinc-200'
            }`}
          >
            全部
          </button>
          {groups.map((g) => (
            <div key={g.id} className="group/tab relative flex shrink-0 items-center">
              <button
                onClick={() => setSelectedGroupId(g.id)}
                className={`rounded-full px-2.5 py-1 text-[11px] font-medium transition ${
                  selectedGroupId === g.id
                    ? 'bg-sky-500/20 text-sky-300'
                    : 'text-zinc-400 hover:bg-white/5 hover:text-zinc-200'
                }`}
              >
                {g.name}
              </button>
              {g.id !== 'default' && selectedGroupId === g.id && (
                <button
                  onClick={() => void deleteGroup(g.id)}
                  title="删除分组"
                  className="ml-0.5 rounded-full p-0.5 text-zinc-500 hover:text-rose-400"
                >
                  <X className="h-3 w-3" />
                </button>
              )}
            </div>
          ))}
          <button
            onClick={() => setAddingGroup((v) => !v)}
            title="新建分组"
            className="shrink-0 rounded-full p-1 text-zinc-500 hover:bg-white/10 hover:text-zinc-200"
          >
            <FolderPlus className="h-3.5 w-3.5" />
          </button>
        </div>

        {addingGroup && (
          <div className="flex items-center gap-1.5 border-b border-white/[0.06] bg-[#0F1218] px-2.5 py-2">
            <input
              autoFocus
              value={groupDraft}
              onChange={(e) => setGroupDraft(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') void handleCreateGroup();
                if (e.key === 'Escape') setAddingGroup(false);
              }}
              placeholder="新分组名称…"
              className="flex-1 rounded border border-white/10 bg-[#0B0D11] px-2 py-1 text-xs text-white focus:border-sky-500/60 focus:outline-none"
            />
            <button
              onClick={() => void handleCreateGroup()}
              className="rounded bg-sky-500 px-2 py-1 text-[11px] text-white hover:bg-sky-400"
            >
              确定
            </button>
          </div>
        )}

        {/* 主播列表 */}
        <div className="flex-1 overflow-y-auto p-2 space-y-1.5">
          {filtered.length === 0 ? (
            <div className="flex flex-col items-center justify-center py-12 px-4 text-center text-zinc-500">
              <p className="text-xs">
                {selectedPlatform === 'all' ? '暂无匹配主播' : `暂无${currentPlatformLabel}主播`}
              </p>
              <button
                onClick={() => setAddModalOpen(true)}
                className="mt-3 rounded-md bg-white/10 px-3 py-1.5 text-xs text-zinc-200 hover:bg-white/20 transition"
              >
                粘贴链接添加
              </button>
            </div>
          ) : (
            filtered.map((s) => {
              const meta = PLATFORM_META[s.platform];
              const isWatched = watchedIds.includes(s.id);
              const isFullActive = webFullscreenId === s.id;
              const displayName = s.alias || s.name || s.roomId;

              return (
                <div
                  key={s.id}
                  draggable
                  onDragStart={(e) => {
                    e.dataTransfer.setData('application/x-laotou-streamer', s.id);
                  }}
                  onClick={() => handleToggleWatch(s)}
                  className={`group relative flex cursor-pointer items-center gap-2.5 rounded-lg border p-2 transition ${
                    isFullActive
                      ? 'border-emerald-400/60 bg-emerald-500/[0.12]'
                      : isWatched
                        ? 'border-sky-500/45 bg-sky-500/[0.08]'
                        : 'border-transparent bg-white/[0.025] hover:border-white/10 hover:bg-white/[0.055]'
                  }`}
                >
                  {/* 头像 + 直播状态点 */}
                  <div className="relative h-9 w-9 shrink-0">
                    {s.avatar ? (
                      <img
                        src={proxiedImageUrl(s.avatar)}
                        alt={displayName}
                        className={`h-9 w-9 rounded-full object-cover ${s.isLive ? '' : 'grayscale opacity-55'}`}
                      />
                    ) : (
                      <div
                        className="flex h-9 w-9 items-center justify-center rounded-full text-xs font-bold text-white"
                        style={{ backgroundColor: `${meta.color}44` }}
                      >
                        {displayName.slice(0, 1)}
                      </div>
                    )}
                    <span
                      className={`absolute -bottom-0.5 -right-0.5 h-3 w-3 rounded-full border-2 border-[#12151C] ${
                        s.isLive ? 'bg-emerald-400' : s.isReplay ? 'bg-amber-400' : 'bg-zinc-600'
                      }`}
                    />
                  </div>

                  {/* 信息区 */}
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-1.5">
                      {s.pinned && <Pin className="h-3 w-3 shrink-0 text-amber-400 fill-amber-400/30" />}
                      <span className={`truncate text-xs font-semibold ${s.isLive ? 'text-zinc-100' : 'text-zinc-400'}`}>
                        {displayName}
                      </span>
                      <span
                        className="shrink-0 rounded px-1 py-[1px] text-[9px] font-bold"
                        style={{ backgroundColor: `${meta.color}24`, color: meta.color }}
                      >
                        {meta.shortLabel}
                      </span>
                    </div>
                    <div className="mt-0.5 flex items-center justify-between gap-2 text-[11px] text-zinc-500">
                      <span className="truncate">
                        {s.isLive
                          ? s.title || s.areaName || '直播中'
                          : s.isReplay
                            ? '轮播中'
                            : s.lastError
                              ? '检测失败'
                              : '未开播'}
                      </span>
                      {s.isLive && s.viewers ? (
                        <span className="shrink-0 tabular-nums text-[10px] text-zinc-400">
                          {formatViewers(s.viewers)}
                        </span>
                      ) : null}
                    </div>
                  </div>

                  {/* 播放中徽章 / 悬停快捷操作 */}
                  {(isFullActive || isWatched) && (
                    <div
                      className={`absolute right-1.5 top-1.5 flex items-center gap-0.5 rounded px-1 py-0.5 text-[9px] font-bold text-white group-hover:opacity-0 transition-opacity ${
                        isFullActive ? 'bg-emerald-500/90' : 'bg-sky-500/85'
                      }`}
                    >
                      <Play className="h-2.5 w-2.5 fill-current" />
                      {isFullActive && <span>全屏中</span>}
                    </div>
                  )}

                  <div
                    className="absolute right-1.5 top-1.5 hidden items-center gap-0.5 rounded-md bg-[#12151C]/95 p-0.5 shadow-lg group-hover:flex"
                    onClick={(e) => e.stopPropagation()}
                  >
                    <button
                      onClick={() => void updateStreamer(s.id, { pinned: !s.pinned })}
                      title={s.pinned ? '取消置顶' : '置顶'}
                      className={`rounded p-1 hover:bg-white/10 ${s.pinned ? 'text-amber-400' : 'text-zinc-400'}`}
                    >
                      <Pin className="h-3 w-3" />
                    </button>
                    <button
                      onClick={() => setEditingStreamer(s)}
                      title="编辑备注/分组"
                      className="rounded p-1 text-zinc-400 hover:bg-white/10 hover:text-white"
                    >
                      <Pencil className="h-3 w-3" />
                    </button>
                    <button
                      onClick={() => openExternalUrl(s.url)}
                      title="打开原页面"
                      className="rounded p-1 text-zinc-400 hover:bg-white/10 hover:text-white"
                    >
                      <ExternalLink className="h-3 w-3" />
                    </button>
                    <button
                      onClick={() => void deleteStreamer(s.id)}
                      title="删除"
                      className="rounded p-1 text-zinc-400 hover:bg-rose-500/20 hover:text-rose-400"
                    >
                      <Trash2 className="h-3 w-3" />
                    </button>
                  </div>
                </div>
              );
            })
          )}
        </div>

        {/* 底部提示 */}
        <div className="border-t border-white/[0.06] px-3 py-2 text-[10px] text-zinc-500">
          {webFullscreenId
            ? '全屏中：单击直接切换主播 · 按 B 隐藏/显示侧栏 · Esc 退出'
            : audioMode === 'mix'
              ? '单击开/关同屏 · 拖拽到窗口替换 · 快捷键 1-9 独立开关声音'
              : '单击开/关同屏 · 拖拽到窗口替换 · 快捷键 1-9 独奏'}
        </div>
      </div>
    </aside>
  );
};
