import React, { useEffect, useRef, useState } from 'react';
import {
  Check,
  Link2,
  Loader2,
  Plus,
  Search,
  SlidersHorizontal,
  Sparkles,
  Users,
  X,
} from 'lucide-react';
import {
  PLATFORM_META,
  type ParsedTarget,
  type Platform,
  type Streamer,
  type StreamerSearchItem,
} from '../../shared/types';
import { buildGroupTree, flattenGroupsHierarchical } from '../../shared/groupTree';
import { api, proxiedImageUrl } from '../api/client';
import { useAppStore } from '../store/useAppStore';
import { PlatformIcon } from './PlatformIcon';

const SEARCH_PLATFORMS: Array<{ id: 'all' | Platform; label: string }> = [
  { id: 'all', label: '全部平台' },
  { id: 'bilibili', label: 'B站' },
  { id: 'douyu', label: '斗鱼' },
  { id: 'huya', label: '虎牙' },
  { id: 'youtube', label: '油管' },
];

const DIRECT_INPUT_RE = /^(https?:\/\/|(bili|bilibili|dy|douyu|hy|huya):)/i;

function formatViewers(num?: number): string {
  if (!num || num <= 0) return '';
  if (num >= 10000) return `${(num / 10000).toFixed(1)}万人气`;
  return `${num}人气`;
}

