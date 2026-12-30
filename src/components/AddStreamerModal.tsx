import React, { useEffect, useState } from 'react';
import { Loader2, Sparkles, X } from 'lucide-react';
import { PLATFORM_META, type ParsedTarget, type Streamer } from '../../shared/types';
import { api, proxiedImageUrl } from '../api/client';
import { useAppStore } from '../store/useAppStore';

export const AddStreamerModal: React.FC = () => {
  const open = useAppStore((s) => s.addModalOpen);
  const editing = useAppStore((s) => s.editingStreamer);
  const groups = useAppStore((s) => s.groups);
  const setOpen = useAppStore((s) => s.setAddModalOpen);
  const setEditing = useAppStore((s) => s.setEditingStreamer);
  const addStreamer = useAppStore((s) => s.addStreamer);
  const updateStreamer = useAppStore((s) => s.updateStreamer);
  const toast = useAppStore((s) => s.toast);

  const isEditMode = Boolean(editing);
  const visible = open || isEditMode;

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
    } else if (open) {
      setUrl('');
      setAlias('');
      setGroupId(groups[0]?.id || 'default');
      setPinned(false);
      setNotifyOnLive(true);
      setParsedTarget(null);
      setPreview(null);
      setParseWarning(null);
    }
  }, [open, editing]);

  if (!visible) return null;

  const close = () => {
    setOpen(false);
    setEditing(null);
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

  return (
    <div className="fixed inset-0 z-[80] flex items-center justify-center bg-black/70 backdrop-blur-sm p-4">
      <div className="w-full max-w-md rounded-xl border border-white/10 bg-[#141821] shadow-2xl">
        <div className="flex items-center justify-between border-b border-white/[0.08] px-5 py-3.5">
          <h2 className="text-sm font-semibold text-white">
            {isEditMode ? '编辑主播信息' : '添加直播间 / 频道'}
          </h2>
          <button onClick={close} className="rounded p-1 text-zinc-400 hover:bg-white/10 hover:text-white">
            <X className="h-4 w-4" />
          </button>
        </div>

        <form onSubmit={handleSubmit} className="space-y-4 p-5">
          {!isEditMode && (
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
                  {parsing ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Sparkles className="h-3.5 w-3.5" />}
                  识别
                </button>
              </div>
              <p className="text-[11px] text-zinc-500">
                也支持简写：<code className="text-zinc-400">bili:房号</code>、<code className="text-zinc-400">dy:房号</code>、<code className="text-zinc-400">hy:房号</code>、<code className="text-zinc-400">@油管频道</code>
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
                      style={{ backgroundColor: `${PLATFORM_META[parsedTarget.platform].color}44` }}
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
                            preview.isLive ? 'bg-emerald-500/20 text-emerald-400' : 'bg-zinc-700/50 text-zinc-400'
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
              <label className="text-xs font-medium text-zinc-300">所属分组</label>
              <select
                value={groupId}
                onChange={(e) => setGroupId(e.target.value)}
                className="w-full rounded-lg border border-white/10 bg-[#0B0D11] px-3 py-2 text-xs text-white focus:border-sky-500/70 focus:outline-none"
              >
                {groups.map((g) => (
                  <option key={g.id} value={g.id}>
                    {g.name}
                  </option>
                ))}
              </select>
            </div>
          </div>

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
              disabled={submitting || (!isEditMode && !url.trim())}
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
