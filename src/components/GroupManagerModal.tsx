import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowDown,
  ArrowLeft,
  ArrowUp,
  Check,
  FolderPlus,
  Loader2,
  Pencil,
  Search,
  Trash2,
  Users,
  X,
} from 'lucide-react';
import { GROUP_COLOR_PRESETS, PLATFORM_META, type Platform, type StreamerGroup } from '../../shared/types';
import { buildGroupTree, formatGroupLabel, type GroupTreeNode } from '../../shared/groupTree';
import { proxiedImageUrl } from '../api/client';
import { useAppStore } from '../store/useAppStore';
import { PlatformIcon } from './PlatformIcon';

const PLATFORM_FILTERS: Array<{ id: 'all' | Platform; label: string }> = [
  { id: 'all', label: '全部' },
  { id: 'douyu', label: '斗鱼' },
  { id: 'bilibili', label: 'B站' },
  { id: 'huya', label: '虎牙' },
  { id: 'youtube', label: '油管' },
];

export const GroupManagerModal: React.FC = () => {
  const open = useAppStore((s) => s.groupManagerOpen);
  const targetGroupId = useAppStore((s) => s.groupManagerTargetId);
  const setOpen = useAppStore((s) => s.setGroupManagerOpen);
  const groups = useAppStore((s) => s.groups);
  const streamers = useAppStore((s) => s.streamers);
  const addGroup = useAppStore((s) => s.addGroup);
  const updateGroup = useAppStore((s) => s.updateGroup);
  const reorderGroups = useAppStore((s) => s.reorderGroups);
  const setGroupMembers = useAppStore((s) => s.setGroupMembers);
  const deleteGroup = useAppStore((s) => s.deleteGroup);
  const toast = useAppStore((s) => s.toast);

  const createInputRef = useRef<HTMLInputElement | null>(null);

  const [newName, setNewName] = useState('');
  const [createParentId, setCreateParentId] = useState('');
  const [createColor, setCreateColor] = useState('');

  const [editingId, setEditingId] = useState<string | null>(null);
  const [editingName, setEditingName] = useState('');
  const [editingParentId, setEditingParentId] = useState('');
  const [editingColor, setEditingColor] = useState('');
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  // 批量勾选分组成员视图状态
  const [memberPickGroupId, setMemberPickGroupId] = useState<string | null>(null);
  const [pickedIds, setPickedIds] = useState<Set<string>>(new Set());
  const [memberSearch, setMemberSearch] = useState('');
  const [memberPlatform, setMemberPlatform] = useState<'all' | Platform>('all');
  const [onlyDefaultFilter, setOnlyDefaultFilter] = useState(false);

  const validGroupIds = useMemo(() => new Set(groups.map((g) => g.id)), [groups]);
  const groupTree = useMemo(() => buildGroupTree(groups), [groups]);
  const topLevelGroups = useMemo(() => groupTree.map((n) => n.group), [groupTree]);

  const enterMemberPicker = (gid: string) => {
    setMemberPickGroupId(gid);
    setPickedIds(
      new Set(
        streamers
          .filter((s) => (validGroupIds.has(s.groupId) ? s.groupId : 'default') === gid)
          .map((s) => s.id)
      )
    );
    setMemberSearch('');
    setMemberPlatform('all');
    setOnlyDefaultFilter(false);
  };

  useEffect(() => {
    if (!open) {
      setNewName('');
      setCreateParentId('');
      setCreateColor('');
      setEditingId(null);
      setEditingName('');
      setEditingParentId('');
      setEditingColor('');
      setConfirmDeleteId(null);
      setBusy(false);
      setMemberPickGroupId(null);
      setPickedIds(new Set());
      setMemberSearch('');
      setMemberPlatform('all');
      setOnlyDefaultFilter(false);
      return;
    }
    if (targetGroupId && groups.some((g) => g.id === targetGroupId)) {
      const validIds = new Set(groups.map((g) => g.id));
      setMemberPickGroupId(targetGroupId);
      setPickedIds(
        new Set(
          streamers
            .filter((s) => (validIds.has(s.groupId) ? s.groupId : 'default') === targetGroupId)
            .map((s) => s.id)
        )
      );
      setMemberSearch('');
      setMemberPlatform('all');
      setOnlyDefaultFilter(false);
    }
  }, [open, targetGroupId]);

  const countByGroup = useMemo(() => {
    const map = new Map<string, { live: number; total: number }>();
    for (const s of streamers) {
      const gid = validGroupIds.has(s.groupId) ? s.groupId : 'default';
      const prev = map.get(gid) || { live: 0, total: 0 };
      prev.total += 1;
      if (s.isLive) prev.live += 1;
      map.set(gid, prev);
    }
    return map;
  }, [streamers, validGroupIds]);

  const activePickerGroup = useMemo(
    () => (memberPickGroupId ? groups.find((g) => g.id === memberPickGroupId) || null : null),
    [memberPickGroupId, groups]
  );

  const filteredCandidates = useMemo(() => {
    if (!activePickerGroup) return [];
    const q = memberSearch.trim().toLowerCase();
    return streamers
      .filter((s) => memberPlatform === 'all' || s.platform === memberPlatform)
      .filter((s) => {
        if (!onlyDefaultFilter || activePickerGroup.id === 'default') return true;
        const curGid = validGroupIds.has(s.groupId) ? s.groupId : 'default';
        return curGid === 'default';
      })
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
        if (a.isLive !== b.isLive) return a.isLive ? -1 : 1;
        if (Boolean(a.pinned) !== Boolean(b.pinned)) return a.pinned ? -1 : 1;
        const na = a.alias || a.name || a.roomId;
        const nb = b.alias || b.name || b.roomId;
        return na.localeCompare(nb, 'zh-CN');
      });
  }, [activePickerGroup, streamers, memberPlatform, onlyDefaultFilter, validGroupIds, memberSearch]);

  if (!open) return null;

  const handleCreate = async () => {
    const trimmed = newName.trim();
    if (!trimmed || busy) return;
    setBusy(true);
    try {
      await addGroup(trimmed, {
        ...(createParentId ? { parentId: createParentId } : {}),
        ...(createColor ? { color: createColor } : {}),
      });
      setNewName('');
    } catch (err: any) {
      toast(err?.message || '新建分组失败', 'error');
    } finally {
      setBusy(false);
    }
  };

  const handleSaveEdit = async (g: StreamerGroup, hasChildren: boolean) => {
    const trimmed = editingName.trim();
    if (!trimmed || busy) return;
    setBusy(true);
    try {
      const canChangeParent = g.id !== 'default' && !hasChildren;
      await updateGroup(g.id, {
        name: trimmed,
        color: editingColor || null,
        ...(canChangeParent ? { parentId: editingParentId || null } : {}),
      });
      setEditingId(null);
      setEditingName('');
      setEditingParentId('');
      setEditingColor('');
    } catch (err: any) {
      toast(err?.message || '保存分组失败', 'error');
    } finally {
      setBusy(false);
    }
  };

  const commitTreeOrder = async (nextTree: GroupTreeNode[]) => {
    const nextIds: string[] = [];
    for (const n of nextTree) {
      nextIds.push(n.group.id);
      for (const c of n.children) {
        nextIds.push(c.id);
      }
    }
    setBusy(true);
    try {
      await reorderGroups(nextIds);
    } catch (err: any) {
      toast(err?.message || '调整分组顺序失败', 'error');
    } finally {
      setBusy(false);
    }
  };

  const handleMoveTopLevel = async (nodeIdx: number, delta: -1 | 1) => {
    const target = nodeIdx + delta;
    if (busy || target < 0 || target >= groupTree.length) return;
    const nextTree = [...groupTree];
    [nextTree[nodeIdx], nextTree[target]] = [nextTree[target], nextTree[nodeIdx]];
    await commitTreeOrder(nextTree);
  };

  const handleMoveChild = async (nodeIdx: number, childIdx: number, delta: -1 | 1) => {
    const node = groupTree[nodeIdx];
    const target = childIdx + delta;
    if (busy || !node || target < 0 || target >= node.children.length) return;
    const nextChildren = [...node.children];
    [nextChildren[childIdx], nextChildren[target]] = [nextChildren[target], nextChildren[childIdx]];
    const nextTree = groupTree.map((n, i) => (i === nodeIdx ? { ...n, children: nextChildren } : n));
    await commitTreeOrder(nextTree);
  };

  const handleDelete = async (id: string) => {
    if (busy) return;
    setBusy(true);
    try {
      await deleteGroup(id);
      setConfirmDeleteId(null);
      if (editingId === id) {
        setEditingId(null);
        setEditingName('');
      }
      if (createParentId === id) {
        setCreateParentId('');
      }
    } catch (err: any) {
      toast(err?.message || '删除分组失败', 'error');
    } finally {
      setBusy(false);
    }
  };

  const handleSaveMembers = async () => {
    if (!activePickerGroup || busy) return;
    setBusy(true);
    try {
      await setGroupMembers(activePickerGroup.id, Array.from(pickedIds));
      if (targetGroupId) {
        setOpen(false);
      } else {
        setMemberPickGroupId(null);
      }
    } catch (err: any) {
      toast(err?.message || '更新分组成员失败', 'error');
    } finally {
      setBusy(false);
    }
  };

  const togglePick = (id: string) => {
    setPickedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const selectAllFiltered = () => {
    setPickedIds((prev) => {
      const next = new Set(prev);
      for (const s of filteredCandidates) next.add(s.id);
      return next;
    });
  };

  const unselectAllFiltered = () => {
    setPickedIds((prev) => {
      const next = new Set(prev);
      for (const s of filteredCandidates) next.delete(s.id);
      return next;
    });
  };

  const renderColorSwatches = (value: string, onChange: (c: string) => void) => (
    <div className="flex flex-wrap items-center gap-1.5">
      <button
        type="button"
        onClick={() => onChange('')}
        title="无标识色"
        className={`h-4 rounded-full border px-1.5 text-[9px] transition ${
          !value
            ? 'border-sky-400 bg-sky-500/20 text-sky-200'
            : 'border-white/15 bg-white/[0.04] text-zinc-400 hover:text-zinc-200'
        }`}
      >
        无色
      </button>
      {GROUP_COLOR_PRESETS.map((hex) => {
        const selected = value.toUpperCase() === hex;
        return (
          <button
            key={hex}
            type="button"
            onClick={() => onChange(hex)}
            title={hex}
            style={{ backgroundColor: hex }}
            className={`h-4 w-4 rounded-full transition ${
              selected ? 'ring-2 ring-white ring-offset-2 ring-offset-[#141821] scale-110' : 'opacity-80 hover:opacity-100'
            }`}
          />
        );
      })}
    </div>
  );

  const renderGroupRow = (
    g: StreamerGroup,
    idx: number,
    siblingCount: number,
    childCount: number,
    onMoveUp: () => void,
    onMoveDown: () => void,
    isChild = false
  ) => {
    const stat = countByGroup.get(g.id) || { live: 0, total: 0 };
    const isDefault = g.id === 'default';
    const isEditing = editingId === g.id;
    const isConfirmDelete = confirmDeleteId === g.id;
    const hasChildren = childCount > 0;
    const canChangeParent = !isDefault && !hasChildren;

    return (
      <div
        key={g.id}
        className={`rounded-lg border px-3 py-2 transition ${
          isChild
            ? 'border-white/[0.06] bg-[#0B0D11]/85 hover:border-white/15'
            : 'border-white/[0.09] bg-[#0B0D11] hover:border-white/20'
        }`}
      >
        {isEditing ? (
          <div className="space-y-2">
            <div className="flex items-center gap-1.5">
              <input
                autoFocus
                value={editingName}
                onChange={(e) => setEditingName(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') {
                    e.preventDefault();
                    void handleSaveEdit(g, hasChildren);
                  }
                  if (e.key === 'Escape') {
                    setEditingId(null);
                    setEditingName('');
                  }
                }}
                maxLength={24}
                className="flex-1 rounded border border-sky-500/60 bg-[#141821] px-2.5 py-1 text-xs text-white focus:outline-none"
              />
              {canChangeParent ? (
                <select
                  value={editingParentId}
                  onChange={(e) => setEditingParentId(e.target.value)}
                  className="max-w-[130px] rounded border border-white/10 bg-[#141821] px-2 py-1 text-[11px] text-zinc-200 focus:border-sky-500/60 focus:outline-none"
                >
                  <option value="">设为一级分组</option>
                  {topLevelGroups
                    .filter((p) => p.id !== g.id)
                    .map((p) => (
                      <option key={p.id} value={p.id}>
                        归属: {p.name}
                      </option>
                    ))}
                </select>
              ) : hasChildren ? (
                <span className="shrink-0 rounded bg-white/[0.05] px-1.5 py-1 text-[10px] text-zinc-500">
                  含子分组
                </span>
              ) : null}
              <button
                type="button"
                disabled={busy || !editingName.trim()}
                onClick={() => void handleSaveEdit(g, hasChildren)}
                title="保存分组"
                className="rounded-md bg-emerald-500/20 p-1.5 text-emerald-300 hover:bg-emerald-500/30 disabled:opacity-40"
              >
                <Check className="h-3.5 w-3.5" />
              </button>
              <button
                type="button"
                onClick={() => {
                  setEditingId(null);
                  setEditingName('');
                }}
                title="取消"
                className="rounded-md bg-white/5 p-1.5 text-zinc-400 hover:bg-white/10 hover:text-white"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            </div>
            <div className="flex items-center justify-between gap-2">
              <span className="text-[10px] text-zinc-500">标识色:</span>
              {renderColorSwatches(editingColor, setEditingColor)}
            </div>
          </div>
        ) : isConfirmDelete ? (
          <div className="flex items-center justify-between gap-2">
            <div className="min-w-0 text-xs text-rose-300">
              <span>确认删除「{g.name}」？</span>
              {(hasChildren || stat.total > 0) && (
                <span className="ml-1 text-[10px] text-zinc-400">
                  （
                  {hasChildren ? `${childCount} 个子分组将转为一级分组` : ''}
                  {hasChildren && stat.total > 0 ? '，' : ''}
                  {stat.total > 0 ? `${stat.total} 位直属主播将移入默认分组` : ''}
                  ）
                </span>
              )}
            </div>
            <div className="flex shrink-0 items-center gap-1.5">
              <button
                type="button"
                disabled={busy}
                onClick={() => void handleDelete(g.id)}
                className="rounded-md bg-rose-500 px-2.5 py-1 text-[11px] font-semibold text-white hover:bg-rose-400 disabled:opacity-40"
              >
                确认删除
              </button>
              <button
                type="button"
                disabled={busy}
                onClick={() => setConfirmDeleteId(null)}
                className="rounded-md border border-white/10 px-2 py-1 text-[11px] text-zinc-300 hover:bg-white/10"
              >
                取消
              </button>
            </div>
          </div>
        ) : (
          <div className="flex items-center justify-between gap-2">
            <div className="flex min-w-0 items-center gap-2">
              {g.color && (
                <span
                  className="h-2.5 w-2.5 shrink-0 rounded-full"
                  style={{ backgroundColor: g.color }}
                />
              )}
              <span className="truncate text-xs font-medium text-zinc-100">{g.name}</span>
              {isDefault && (
                <span className="shrink-0 rounded bg-sky-500/15 px-1.5 py-0.5 text-[10px] font-medium text-sky-300">
                  默认
                </span>
              )}
              <span className="shrink-0 rounded-full bg-white/[0.06] px-2 py-0.5 text-[10px] tabular-nums text-zinc-400">
                {stat.live > 0 ? `${stat.live}/${stat.total} 人` : `${stat.total} 人`}
              </span>
            </div>

            <div className="flex shrink-0 items-center gap-0.5">
              {!isChild && (
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => {
                    setCreateParentId(g.id);
                    createInputRef.current?.focus();
                  }}
                  title={`在「${g.name}」下新建子分组`}
                  className="rounded p-1.5 text-zinc-400 hover:bg-white/10 hover:text-sky-300 disabled:opacity-40"
                >
                  <FolderPlus className="h-3.5 w-3.5" />
                </button>
              )}
              <button
                type="button"
                disabled={busy}
                onClick={() => enterMemberPicker(g.id)}
                title="批量勾选直属成员"
                className="mr-0.5 inline-flex items-center gap-1 rounded border border-white/10 bg-white/[0.04] px-2 py-1 text-[10px] font-medium text-sky-300 hover:bg-sky-500/20 disabled:opacity-40 transition"
              >
                <Users className="h-3 w-3" /> 选人
              </button>
              <button
                type="button"
                disabled={busy || idx === 0}
                onClick={onMoveUp}
                title="上移"
                className="rounded p-1.5 text-zinc-400 hover:bg-white/10 hover:text-white disabled:opacity-25"
              >
                <ArrowUp className="h-3.5 w-3.5" />
              </button>
              <button
                type="button"
                disabled={busy || idx === siblingCount - 1}
                onClick={onMoveDown}
                title="下移"
                className="rounded p-1.5 text-zinc-400 hover:bg-white/10 hover:text-white disabled:opacity-25"
              >
                <ArrowDown className="h-3.5 w-3.5" />
              </button>
              <button
                type="button"
                disabled={busy}
                onClick={() => {
                  setConfirmDeleteId(null);
                  setEditingId(g.id);
                  setEditingName(g.name);
                  setEditingParentId(g.parentId || '');
                  setEditingColor(g.color || '');
                }}
                title="编辑分组（名称 / 层级 / 颜色）"
                className="rounded p-1.5 text-zinc-400 hover:bg-white/10 hover:text-white disabled:opacity-40"
              >
                <Pencil className="h-3.5 w-3.5" />
              </button>
              <button
                type="button"
                disabled={busy || isDefault}
                onClick={() => {
                  setEditingId(null);
                  setConfirmDeleteId(g.id);
                }}
                title={isDefault ? '默认分组不可删除，仅支持改名与改色' : '删除分组'}
                className={`rounded p-1.5 transition ${
                  isDefault
                    ? 'cursor-not-allowed text-zinc-600 opacity-30'
                    : 'text-zinc-400 hover:bg-rose-500/20 hover:text-rose-400'
                }`}
              >
                <Trash2 className="h-3.5 w-3.5" />
              </button>
            </div>
          </div>
        )}
      </div>
    );
  };

  return (
    <div className="fixed inset-0 z-[90] flex items-center justify-center bg-black/70 backdrop-blur-sm p-4">
      <div className="w-full max-w-lg rounded-xl border border-white/10 bg-[#141821] shadow-2xl">
        {activePickerGroup ? (
          <>
            <div className="flex items-start justify-between border-b border-white/[0.08] px-5 py-3.5">
              <div className="min-w-0 space-y-0.5 pr-3">
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() => setMemberPickGroupId(null)}
                    title="返回分组管理列表"
                    className="inline-flex items-center gap-1 rounded-md border border-white/10 px-2 py-0.5 text-[11px] text-zinc-300 hover:bg-white/10 hover:text-white"
                  >
                    <ArrowLeft className="h-3 w-3" /> 返回
                  </button>
                  <h2 className="truncate text-sm font-semibold text-white">
                    批量勾选「{formatGroupLabel(groups, activePickerGroup.id)}」成员
                  </h2>
                  <span className="shrink-0 rounded-full bg-sky-500/20 px-2 py-0.5 text-[10px] font-medium text-sky-300 tabular-nums">
                    已选 {pickedIds.size} 人
                  </span>
                </div>
                <p className="text-[11px] text-zinc-400">
                  {activePickerGroup.id === 'default'
                    ? '勾选其他分组的主播可批量移入默认分组'
                    : '勾选即移入该分组，取消勾选将自动归回默认分组'}
                </p>
              </div>
              <button
                type="button"
                onClick={() => setOpen(false)}
                className="rounded p-1 text-zinc-400 hover:bg-white/10 hover:text-white"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <div className="space-y-3 p-5">
              {/* 搜索与平台/默认组筛选 */}
              <div className="space-y-2">
                <div className="relative">
                  <Search className="pointer-events-none absolute left-3 top-2.5 h-3.5 w-3.5 text-zinc-500" />
                  <input
                    autoFocus
                    value={memberSearch}
                    onChange={(e) => setMemberSearch(e.target.value)}
                    placeholder="搜索备注 / 昵称 / 房号…"
                    className="w-full rounded-lg border border-white/10 bg-[#0B0D11] py-2 pl-8 pr-8 text-xs text-white placeholder:text-zinc-500 focus:border-sky-500/70 focus:outline-none"
                  />
                  {memberSearch && (
                    <button
                      type="button"
                      onClick={() => setMemberSearch('')}
                      className="absolute right-2.5 top-2.5 text-zinc-500 hover:text-zinc-200"
                    >
                      <X className="h-3.5 w-3.5" />
                    </button>
                  )}
                </div>

                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex flex-wrap items-center gap-1">
                    {PLATFORM_FILTERS.map((opt) => {
                      const active = memberPlatform === opt.id;
                      return (
                        <button
                          key={opt.id}
                          type="button"
                          onClick={() => setMemberPlatform(opt.id)}
                          className={`inline-flex items-center gap-1 rounded-md border px-2 py-0.5 text-[10px] font-medium transition ${
                            active
                              ? 'border-sky-400/50 bg-sky-500/20 text-sky-200'
                              : 'border-white/10 bg-[#0B0D11] text-zinc-400 hover:text-zinc-200'
                          }`}
                        >
                          {opt.id !== 'all' && <PlatformIcon platform={opt.id} className="h-3 w-3" />}
                          <span>{opt.label}</span>
                        </button>
                      );
                    })}
                  </div>

                  <div className="flex items-center gap-1.5">
                    {activePickerGroup.id !== 'default' && (
                      <button
                        type="button"
                        onClick={() => setOnlyDefaultFilter((v) => !v)}
                        className={`rounded-md border px-2 py-0.5 text-[10px] font-medium transition ${
                          onlyDefaultFilter
                            ? 'border-amber-400/50 bg-amber-500/15 text-amber-300'
                            : 'border-white/10 bg-[#0B0D11] text-zinc-400 hover:text-zinc-200'
                        }`}
                      >
                        仅看默认组
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={selectAllFiltered}
                      className="rounded px-1.5 py-0.5 text-[10px] text-sky-400 hover:bg-white/10"
                    >
                      全选当前
                    </button>
                    <button
                      type="button"
                      onClick={unselectAllFiltered}
                      className="rounded px-1.5 py-0.5 text-[10px] text-zinc-400 hover:bg-white/10 hover:text-zinc-200"
                    >
                      取消当前
                    </button>
                  </div>
                </div>
              </div>

              {/* 候选主播勾选列表 */}
              <div className="max-h-[320px] space-y-1 overflow-y-auto rounded-lg border border-white/[0.08] bg-[#0B0D11] p-1.5">
                {filteredCandidates.length === 0 ? (
                  <div className="py-10 text-center text-xs text-zinc-500">暂无匹配的主播</div>
                ) : (
                  filteredCandidates.map((s) => {
                    const checked = pickedIds.has(s.id);
                    const meta = PLATFORM_META[s.platform];
                    const displayName = s.alias || s.name || s.roomId;
                    const curGid = validGroupIds.has(s.groupId) ? s.groupId : 'default';
                    const curGroupLabel = formatGroupLabel(groups, curGid);
                    const inOtherGroup = curGid !== activePickerGroup.id;

                    return (
                      <div
                        key={s.id}
                        onClick={() => togglePick(s.id)}
                        className={`flex cursor-pointer items-center gap-2.5 rounded-lg border px-2.5 py-1.5 transition ${
                          checked
                            ? 'border-sky-500/45 bg-sky-500/[0.1]'
                            : 'border-transparent bg-white/[0.02] hover:border-white/10 hover:bg-white/[0.05]'
                        }`}
                      >
                        <span
                          className={`flex h-4 w-4 shrink-0 items-center justify-center rounded border transition ${
                            checked
                              ? 'border-sky-400 bg-sky-500 text-white'
                              : 'border-white/25 bg-[#141821]'
                          }`}
                        >
                          {checked && <Check className="h-3 w-3 stroke-[2.5]" />}
                        </span>

                        <div className="relative h-8 w-8 shrink-0">
                          {s.avatar ? (
                            <img
                              src={proxiedImageUrl(s.avatar)}
                              alt={displayName}
                              className={`h-8 w-8 rounded-full object-cover ${s.isLive ? '' : 'grayscale opacity-60'}`}
                            />
                          ) : (
                            <div
                              className="flex h-8 w-8 items-center justify-center rounded-full text-[11px] font-bold text-white"
                              style={{ backgroundColor: `${meta.color}44` }}
                            >
                              {displayName.slice(0, 1)}
                            </div>
                          )}
                          <span
                            className={`absolute -bottom-0.5 -right-0.5 h-2.5 w-2.5 rounded-full border-2 border-[#0B0D11] ${
                              s.isLive ? 'bg-emerald-400' : s.isReplay ? 'bg-amber-400' : 'bg-zinc-600'
                            }`}
                          />
                        </div>

                        <div className="min-w-0 flex-1">
                          <div className="flex items-center gap-1.5">
                            <span className="truncate text-xs font-medium text-zinc-100">{displayName}</span>
                            <span
                              className="shrink-0 rounded px-1 py-[1px] text-[9px] font-bold"
                              style={{ backgroundColor: `${meta.color}24`, color: meta.color }}
                            >
                              {meta.shortLabel}
                            </span>
                            {inOtherGroup && (
                              <span className="shrink-0 truncate max-w-[130px] rounded bg-white/[0.06] px-1.5 py-[1px] text-[9px] text-zinc-400">
                                当前: {curGroupLabel}
                              </span>
                            )}
                          </div>
                          <div className="truncate text-[10px] text-zinc-500">
                            {s.isLive ? s.title || s.areaName || '直播中' : s.isReplay ? '轮播中' : '未开播'}
                          </div>
                        </div>
                      </div>
                    );
                  })
                )}
              </div>
            </div>

            <div className="flex items-center justify-end gap-2 border-t border-white/[0.08] px-5 py-3">
              <button
                type="button"
                disabled={busy}
                onClick={() => {
                  if (targetGroupId) setOpen(false);
                  else setMemberPickGroupId(null);
                }}
                className="rounded-lg border border-white/10 px-4 py-1.5 text-xs text-zinc-300 hover:bg-white/10"
              >
                {targetGroupId ? '取消' : '返回'}
              </button>
              <button
                type="button"
                disabled={busy}
                onClick={() => void handleSaveMembers()}
                className="flex items-center gap-1.5 rounded-lg bg-sky-500 px-4 py-1.5 text-xs font-semibold text-white hover:bg-sky-400 disabled:opacity-40 transition"
              >
                {busy && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                保存成员 ({pickedIds.size})
              </button>
            </div>
          </>
        ) : (
          <>
            <div className="flex items-start justify-between border-b border-white/[0.08] px-5 py-3.5">
              <div className="space-y-0.5 pr-3">
                <h2 className="text-sm font-semibold text-white">管理主播分组（支持两级子分组）</h2>
                <p className="text-[11px] text-zinc-400">
                  支持新建一级组或子分组、设置分组标识色、批量选人、调整顺序与安全删除
                </p>
              </div>
              <button
                type="button"
                onClick={() => setOpen(false)}
                className="rounded p-1 text-zinc-400 hover:bg-white/10 hover:text-white"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <div className="space-y-4 p-5">
              {/* 快速新建分组 / 子分组 */}
              <div className="space-y-2 rounded-lg border border-white/[0.07] bg-[#0B0D11]/70 p-2.5">
                <div className="flex gap-2">
                  <select
                    value={createParentId}
                    onChange={(e) => setCreateParentId(e.target.value)}
                    className="max-w-[140px] rounded-lg border border-white/10 bg-[#141821] px-2.5 py-2 text-xs text-zinc-200 focus:border-sky-500/70 focus:outline-none"
                  >
                    <option value="">一级分组</option>
                    {topLevelGroups.map((p) => (
                      <option key={p.id} value={p.id}>
                        子分组：{p.name}
                      </option>
                    ))}
                  </select>
                  <input
                    ref={createInputRef}
                    value={newName}
                    onChange={(e) => setNewName(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') {
                        e.preventDefault();
                        void handleCreate();
                      }
                    }}
                    maxLength={24}
                    placeholder={createParentId ? '输入子分组名称（最多24字）…' : '输入分组名称（最多24字）…'}
                    className="flex-1 rounded-lg border border-white/10 bg-[#141821] px-3 py-2 text-xs text-white placeholder:text-zinc-500 focus:border-sky-500/70 focus:outline-none"
                  />
                  <button
                    type="button"
                    onClick={() => void handleCreate()}
                    disabled={busy || !newName.trim()}
                    className="flex shrink-0 items-center gap-1 rounded-lg bg-sky-500 px-3 py-2 text-xs font-semibold text-white hover:bg-sky-400 disabled:opacity-40 transition"
                  >
                    {busy ? (
                      <Loader2 className="h-3.5 w-3.5 animate-spin" />
                    ) : (
                      <FolderPlus className="h-3.5 w-3.5" />
                    )}
                    新建
                  </button>
                </div>

                <div className="flex items-center justify-between gap-2 px-0.5">
                  <span className="text-[10px] text-zinc-500">可选标识色:</span>
                  {renderColorSwatches(createColor, setCreateColor)}
                </div>
              </div>

              {/* 树形两级分组列表 */}
              <div className="max-h-[340px] space-y-2 overflow-y-auto pr-0.5">
                {groupTree.map((node, nodeIdx) => (
                  <div key={node.group.id} className="space-y-1.5">
                    {renderGroupRow(
                      node.group,
                      nodeIdx,
                      groupTree.length,
                      node.children.length,
                      () => void handleMoveTopLevel(nodeIdx, -1),
                      () => void handleMoveTopLevel(nodeIdx, 1),
                      false
                    )}

                    {node.children.length > 0 && (
                      <div className="ml-4 space-y-1.5 border-l border-white/10 pl-2.5">
                        {node.children.map((child, childIdx) =>
                          renderGroupRow(
                            child,
                            childIdx,
                            node.children.length,
                            0,
                            () => void handleMoveChild(nodeIdx, childIdx, -1),
                            () => void handleMoveChild(nodeIdx, childIdx, 1),
                            true
                          )
                        )}
                      </div>
                    )}
                  </div>
                ))}
              </div>
            </div>

            <div className="flex justify-end border-t border-white/[0.08] px-5 py-3">
              <button
                type="button"
                onClick={() => setOpen(false)}
                className="rounded-lg bg-white/10 px-4 py-1.5 text-xs font-medium text-zinc-100 hover:bg-white/20 transition"
              >
                完成
              </button>
            </div>
          </>
        )}
      </div>
    </div>
  );
};
