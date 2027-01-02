import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  Check,
  ChevronDown,
  ChevronRight,
  ChevronsUpDown,
  ExternalLink,
  FolderPlus,
  LayoutGrid,
  Pencil,
  Pin,
  Play,
  Plus,
  RefreshCw,
  Search,
  SlidersHorizontal,
  Trash2,
  Tv,
  Users,
  X,
} from 'lucide-react';
import { PLATFORM_META, type Platform, type Streamer } from '../../shared/types';
import { buildGroupTree, flattenGroupsHierarchical } from '../../shared/groupTree';
import { openExternalUrl, proxiedImageUrl } from '../api/client';
import { useAppStore } from '../store/useAppStore';
import { PlatformIcon } from './PlatformIcon';

const PLATFORM_RAIL_ITEMS: Array<{ id: Platform; shortText: string; heading: string }> = [
  { id: 'douyu', shortText: '斗鱼', heading: '斗鱼主播' },
  { id: 'bilibili', shortText: 'B站', heading: 'B站主播' },
  { id: 'huya', shortText: '虎牙', heading: '虎牙主播' },
  { id: 'youtube', shortText: '油管', heading: '油管频道' },
];

const COLLAPSED_STORAGE_KEY = 'laotou:collapsedGroups';

function loadCollapsedGroups(): Record<string, boolean> {
  try {
    const raw = localStorage.getItem(COLLAPSED_STORAGE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw);
    if (Array.isArray(parsed)) {
      const out: Record<string, boolean> = {};
      for (const id of parsed) {
        if (typeof id === 'string') out[id] = true;
      }
      return out;
    }
  } catch {
    // 忽略存储读取异常
  }
  return {};
}

function saveCollapsedGroups(map: Record<string, boolean>): void {
  try {
    const collapsedIds = Object.entries(map)
      .filter(([, isCollapsed]) => isCollapsed)
      .map(([id]) => id);
    localStorage.setItem(COLLAPSED_STORAGE_KEY, JSON.stringify(collapsedIds));
  } catch {
    // 忽略存储写入异常
  }
}

function formatViewers(v?: number): string {
  if (!v || v <= 0) return '';
  if (v >= 10000) return `${(v / 10000).toFixed(1)}万`;
  return String(v);
}