export const AddStreamerModal: React.FC = () => {
  const open = useAppStore((s) => s.addModalOpen);
  const editing = useAppStore((s) => s.editingStreamer);
  const groups = useAppStore((s) => s.groups);
  const streamers = useAppStore((s) => s.streamers);
  const selectedPlatform = useAppStore((s) => s.selectedPlatform);
  const setOpen = useAppStore((s) => s.setAddModalOpen);
  const setEditing = useAppStore((s) => s.setEditingStreamer);
  const addStreamer = useAppStore((s) => s.addStreamer);
  const updateStreamer = useAppStore((s) => s.updateStreamer);
  const addGroup = useAppStore((s) => s.addGroup);
  const setGroupManagerOpen = useAppStore((s) => s.setGroupManagerOpen);
  const toast = useAppStore((s) => s.toast);

  const isEditMode = Boolean(editing);
  const visible = open || isEditMode;

  const requestIdRef = useRef(0);

  const [activeTab, setActiveTab] = useState<'search' | 'link'>('search');
  const [url, setUrl] = useState('');
  const [alias, setAlias] = useState('');
  const [groupId, setGroupId] = useState('default');
  const [pinned, setPinned] = useState(false);
  const [notifyOnLive, setNotifyOnLive] = useState(true);

  const [parsing, setParsing] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [parsedTarget, setParsedTarget] = useState<ParsedTarget | null>(null);
  const [preview, setPreview] = useState<Partial<Streamer> | null>(null);
  const [parseWarning, setParseWarning] = useState<string | null>(null);

  const [searchQuery, setSearchQuery] = useState('');
  const [searchPlatform, setSearchPlatform] = useState<'all' | Platform>('all');
  const [searching, setSearching] = useState(false);
  const [hasSearched, setHasSearched] = useState(false);
  const [searchItems, setSearchItems] = useState<StreamerSearchItem[]>([]);
  const [searchErrors, setSearchErrors] = useState<Partial<Record<Platform, string>> | null>(null);
  const [selectedItem, setSelectedItem] = useState<StreamerSearchItem | null>(null);
  const [addingKey, setAddingKey] = useState<string | null>(null);
  const [creatingGroup, setCreatingGroup] = useState(false);
  const [newGroupName, setNewGroupName] = useState('');
  const [newGroupParentId, setNewGroupParentId] = useState('');
  const [savingGroup, setSavingGroup] = useState(false);

  const hierarchicalGroups = flattenGroupsHierarchical(groups);
  const topLevelGroups = buildGroupTree(groups).map((n) => n.group);

  useEffect(() => {
    if (editing) {
      setUrl(editing.url);
      setAlias(editing.alias || '');
      setGroupId(editing.groupId || 'default');
      setPinned(Boolean(editing.pinned));
      setNotifyOnLive(editing.notifyOnLive !== false);
      setParsedTarget(null);
      setPreview(null);
      setParseWarning(null);
      setActiveTab('link');
      setCreatingGroup(false);
      setNewGroupName('');
      setNewGroupParentId('');
      setSavingGroup(false);
    } else if (open) {
      requestIdRef.current += 1;
      setActiveTab('search');
      setUrl('');
      setAlias('');
      setGroupId(groups[0]?.id || 'default');
      setPinned(false);
      setNotifyOnLive(true);
      setParsedTarget(null);
      setPreview(null);
      setParseWarning(null);
      setSearchQuery('');
      setSearchPlatform(selectedPlatform);
      setSearching(false);
      setHasSearched(false);
      setSearchItems([]);
      setSearchErrors(null);
      setSelectedItem(null);
      setAddingKey(null);
      setCreatingGroup(false);
      setNewGroupName('');
      setNewGroupParentId('');
      setSavingGroup(false);
    }
  }, [open, editing]);

  useEffect(() => {
    if (visible && groups.length > 0 && !groups.some((g) => g.id === groupId)) {
      setGroupId(groups.some((g) => g.id === 'default') ? 'default' : groups[0].id);
    }
  }, [visible, groups, groupId]);

  if (!visible) return null;

  const close = () => {
    requestIdRef.current += 1;
    setOpen(false);
    setEditing(null);
  };

  const isAlreadyAdded = (item: StreamerSearchItem): boolean => {
    const targetId = item.roomId.toLowerCase();
    return streamers.some(
      (s) =>
        s.platform === item.platform &&
        (s.roomId.toLowerCase() === targetId ||
          (s.realRoomId ? s.realRoomId.toLowerCase() === targetId : false))
    );
  };

  const handleParse = async (value?: string) => {
    const targetUrl = (value ?? url).trim();
    if (!targetUrl) return;
    setParsing(true);
    setParseWarning(null);
    try {
      const res = await api.parseUrl(targetUrl);
      setParsedTarget(res.target);
      setPreview(res.preview);
      setParseWarning(res.warning || null);
    } catch (err: any) {
      setParsedTarget(null);
      setPreview(null);
      setParseWarning(err?.message || '链接解析失败');
    } finally {
      setParsing(false);
    }
  };

  const runSearch = async (rawQuery?: string, platformOverride?: 'all' | Platform) => {
    const q = (rawQuery ?? searchQuery).trim();
    if (!q) return;

    if (DIRECT_INPUT_RE.test(q)) {
      setActiveTab('link');
      setUrl(q);
      setSelectedItem(null);
      void handleParse(q);
      return;
    }

    const platform = platformOverride ?? searchPlatform;
    const reqId = ++requestIdRef.current;
    setSearching(true);
    setHasSearched(true);
    setSearchErrors(null);
    setSelectedItem(null);

    try {
      const res = await api.searchStreamers(q, platform);
      if (requestIdRef.current !== reqId) return;
      setSearchItems(res.items || []);
      setSearchErrors(res.errors || null);
    } catch (err: any) {
      if (requestIdRef.current !== reqId) return;
      setSearchItems([]);
      toast(err?.message || '搜索主播失败', 'error');
    } finally {
      if (requestIdRef.current === reqId) {
        setSearching(false);
      }
    }
  };

  const handleQuickAddItem = async (item: StreamerSearchItem) => {
    const key = `${item.platform}:${item.roomId}`;
    if (addingKey || isAlreadyAdded(item)) return;
    setAddingKey(key);
    try {
      await addStreamer({
        url: item.url,
        alias: alias.trim() || undefined,
        groupId,
        pinned,
        notifyOnLive,
      });
      setSelectedItem(item);
      setUrl(item.url);
    } catch (err: any) {
      toast(err?.message || '添加失败', 'error');
    } finally {
      setAddingKey(null);
    }
  };

  const handleInlineCreateGroup = async () => {
    const trimmed = newGroupName.trim();
    if (!trimmed || savingGroup) return;
    setSavingGroup(true);
    try {
      const created = await addGroup(
        trimmed,
        newGroupParentId ? { parentId: newGroupParentId } : undefined
      );
      setGroupId(created.id);
      setNewGroupName('');
      setNewGroupParentId('');
      setCreatingGroup(false);
    } catch (err: any) {
      toast(err?.message || '新建分组失败', 'error');
    } finally {
      setSavingGroup(false);
    }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setSubmitting(true);
    try {
      if (editing) {
        await updateStreamer(editing.id, { alias, groupId, pinned, notifyOnLive });
      } else {
        await addStreamer({ url, alias, groupId, pinned, notifyOnLive });
      }
      close();
    } catch (err: any) {
      toast(err?.message || '操作失败', 'error');
    } finally {
      setSubmitting(false);
    }
  };

  const submitDisabled =
    submitting ||
    (!isEditMode &&
      (activeTab === 'link'
        ? !url.trim()
        : !selectedItem || !url.trim() || isAlreadyAdded(selectedItem)));

  const errorEntries = searchErrors
    ? (Object.entries(searchErrors) as Array<[Platform, string]>).filter(([, msg]) => Boolean(msg))
    : [];

  return (
    <div className="fixed inset-0 z-[80] flex items-center justify-center bg-black/70 backdrop-blur-sm p-4">
      <div
        className={`w-full ${
          isEditMode ? 'max-w-md' : 'max-w-lg'
        } rounded-xl border border-white/10 bg-[#141821] shadow-2xl`}
      >
        <div className="flex items-center justify-between border-b border-white/[0.08] px-5 py-3.5">
          <div className="flex items-center gap-3">
            <h2 className="text-sm font-semibold text-white">
              {isEditMode ? '编辑主播信息' : '添加直播间 / 频道'}
            </h2>
            {!isEditMode && (
              <div className="flex items-center rounded-lg border border-white/10 bg-[#0B0D11] p-0.5">
                <button
                  type="button"
                  onClick={() => setActiveTab('search')}
                  className={`flex items-center gap-1 rounded-md px-2.5 py-1 text-[11px] font-medium transition ${
                    activeTab === 'search'
                      ? 'bg-sky-500/20 text-sky-300'
                      : 'text-zinc-400 hover:text-zinc-200'
                  }`}
                >
                  <Search className="h-3 w-3" /> 搜索主播
                </button>
                <button
                  type="button"
                  onClick={() => setActiveTab('link')}
                  className={`flex items-center gap-1 rounded-md px-2.5 py-1 text-[11px] font-medium transition ${
                    activeTab === 'link'
                      ? 'bg-sky-500/20 text-sky-300'
                      : 'text-zinc-400 hover:text-zinc-200'
                  }`}
                >
                  <Link2 className="h-3 w-3" /> 粘贴链接
                </button>
              </div>
            )}
          </div>
          <button
            type="button"
            onClick={close}
            className="rounded p-1 text-zinc-400 hover:bg-white/10 hover:text-white"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <form onSubmit={handleSubmit} className="space-y-4 p-5">
          {!isEditMode && activeTab === 'search' && (
            <div className="space-y-2.5">
              {/* 平台筛选胶囊 */}
              <div className="flex flex-wrap items-center gap-1.5">
                {SEARCH_PLATFORMS.map((opt) => {
                  const active = searchPlatform === opt.id;
                  const meta = opt.id === 'all' ? null : PLATFORM_META[opt.id];
                  return (
                    <button
                      key={opt.id}
                      type="button"
                      onClick={() => {
                        setSearchPlatform(opt.id);
                        if (searchQuery.trim()) {
                          void runSearch(searchQuery, opt.id);
                        }
                      }}
                      className={`flex items-center gap-1 rounded-full border px-2.5 py-1 text-[11px] font-medium transition ${
                        active
                          ? 'border-sky-400/50 bg-sky-500/20 text-sky-200'
                          : 'border-white/10 bg-[#0B0D11] text-zinc-400 hover:border-white/20 hover:text-zinc-200'
                      }`}
                    >
                      {opt.id !== 'all' && <PlatformIcon platform={opt.id} className="h-3.5 w-3.5" />}
                      <span style={active && meta ? { color: meta.color } : undefined}>{opt.label}</span>
                    </button>
                  );
                })}
              </div>

              {/* 搜索输入栏 */}
              <div className="flex gap-2">
                <div className="relative flex-1">
                  <Search className="pointer-events-none absolute left-3 top-2.5 h-3.5 w-3.5 text-zinc-500" />
                  <input
                    autoFocus
                    value={searchQuery}
                    onChange={(e) => setSearchQuery(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') {
                        e.preventDefault();
                        void runSearch();
                      }
                    }}
                    onPaste={(e) => {
                      const pasted = e.clipboardData.getData('text').trim();
                      if (pasted && DIRECT_INPUT_RE.test(pasted)) {
                        e.preventDefault();
                        void runSearch(pasted);
                      }
                    }}
                    placeholder="输入主播昵称或关键词搜索（也可直接粘贴链接）…"
                    className="w-full rounded-lg border border-white/10 bg-[#0B0D11] pl-8 pr-7 py-2 text-xs text-white placeholder:text-zinc-500 focus:border-sky-500/70 focus:outline-none"
                  />
                  {searchQuery && (
                    <button
                      type="button"
                      onClick={() => {
                        setSearchQuery('');
                        setSearchItems([]);
                        setHasSearched(false);
                        setSearchErrors(null);
                        setSelectedItem(null);
                      }}
                      className="absolute right-2 top-2.5 text-zinc-500 hover:text-zinc-200"
                    >
                      <X className="h-3.5 w-3.5" />
                    </button>
                  )}
                </div>
                <button
                  type="button"
                  onClick={() => void runSearch()}
                  disabled={searching || !searchQuery.trim()}
                  className="flex shrink-0 items-center gap-1 rounded-lg bg-sky-500 px-3.5 py-2 text-xs font-semibold text-white hover:bg-sky-400 disabled:opacity-40 transition"
                >
                  {searching ? (
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  ) : (
                    <Search className="h-3.5 w-3.5" />
                  )}
                  搜索
                </button>
              </div>

              {/* 平台局部提示（如未配代理导致油管搜索超时） */}
              {errorEntries.length > 0 && (
                <div className="flex flex-wrap gap-1.5">
                  {errorEntries.map(([plat, msg]) => (
                    <span
                      key={plat}
                      className="rounded border border-amber-500/30 bg-amber-500/10 px-2 py-0.5 text-[10px] text-amber-300"
                    >
                      {PLATFORM_META[plat].label}：{msg}
                    </span>
                  ))}
                </div>
              )}

              {/* 搜索结果列表 */}
              <div className="max-h-[260px] overflow-y-auto rounded-lg border border-white/[0.08] bg-[#0B0D11] p-1.5 space-y-1">
                {searching ? (
                  <div className="flex h-28 flex-col items-center justify-center gap-2 text-xs text-zinc-400">
                    <Loader2 className="h-5 w-5 animate-spin text-sky-400" />
                    <span>正在全网检索主播与频道…</span>
                  </div>
                ) : searchItems.length > 0 ? (
                  searchItems.map((item) => {
                    const key = `${item.platform}:${item.roomId}`;
                    const meta = PLATFORM_META[item.platform];
                    const added = isAlreadyAdded(item);
                    const isSelected =
                      selectedItem?.platform === item.platform &&
                      selectedItem.roomId === item.roomId;
                    const isAdding = addingKey === key;

                    return (
                      <div
                        key={key}
                        onClick={() => {
                          setSelectedItem(item);
                          setUrl(item.url);
                        }}
                        className={`flex cursor-pointer items-center gap-2.5 rounded-lg border p-2 transition ${
                          isSelected
                            ? 'border-sky-400/60 bg-sky-500/[0.12]'
                            : 'border-transparent bg-white/[0.02] hover:border-white/10 hover:bg-white/[0.05]'
                        }`}
                      >
                        <div className="relative h-9 w-9 shrink-0">
                          {item.avatar ? (
                            <img
                              src={proxiedImageUrl(item.avatar)}
                              alt={item.name}
                              className="h-9 w-9 rounded-full object-cover"
                            />
                          ) : (
                            <div
                              className="flex h-9 w-9 items-center justify-center rounded-full text-xs font-bold text-white"
                              style={{ backgroundColor: `${meta.color}44` }}
                            >
                              {item.name.slice(0, 1)}
                            </div>
                          )}
                          {item.isLive && (
                            <span
                              title="正在直播"
                              className="absolute -bottom-0.5 -right-0.5 h-3 w-3 rounded-full border-2 border-[#0B0D11] bg-emerald-400"
                            />
                          )}
                        </div>

                        <div className="min-w-0 flex-1">
                          <div className="flex items-center gap-1.5 min-w-0">
                            <span
                              className="shrink-0 rounded px-1.5 py-0.5 text-[10px] font-bold"
                              style={{ backgroundColor: `${meta.color}26`, color: meta.color }}
                            >
                              {meta.shortLabel}
                            </span>
                            <span className="truncate text-xs font-semibold text-zinc-100">
                              {item.name}
                            </span>
                            {item.isLive && (
                              <span className="shrink-0 rounded-full bg-emerald-500/20 px-1.5 py-0.5 text-[9px] font-medium text-emerald-300">
                                直播中
                              </span>
                            )}
                            {item.areaName && (
                              <span className="hidden sm:inline truncate text-[10px] text-zinc-500">
                                {item.areaName}
                              </span>
                            )}
                          </div>
                          <div className="mt-0.5 flex items-center gap-2 text-[10px] text-zinc-400">
                            <span className="truncate">
                              {item.title || `房号/频道: ${item.roomId}`}
                            </span>
                            {item.viewers ? (
                              <span className="inline-flex shrink-0 items-center gap-0.5 tabular-nums text-zinc-500">
                                <Users className="h-2.5 w-2.5" />
                                {formatViewers(item.viewers)}
                              </span>
                            ) : item.followersText ? (
                              <span className="shrink-0 tabular-nums text-zinc-500">
                                {item.followersText}
                              </span>
                            ) : null}
                            <span className="shrink-0 text-zinc-600 tabular-nums">
                              ID: {item.roomId}
                            </span>
                          </div>
                        </div>

                        <div className="shrink-0" onClick={(e) => e.stopPropagation()}>
                          {added ? (
                            <span className="inline-flex items-center gap-1 rounded-md border border-emerald-500/25 bg-emerald-500/10 px-2 py-1 text-[11px] font-medium text-emerald-300">
                              <Check className="h-3 w-3" /> 已添加
                            </span>
                          ) : (
                            <button
                              type="button"
                              disabled={Boolean(addingKey)}
                              onClick={() => void handleQuickAddItem(item)}
                              className="inline-flex items-center gap-1 rounded-md bg-sky-500/20 px-2.5 py-1 text-[11px] font-semibold text-sky-300 hover:bg-sky-500 hover:text-white disabled:opacity-40 transition"
                            >
                              {isAdding ? (
                                <Loader2 className="h-3 w-3 animate-spin" />
                              ) : (
                                <Plus className="h-3 w-3" />
                              )}
                              添加
                            </button>
                          )}
                        </div>
                      </div>
                    );
                  })
                ) : (
                  <div className="flex h-24 flex-col items-center justify-center gap-1 px-4 text-center text-[11px] text-zinc-500">
                    {hasSearched ? (
                      <>
                        <span>未找到与「{searchQuery}」匹配的主播或频道</span>
                        <span className="text-[10px] text-zinc-600">
                          可尝试更换关键词，或切换到「粘贴链接」直接输入房号 / 链接
                        </span>
                      </>
                    ) : (
                      <span>支持按昵称/关键词同时搜索 B站 / 斗鱼 / 虎牙 / YouTube</span>
                    )}
                  </div>
                )}
              </div>
            </div>
          )}

          {!isEditMode && activeTab === 'link' && (
            <div className="space-y-2">
              <label className="text-xs font-medium text-zinc-300">粘贴链接或频道 @handle</label>
              <div className="flex gap-2">
                <input
                  autoFocus
                  value={url}
                  onChange={(e) => setUrl(e.target.value)}
                  onPaste={(e) => {
                    const text = e.clipboardData.getData('text');
                    if (text) window.setTimeout(() => void handleParse(text), 60);
                  }}
                  placeholder="https://live.bilibili.com/... / douyu / huya / @handle"
                  className="flex-1 rounded-lg border border-white/10 bg-[#0B0D11] px-3 py-2 text-xs text-white placeholder:text-zinc-500 focus:border-sky-500/70 focus:outline-none"
                />
                <button
                  type="button"
                  onClick={() => void handleParse()}
                  disabled={parsing || !url.trim()}
                  className="flex items-center gap-1 rounded-lg border border-white/10 bg-white/10 px-3 py-2 text-xs font-medium text-zinc-100 hover:bg-white/20 disabled:opacity-40"
                >
                  {parsing ? (
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  ) : (
                    <Sparkles className="h-3.5 w-3.5" />
                  )}
                  识别
                </button>
              </div>
              <p className="text-[11px] text-zinc-500">
                也支持简写：<code className="text-zinc-400">bili:房号</code>、
                <code className="text-zinc-400">dy:房号</code>、
                <code className="text-zinc-400">hy:房号</code>、
                <code className="text-zinc-400">@油管频道</code>
              </p>

              {parsedTarget && (
                <div className="flex items-center gap-3 rounded-lg border border-white/10 bg-[#0B0D11] p-2.5">
                  {preview?.avatar ? (
                    <img
                      src={proxiedImageUrl(preview.avatar)}
                      alt=""
                      className="h-10 w-10 rounded-full object-cover"
                    />
                  ) : (
                    <div
                      className="flex h-10 w-10 items-center justify-center rounded-full text-xs font-bold text-white"
                      style={{
                        backgroundColor: `${PLATFORM_META[parsedTarget.platform].color}44`,
                      }}
                    >
                      {PLATFORM_META[parsedTarget.platform].shortLabel}
                    </div>
                  )}
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-1.5">
                      <span
                        className="rounded px-1.5 py-0.5 text-[10px] font-bold"
                        style={{
                          backgroundColor: `${PLATFORM_META[parsedTarget.platform].color}25`,
                          color: PLATFORM_META[parsedTarget.platform].color,
                        }}
                      >
                        {PLATFORM_META[parsedTarget.platform].label}
                      </span>
                      <span className="truncate text-xs font-semibold text-white">
                        {preview?.name || parsedTarget.roomId}
                      </span>
                      {preview && (
                        <span
                          className={`rounded-full px-1.5 py-0.5 text-[10px] ${
                            preview.isLive
                              ? 'bg-emerald-500/20 text-emerald-400'
                              : 'bg-zinc-700/50 text-zinc-400'
                          }`}
                        >
                          {preview.isLive ? '直播中' : '未开播'}
                        </span>
                      )}
                    </div>
                    <div className="mt-0.5 truncate text-[11px] text-zinc-400">
                      {preview?.title || parsedTarget.canonicalUrl}
                    </div>
                  </div>
                </div>
              )}

              {parseWarning && (
                <div className="rounded-md bg-amber-500/10 px-2.5 py-1.5 text-[11px] text-amber-300">
                  {parseWarning}
                </div>
              )}
            </div>
          )}

          <div className="grid grid-cols-2 gap-3">
            <div className="space-y-1.5">
              <label className="text-xs font-medium text-zinc-300">自定义备注</label>
              <input
                value={alias}
                onChange={(e) => setAlias(e.target.value)}
                placeholder="如：大B老头"
                className="w-full rounded-lg border border-white/10 bg-[#0B0D11] px-3 py-2 text-xs text-white placeholder:text-zinc-500 focus:border-sky-500/70 focus:outline-none"
              />
            </div>

            <div className="space-y-1.5">
              <div className="flex items-center justify-between gap-2">
                <label className="text-xs font-medium text-zinc-300">所属分组</label>
                <div className="flex items-center gap-1">
                  <button
                    type="button"
                    onClick={() => setCreatingGroup((v) => !v)}
                    className={`inline-flex items-center gap-0.5 rounded px-1.5 py-0.5 text-[10px] font-medium transition ${
                      creatingGroup
                        ? 'bg-sky-500/20 text-sky-300'
                        : 'text-sky-400 hover:bg-white/10 hover:text-sky-300'
                    }`}
                  >
                    <Plus className="h-2.5 w-2.5" /> 新建
                  </button>
                  <button
                    type="button"
                    onClick={() => setGroupManagerOpen(true)}
                    className="inline-flex items-center gap-0.5 rounded px-1.5 py-0.5 text-[10px] font-medium text-zinc-400 hover:bg-white/10 hover:text-zinc-200 transition"
                  >
                    <SlidersHorizontal className="h-2.5 w-2.5" /> 管理
                  </button>
                </div>
              </div>
              <select
                value={groupId}
                onChange={(e) => setGroupId(e.target.value)}
                className="w-full rounded-lg border border-white/10 bg-[#0B0D11] px-3 py-2 text-xs text-white focus:border-sky-500/70 focus:outline-none"
              >
                {hierarchicalGroups.map(({ group: g, depth }) => (
                  <option key={g.id} value={g.id}>
                    {depth === 1 ? `　└ ${g.name}` : g.name}
                  </option>
                ))}
              </select>
            </div>
          </div>

          {creatingGroup && (
            <div className="flex flex-wrap items-center gap-2 rounded-lg border border-sky-500/25 bg-[#0B0D11] p-2">
              <select
                value={newGroupParentId}
                onChange={(e) => setNewGroupParentId(e.target.value)}
                className="max-w-[130px] rounded-md border border-white/10 bg-[#141821] px-2 py-1.5 text-[11px] text-zinc-200 focus:border-sky-500/70 focus:outline-none"
              >
                <option value="">一级分组</option>
                {topLevelGroups.map((p) => (
                  <option key={p.id} value={p.id}>
                    子分组：{p.name}
                  </option>
                ))}
              </select>
              <input
                autoFocus
                value={newGroupName}
                onChange={(e) => setNewGroupName(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') {
                    e.preventDefault();
                    void handleInlineCreateGroup();
                  }
                  if (e.key === 'Escape') {
                    setCreatingGroup(false);
                    setNewGroupName('');
                    setNewGroupParentId('');
                  }
                }}
                maxLength={24}
                placeholder="输入新分组名称，回车新建并选中…"
                className="min-w-[140px] flex-1 rounded-md border border-white/10 bg-[#141821] px-2.5 py-1.5 text-xs text-white placeholder:text-zinc-500 focus:border-sky-500/70 focus:outline-none"
              />
              <button
                type="button"
                disabled={savingGroup || !newGroupName.trim()}
                onClick={() => void handleInlineCreateGroup()}
                className="flex shrink-0 items-center gap-1 rounded-md bg-sky-500 px-2.5 py-1.5 text-[11px] font-semibold text-white hover:bg-sky-400 disabled:opacity-40"
              >
                {savingGroup ? <Loader2 className="h-3 w-3 animate-spin" /> : <Check className="h-3 w-3" />}
                创建并选中
              </button>
              <button
                type="button"
                onClick={() => {
                  setCreatingGroup(false);
                  setNewGroupName('');
                  setNewGroupParentId('');
                }}
                className="rounded-md px-2 py-1.5 text-[11px] text-zinc-400 hover:bg-white/10 hover:text-zinc-200"
              >
                取消
              </button>
            </div>
          )}

          <div className="flex items-center gap-6 pt-1 text-xs text-zinc-300">
            <label className="flex cursor-pointer items-center gap-2">
              <input
                type="checkbox"
                checked={pinned}
                onChange={(e) => setPinned(e.target.checked)}
                className="accent-sky-500"
              />
              置顶显示
            </label>
            <label className="flex cursor-pointer items-center gap-2">
              <input
                type="checkbox"
                checked={notifyOnLive}
                onChange={(e) => setNotifyOnLive(e.target.checked)}
                className="accent-sky-500"
              />
              开播桌面提醒
            </label>
          </div>

          <div className="flex justify-end gap-2 border-t border-white/[0.08] pt-4">
            <button
              type="button"
              onClick={close}
              className="rounded-lg border border-white/10 px-4 py-1.5 text-xs text-zinc-300 hover:bg-white/10"
            >
              取消
            </button>
            <button
              type="submit"
              disabled={submitDisabled}
              className="flex items-center gap-1.5 rounded-lg bg-sky-500 px-4 py-1.5 text-xs font-semibold text-white hover:bg-sky-400 disabled:opacity-40"
            >
              {submitting && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
              {isEditMode ? '保存修改' : '确认添加'}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
};