export const Sidebar: React.FC = () => {
  const groups = useAppStore((s) => s.groups);
  const streamers = useAppStore((s) => s.streamers);
  const watchedIds = useAppStore((s) => s.watchedIds);
  const webFullscreenId = useAppStore((s) => s.webFullscreenId);
  const osFullscreen = useAppStore((s) => s.osFullscreen);
  const setWebFullscreenId = useAppStore((s) => s.setWebFullscreenId);
  const switchFullscreenStreamer = useAppStore((s) => s.switchFullscreenStreamer);
  const selectedPlatform = useAppStore((s) => s.selectedPlatform);
  const searchQuery = useAppStore((s) => s.searchQuery);
  const refreshingAll = useAppStore((s) => s.refreshingAll);

  const setSelectedPlatform = useAppStore((s) => s.setSelectedPlatform);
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
  const renameGroup = useAppStore((s) => s.renameGroup);
  const setGroupManagerOpen = useAppStore((s) => s.setGroupManagerOpen);
  const moveStreamerToGroup = useAppStore((s) => s.moveStreamerToGroup);
  const toast = useAppStore((s) => s.toast);

  const [addingGroup, setAddingGroup] = useState(false);
  const [addingParentId, setAddingParentId] = useState<string | null>(null);
  const [groupDraft, setGroupDraft] = useState('');
  const [renamingGroupId, setRenamingGroupId] = useState<string | null>(null);
  const [renameDraft, setRenameDraft] = useState('');
  const [collapsedMap, setCollapsedMap] = useState<Record<string, boolean>>(() =>
    loadCollapsedGroups()
  );

  // 拖拽移组视觉状态
  const [draggingMeta, setDraggingMeta] = useState<{ id: string; groupId: string } | null>(null);
  const [dragOverGroupId, setDragOverGroupId] = useState<string | null>(null);

  // 主播卡片右键快速移组菜单
  const [contextMenu, setContextMenu] = useState<{ x: number; y: number; streamer: Streamer } | null>(
    null
  );
  const contextMenuRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!contextMenu) return;
    const onMouseDown = (e: MouseEvent) => {
      if (contextMenuRef.current && !contextMenuRef.current.contains(e.target as Node)) {
        setContextMenu(null);
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setContextMenu(null);
    };
    const onScroll = () => setContextMenu(null);
    window.addEventListener('mousedown', onMouseDown);
    window.addEventListener('keydown', onKeyDown);
    window.addEventListener('scroll', onScroll, true);
    window.addEventListener('resize', onScroll);
    return () => {
      window.removeEventListener('mousedown', onMouseDown);
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('scroll', onScroll, true);
      window.removeEventListener('resize', onScroll);
    };
  }, [contextMenu]);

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

  const validGroupIds = useMemo(() => new Set(groups.map((g) => g.id)), [groups]);
  const hierarchicalGroups = useMemo(() => flattenGroupsHierarchical(groups), [groups]);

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
  }, [streamers, selectedPlatform, searchQuery]);

  const hasSearch = searchQuery.trim().length > 0;

  const visibleTreeSections = useMemo(() => {
    const buckets = new Map<string, Streamer[]>();
    for (const g of groups) {
      buckets.set(g.id, []);
    }
    for (const s of filtered) {
      const gid = validGroupIds.has(s.groupId) ? s.groupId : 'default';
      const list = buckets.get(gid) || buckets.get('default');
      if (list) list.push(s);
    }

    const sections = buildGroupTree(groups).map((node) => {
      const directItems = buckets.get(node.group.id) || [];
      const directLive = directItems.reduce((acc, item) => acc + (item.isLive ? 1 : 0), 0);
      const rawChildren = node.children.map((child) => {
        const cItems = buckets.get(child.id) || [];
        const cLive = cItems.reduce((acc, item) => acc + (item.isLive ? 1 : 0), 0);
        return { group: child, items: cItems, liveCount: cLive };
      });
      const childSections = hasSearch ? rawChildren.filter((c) => c.items.length > 0) : rawChildren;
      const totalCount =
        directItems.length + rawChildren.reduce((acc, sec) => acc + sec.items.length, 0);
      const totalLiveCount =
        directLive + rawChildren.reduce((acc, sec) => acc + sec.liveCount, 0);

      return {
        group: node.group,
        directItems,
        childSections,
        totalCount,
        totalLiveCount,
      };
    });

    return hasSearch ? sections.filter((sec) => sec.totalCount > 0) : sections;
  }, [groups, filtered, validGroupIds, hasSearch]);

  const allVisibleGroupIds = useMemo(() => {
    const ids: string[] = [];
    for (const sec of visibleTreeSections) {
      ids.push(sec.group.id);
      for (const childSec of sec.childSections) {
        ids.push(childSec.group.id);
      }
    }
    return ids;
  }, [visibleTreeSections]);

  const allCollapsed =
    allVisibleGroupIds.length > 0 && allVisibleGroupIds.every((id) => Boolean(collapsedMap[id]));

  const toggleGroupCollapsed = (groupId: string) => {
    setCollapsedMap((prev) => {
      const next = { ...prev, [groupId]: !prev[groupId] };
      saveCollapsedGroups(next);
      return next;
    });
  };

  const expandGroup = (groupId: string) => {
    setCollapsedMap((prev) => {
      if (!prev[groupId]) return prev;
      const next = { ...prev, [groupId]: false };
      saveCollapsedGroups(next);
      return next;
    });
  };

  const handleToggleAllCollapsed = () => {
    const targetCollapsed = !allCollapsed;
    setCollapsedMap((prev) => {
      const next = { ...prev };
      for (const id of allVisibleGroupIds) {
        next[id] = targetCollapsed;
      }
      saveCollapsedGroups(next);
      return next;
    });
  };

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
    try {
      const parentId = addingParentId || undefined;
      const created = await addGroup(name, parentId ? { parentId } : undefined);
      setGroupDraft('');
      setAddingGroup(false);
      setAddingParentId(null);
      if (parentId) expandGroup(parentId);
      expandGroup(created.id);
    } catch (err: any) {
      toast(err?.message || '新建分组失败', 'error');
    }
  };

  const handleSaveInlineRename = async () => {
    if (!renamingGroupId) return;
    const name = renameDraft.trim();
    if (!name) return;
    try {
      await renameGroup(renamingGroupId, name);
      setRenamingGroupId(null);
      setRenameDraft('');
    } catch (err: any) {
      toast(err?.message || '重命名分组失败', 'error');
    }
  };

  const handleOpenContextMenu = (e: React.MouseEvent, streamer: Streamer) => {
    e.preventDefault();
    e.stopPropagation();
    const menuWidth = 204;
    const menuHeight = Math.min(360, 150 + hierarchicalGroups.length * 28);
    const x = Math.max(8, Math.min(e.clientX, window.innerWidth - menuWidth - 8));
    const y = Math.max(8, Math.min(e.clientY, window.innerHeight - menuHeight - 8));
    setContextMenu({ x, y, streamer });
  };

  const addingParentName = addingParentId
    ? groups.find((g) => g.id === addingParentId)?.name || ''
    : '';

  const menuStreamerCurrentGroupId = contextMenu
    ? validGroupIds.has(contextMenu.streamer.groupId)
      ? contextMenu.streamer.groupId
      : 'default'
    : 'default';

  const renderStreamerCard = (s: Streamer) => {
    const meta = PLATFORM_META[s.platform];
    const isWatched = watchedIds.includes(s.id);
    const isFullActive = webFullscreenId === s.id;
    const displayName = s.alias || s.name || s.roomId;
    const normalizedGid = validGroupIds.has(s.groupId) ? s.groupId : 'default';

    return (
      <div
        key={s.id}
        draggable
        onDragStart={(e) => {
          e.dataTransfer.setData('application/x-laotou-streamer', s.id);
          e.dataTransfer.effectAllowed = 'copyMove';
          setDraggingMeta({ id: s.id, groupId: normalizedGid });
        }}
        onDragEnd={() => {
          setDraggingMeta(null);
          setDragOverGroupId(null);
        }}
        onContextMenu={(e) => handleOpenContextMenu(e, s)}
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

        {/* 轻量分组操作栏 */}
        <div className="border-b border-white/[0.06] bg-[#0F1218]/60">
          <div className="flex h-[32px] items-center justify-between px-2.5">
            <div className="flex items-center gap-1.5">
              <span className="text-[10px] font-medium tracking-wide text-zinc-500">分组列表</span>
              {allVisibleGroupIds.length > 1 && (
                <button
                  onClick={handleToggleAllCollapsed}
                  title={allCollapsed ? '展开全部分组' : '收起全部分组'}
                  className="inline-flex items-center gap-0.5 rounded px-1.5 py-0.5 text-[10px] text-zinc-500 hover:bg-white/10 hover:text-zinc-200 transition"
                >
                  <ChevronsUpDown className="h-3 w-3" />
                  <span>{allCollapsed ? '全部展开' : '全部收起'}</span>
                </button>
              )}
            </div>
            <div className="flex items-center gap-1">
              <button
                onClick={() => {
                  setRenamingGroupId(null);
                  setAddingParentId(null);
                  setAddingGroup((v) => !v);
                }}
                title="新建一级分组"
                className={`inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[10px] font-medium transition ${
                  addingGroup && !addingParentId
                    ? 'bg-sky-500/20 text-sky-300'
                    : 'text-zinc-400 hover:bg-white/10 hover:text-zinc-200'
                }`}
              >
                <FolderPlus className="h-3 w-3" /> 新建
              </button>
              <button
                onClick={() => setGroupManagerOpen(true)}
                title="管理全部分组（父子层级 / 标识色 / 排序 / 批量选人 / 删除）"
                className="inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[10px] font-medium text-zinc-400 hover:bg-white/10 hover:text-zinc-200 transition"
              >
                <SlidersHorizontal className="h-3 w-3" /> 管理
              </button>
            </div>
          </div>

          {addingGroup && (
            <div className="space-y-1.5 border-t border-white/[0.06] bg-[#0B0D11]/80 px-2.5 py-2">
              {addingParentName && (
                <div className="flex items-center justify-between text-[10px] text-sky-300">
                  <span className="truncate">子分组归属：{addingParentName}</span>
                  <button
                    type="button"
                    onClick={() => setAddingParentId(null)}
                    className="rounded px-1 text-zinc-400 hover:bg-white/10 hover:text-zinc-200"
                  >
                    改为一级
                  </button>
                </div>
              )}
              <div className="flex items-center gap-1.5">
                <input
                  autoFocus
                  value={groupDraft}
                  onChange={(e) => setGroupDraft(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') void handleCreateGroup();
                    if (e.key === 'Escape') {
                      setAddingGroup(false);
                      setAddingParentId(null);
                      setGroupDraft('');
                    }
                  }}
                  maxLength={24}
                  placeholder={addingParentName ? '输入子分组名称…' : '输入新分组名称…'}
                  className="flex-1 rounded border border-white/10 bg-[#141821] px-2 py-1 text-xs text-white focus:border-sky-500/60 focus:outline-none"
                />
                <button
                  onClick={() => void handleCreateGroup()}
                  disabled={!groupDraft.trim()}
                  className="rounded bg-sky-500 px-2 py-1 text-[11px] font-medium text-white hover:bg-sky-400 disabled:opacity-40"
                >
                  确定
                </button>
                <button
                  onClick={() => {
                    setAddingGroup(false);
                    setAddingParentId(null);
                    setGroupDraft('');
                  }}
                  className="rounded px-1.5 py-1 text-[11px] text-zinc-400 hover:bg-white/10 hover:text-zinc-200"
                >
                  取消
                </button>
              </div>
            </div>
          )}

          {renamingGroupId && (
            <div className="flex items-center gap-1.5 border-t border-white/[0.06] bg-[#0B0D11]/80 px-2.5 py-2">
              <span className="shrink-0 text-[10px] text-zinc-400">重命名</span>
              <input
                autoFocus
                value={renameDraft}
                onChange={(e) => setRenameDraft(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') void handleSaveInlineRename();
                  if (e.key === 'Escape') {
                    setRenamingGroupId(null);
                    setRenameDraft('');
                  }
                }}
                maxLength={24}
                className="flex-1 rounded border border-sky-500/50 bg-[#141821] px-2 py-1 text-xs text-white focus:outline-none"
              />
              <button
                onClick={() => void handleSaveInlineRename()}
                disabled={!renameDraft.trim()}
                title="保存分组名称"
                className="rounded bg-emerald-500/20 p-1 text-emerald-300 hover:bg-emerald-500/30 disabled:opacity-40"
              >
                <Check className="h-3.5 w-3.5" />
              </button>
              <button
                onClick={() => {
                  setRenamingGroupId(null);
                  setRenameDraft('');
                }}
                title="取消"
                className="rounded p-1 text-zinc-400 hover:bg-white/10 hover:text-white"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            </div>
          )}
        </div>

        {/* 两级可折叠分组抽屉列表 */}
        <div className="flex-1 overflow-y-auto p-2 space-y-2">
          {filtered.length === 0 && (hasSearch || streamers.length === 0) ? (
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
            visibleTreeSections.map(({ group: g, directItems, childSections, totalCount, totalLiveCount }) => {
              const isCollapsed = hasSearch ? false : Boolean(collapsedMap[g.id]);
              const isDragTarget =
                dragOverGroupId === g.id && draggingMeta !== null && draggingMeta.groupId !== g.id;

              return (
                <section
                  key={g.id}
                  onDragOver={(e) => {
                    if (
                      e.dataTransfer.types.includes('application/x-laotou-streamer') ||
                      draggingMeta
                    ) {
                      e.preventDefault();
                      e.dataTransfer.dropEffect = 'move';
                      if (dragOverGroupId !== g.id) {
                        setDragOverGroupId(g.id);
                      }
                    }
                  }}
                  onDragLeave={(e) => {
                    if (!e.currentTarget.contains(e.relatedTarget as Node)) {
                      setDragOverGroupId((cur) => (cur === g.id ? null : cur));
                    }
                  }}
                  onDrop={(e) => {
                    e.preventDefault();
                    const sid =
                      e.dataTransfer.getData('application/x-laotou-streamer') || draggingMeta?.id;
                    setDragOverGroupId(null);
                    setDraggingMeta(null);
                    if (!sid) return;
                    expandGroup(g.id);
                    void moveStreamerToGroup(sid, g.id);
                  }}
                  className={`rounded-lg transition ${
                    isDragTarget ? 'bg-sky-500/[0.08] ring-1 ring-sky-400/70' : ''
                  }`}
                >
                  {/* 一级分组标题栏 */}
                  <div
                    onClick={() => {
                      if (!hasSearch) toggleGroupCollapsed(g.id);
                    }}
                    onDoubleClick={(e) => {
                      e.stopPropagation();
                      setAddingGroup(false);
                      setAddingParentId(null);
                      setRenamingGroupId(g.id);
                      setRenameDraft(g.name);
                    }}
                    title={`${g.name}（${totalLiveCount}/${totalCount}）· 单击展开/收起 · 双击快速重命名`}
                    className="group/hdr flex cursor-pointer items-center justify-between gap-1 rounded-md px-1.5 py-1.5 select-none hover:bg-white/[0.04] transition"
                  >
                    <div className="flex min-w-0 items-center gap-1.5">
                      {isCollapsed ? (
                        <ChevronRight className="h-3.5 w-3.5 shrink-0 text-zinc-500" />
                      ) : (
                        <ChevronDown className="h-3.5 w-3.5 shrink-0 text-zinc-500" />
                      )}
                      {g.color && (
                        <span
                          className="h-2 w-2 shrink-0 rounded-full"
                          style={{ backgroundColor: g.color }}
                        />
                      )}
                      <span className="truncate text-[11px] font-semibold text-zinc-200">{g.name}</span>
                      <span
                        className={`shrink-0 rounded-full px-1.5 py-[1px] text-[10px] font-medium tabular-nums ${
                          totalLiveCount > 0
                            ? 'bg-emerald-500/15 text-emerald-400'
                            : 'bg-white/[0.05] text-zinc-500'
                        }`}
                      >
                        {totalLiveCount > 0 ? `${totalLiveCount}/${totalCount}` : totalCount}
                      </span>
                      {isDragTarget && (
                        <span className="shrink-0 rounded bg-sky-500/25 px-1.5 py-[1px] text-[9px] font-semibold text-sky-300">
                          松手移入
                        </span>
                      )}
                    </div>

                    <div
                      className="flex shrink-0 items-center gap-0.5"
                      onClick={(e) => e.stopPropagation()}
                    >
                      {totalLiveCount > 0 && (
                        <button
                          type="button"
                          onClick={() => watchAllLive(selectedPlatform, g.id)}
                          title={`一键打开「${g.name}」（含子分组）全部开播 (${totalLiveCount})`}
                          className="rounded p-1 text-emerald-400/85 hover:bg-emerald-500/15 hover:text-emerald-300 transition"
                        >
                          <Tv className="h-3 w-3" />
                        </button>
                      )}
                      <button
                        type="button"
                        onClick={() => {
                          setRenamingGroupId(null);
                          setAddingParentId(g.id);
                          setAddingGroup(true);
                          expandGroup(g.id);
                        }}
                        title={`在「${g.name}」下新建子分组`}
                        className="rounded p-1 text-zinc-500 hover:bg-white/10 hover:text-sky-300 transition"
                      >
                        <FolderPlus className="h-3 w-3" />
                      </button>
                      <button
                        type="button"
                        onClick={() => setGroupManagerOpen(true, g.id)}
                        title={`批量勾选「${g.name}」直属成员`}
                        className="rounded p-1 text-zinc-500 hover:bg-white/10 hover:text-zinc-200 transition"
                      >
                        <Users className="h-3 w-3" />
                      </button>
                    </div>
                  </div>

                  {/* 一级分组展开内容：直属主播 + 二级子分组抽屉 */}
                  {!isCollapsed && (
                    <div className="mt-1 space-y-1.5 pl-1">
                      {directItems.length > 0 && (
                        <div className="space-y-1">{directItems.map(renderStreamerCard)}</div>
                      )}

                      {childSections.length > 0 && (
                        <div className="ml-2 space-y-1.5 border-l border-white/[0.08] pl-1.5">
                          {childSections.map(({ group: child, items: cItems, liveCount: cLive }) => {
                            const childCollapsed = hasSearch ? false : Boolean(collapsedMap[child.id]);
                            const isChildDragTarget =
                              dragOverGroupId === child.id &&
                              draggingMeta !== null &&
                              draggingMeta.groupId !== child.id;

                            return (
                              <section
                                key={child.id}
                                onDragOver={(e) => {
                                  e.stopPropagation();
                                  if (
                                    e.dataTransfer.types.includes('application/x-laotou-streamer') ||
                                    draggingMeta
                                  ) {
                                    e.preventDefault();
                                    e.dataTransfer.dropEffect = 'move';
                                    if (dragOverGroupId !== child.id) {
                                      setDragOverGroupId(child.id);
                                    }
                                  }
                                }}
                                onDragLeave={(e) => {
                                  e.stopPropagation();
                                  if (!e.currentTarget.contains(e.relatedTarget as Node)) {
                                    setDragOverGroupId((cur) => (cur === child.id ? null : cur));
                                  }
                                }}
                                onDrop={(e) => {
                                  e.preventDefault();
                                  e.stopPropagation();
                                  const sid =
                                    e.dataTransfer.getData('application/x-laotou-streamer') ||
                                    draggingMeta?.id;
                                  setDragOverGroupId(null);
                                  setDraggingMeta(null);
                                  if (!sid) return;
                                  expandGroup(g.id);
                                  expandGroup(child.id);
                                  void moveStreamerToGroup(sid, child.id);
                                }}
                                className={`rounded-md transition ${
                                  isChildDragTarget ? 'bg-sky-500/[0.1] ring-1 ring-sky-400/70' : ''
                                }`}
                              >
                                <div
                                  onClick={() => {
                                    if (!hasSearch) toggleGroupCollapsed(child.id);
                                  }}
                                  onDoubleClick={(e) => {
                                    e.stopPropagation();
                                    setAddingGroup(false);
                                    setAddingParentId(null);
                                    setRenamingGroupId(child.id);
                                    setRenameDraft(child.name);
                                  }}
                                  title={`${g.name} / ${child.name}（${cLive}/${cItems.length}）· 单击展开/收起 · 双击快速重命名`}
                                  className="flex cursor-pointer items-center justify-between gap-1 rounded px-1.5 py-1 select-none hover:bg-white/[0.04] transition"
                                >
                                  <div className="flex min-w-0 items-center gap-1.5">
                                    {childCollapsed ? (
                                      <ChevronRight className="h-3 w-3 shrink-0 text-zinc-500" />
                                    ) : (
                                      <ChevronDown className="h-3 w-3 shrink-0 text-zinc-500" />
                                    )}
                                    {child.color && (
                                      <span
                                        className="h-1.5 w-1.5 shrink-0 rounded-full"
                                        style={{ backgroundColor: child.color }}
                                      />
                                    )}
                                    <span className="truncate text-[11px] font-medium text-zinc-300">
                                      {child.name}
                                    </span>
                                    <span
                                      className={`shrink-0 rounded-full px-1.5 py-[1px] text-[9px] tabular-nums ${
                                        cLive > 0
                                          ? 'bg-emerald-500/15 text-emerald-400'
                                          : 'bg-white/[0.05] text-zinc-500'
                                      }`}
                                    >
                                      {cLive > 0 ? `${cLive}/${cItems.length}` : cItems.length}
                                    </span>
                                    {isChildDragTarget && (
                                      <span className="shrink-0 rounded bg-sky-500/25 px-1 text-[9px] font-semibold text-sky-300">
                                        移入子组
                                      </span>
                                    )}
                                  </div>

                                  <div
                                    className="flex shrink-0 items-center gap-0.5"
                                    onClick={(e) => e.stopPropagation()}
                                  >
                                    {cLive > 0 && (
                                      <button
                                        type="button"
                                        onClick={() => watchAllLive(selectedPlatform, child.id)}
                                        title={`一键打开「${child.name}」全部开播 (${cLive})`}
                                        className="rounded p-0.5 text-emerald-400/85 hover:bg-emerald-500/15 hover:text-emerald-300 transition"
                                      >
                                        <Tv className="h-3 w-3" />
                                      </button>
                                    )}
                                    <button
                                      type="button"
                                      onClick={() => setGroupManagerOpen(true, child.id)}
                                      title={`批量勾选「${child.name}」成员`}
                                      className="rounded p-0.5 text-zinc-500 hover:bg-white/10 hover:text-zinc-200 transition"
                                    >
                                      <Users className="h-3 w-3" />
                                    </button>
                                  </div>
                                </div>

                                {!childCollapsed && (
                                  <div className="mt-1 space-y-1 pl-1">
                                    {cItems.length === 0 ? (
                                      <button
                                        type="button"
                                        onClick={() => setGroupManagerOpen(true, child.id)}
                                        className={`flex w-full items-center justify-center rounded-md border border-dashed px-2 py-2 text-[10px] transition ${
                                          isChildDragTarget
                                            ? 'border-sky-400/70 bg-sky-500/10 text-sky-300'
                                            : 'border-white/[0.08] text-zinc-500 hover:border-white/20 hover:bg-white/[0.03] hover:text-zinc-300'
                                        }`}
                                      >
                                        拖入主播到此子分组，或点此批量勾选
                                      </button>
                                    ) : (
                                      cItems.map(renderStreamerCard)
                                    )}
                                  </div>
                                )}
                              </section>
                            );
                          })}
                        </div>
                      )}

                      {directItems.length === 0 && childSections.length === 0 && (
                        <button
                          type="button"
                          onClick={() => setGroupManagerOpen(true, g.id)}
                          className={`flex w-full items-center justify-center rounded-md border border-dashed px-2 py-2.5 text-[11px] transition ${
                            isDragTarget
                              ? 'border-sky-400/70 bg-sky-500/10 text-sky-300'
                              : 'border-white/[0.08] text-zinc-500 hover:border-white/20 hover:bg-white/[0.03] hover:text-zinc-300'
                          }`}
                        >
                          拖入主播到此分组，或点此批量勾选
                        </button>
                      )}
                    </div>
                  )}
                </section>
              );
            })
          )}
        </div>

        {/* 底部提示 */}
        <div className="border-t border-white/[0.06] px-3 py-2 text-[10px] text-zinc-500">
          {webFullscreenId
            ? '全屏中：单击直接切换主播 · 按 B 隐藏/显示侧栏 · Esc 退出'
            : '单击开/关同屏 · 拖拽归组或拖入画面 · 右键快速移组'}
        </div>
      </div>

      {/* 主播卡片右键快捷菜单 */}
      {contextMenu && (
        <div
          ref={contextMenuRef}
          style={{ left: contextMenu.x, top: contextMenu.y }}
          className="fixed z-[110] w-[204px] rounded-xl border border-white/15 bg-[#161B25] p-1.5 shadow-2xl backdrop-blur-md"
          onClick={(e) => e.stopPropagation()}
        >
          <div className="px-2 py-1 text-[10px] font-medium text-zinc-500">移动到分组</div>
          <div className="max-h-48 space-y-0.5 overflow-y-auto pr-0.5">
            {hierarchicalGroups.map(({ group: g, depth }) => {
              const isCurrent = menuStreamerCurrentGroupId === g.id;
              return (
                <button
                  key={g.id}
                  type="button"
                  onClick={() => {
                    const sid = contextMenu.streamer.id;
                    setContextMenu(null);
                    if (!isCurrent) {
                      void moveStreamerToGroup(sid, g.id);
                    }
                  }}
                  className={`flex w-full items-center justify-between gap-2 rounded-md py-1.5 pr-2 text-left text-xs transition ${
                    depth === 1 ? 'pl-4' : 'pl-2'
                  } ${
                    isCurrent
                      ? 'bg-sky-500/15 font-medium text-sky-300'
                      : 'text-zinc-200 hover:bg-white/10'
                  }`}
                >
                  <span className="flex min-w-0 items-center gap-1.5">
                    {depth === 1 && <span className="text-[10px] text-zinc-500">└</span>}
                    {g.color && (
                      <span
                        className="h-2 w-2 shrink-0 rounded-full"
                        style={{ backgroundColor: g.color }}
                      />
                    )}
                    <span className="truncate">{g.name}</span>
                  </span>
                  {isCurrent && <Check className="h-3.5 w-3.5 shrink-0 text-sky-400" />}
                </button>
              );
            })}
          </div>

          <div className="my-1.5 h-px bg-white/[0.08]" />

          <button
            type="button"
            onClick={() => {
              const target = contextMenu.streamer;
              setContextMenu(null);
              void updateStreamer(target.id, { pinned: !target.pinned });
            }}
            className="flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-xs text-zinc-200 hover:bg-white/10 transition"
          >
            <Pin className="h-3.5 w-3.5 text-amber-400" />
            <span>{contextMenu.streamer.pinned ? '取消置顶' : '置顶显示'}</span>
          </button>
          <button
            type="button"
            onClick={() => {
              const target = contextMenu.streamer;
              setContextMenu(null);
              setEditingStreamer(target);
            }}
            className="flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-xs text-zinc-200 hover:bg-white/10 transition"
          >
            <Pencil className="h-3.5 w-3.5 text-zinc-400" />
            <span>编辑备注</span>
          </button>
          <button
            type="button"
            onClick={() => {
              const target = contextMenu.streamer;
              setContextMenu(null);
              openExternalUrl(target.url);
            }}
            className="flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-xs text-zinc-200 hover:bg-white/10 transition"
          >
            <ExternalLink className="h-3.5 w-3.5 text-zinc-400" />
            <span>打开原页面</span>
          </button>
          <button
            type="button"
            onClick={() => {
              const target = contextMenu.streamer;
              setContextMenu(null);
              void deleteStreamer(target.id);
            }}
            className="flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-xs text-rose-400 hover:bg-rose-500/15 transition"
          >
            <Trash2 className="h-3.5 w-3.5" />
            <span>删除主播</span>
          </button>
        </div>
      )}
    </aside>
  );
};
