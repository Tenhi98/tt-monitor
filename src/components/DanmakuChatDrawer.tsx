import React, { useEffect, useRef, useState } from 'react';
import {
  ArrowDown,
  Clock,
  Crown,
  ExternalLink,
  MessageCircle,
  RefreshCw,
  Send,
  ShieldCheck,
  Trophy,
  X,
} from 'lucide-react';
import type { DanmakuMessage, RoomRankInfo, Streamer } from '../../shared/types';
import {
  api,
  openPlatformChatWindow,
  proxiedImageUrl,
  triggerPlatformLogin,
} from '../api/client';
import { useAppStore } from '../store/useAppStore';

interface DanmakuChatDrawerProps {
  streamer: Streamer;
  realRoomId?: string;
  roomKey: string;
  messages: DanmakuMessage[];
  status?: 'connected' | 'unavailable' | 'closed';
  pureMode: boolean;
  watchMinutes: number;
  onClose: () => void;
}

const GUARD_LABELS: Record<number, { label: string; color: string }> = {
  1: { label: '总督', color: '#FF4D4F' },
  2: { label: '提督', color: '#B37FEB' },
  3: { label: '舰长', color: '#38BDF8' },
};

function formatScore(num: number): string {
  if (!num) return '0';
  if (num >= 10000) return `${(num / 10000).toFixed(1)}万`;
  return String(num);
}

function formatWatchDuration(mins: number): string {
  if (mins < 60) return `${mins} 分钟`;
  const h = Math.floor(mins / 60);
  const m = mins % 60;
  return m > 0 ? `${h} 小时 ${m} 分钟` : `${h} 小时`;
}

export const DanmakuChatDrawer: React.FC<DanmakuChatDrawerProps> = ({
  streamer,
  realRoomId,
  roomKey,
  messages,
  status,
  pureMode,
  watchMinutes,
  onClose,
}) => {
  const wsRank = useAppStore((s) => s.roomRanks[roomKey]);
  const appendLocalDanmaku = useAppStore((s) => s.appendLocalDanmaku);
  const reloadSettings = useAppStore((s) => s.reloadSettings);
  const toast = useAppStore((s) => s.toast);

  const listRef = useRef<HTMLDivElement | null>(null);
  const [activeTab, setActiveTab] = useState<'chat' | 'rank'>('chat');
  const [autoScroll, setAutoScroll] = useState(true);

  // 发弹幕状态
  const [draft, setDraft] = useState('');
  const [sending, setSending] = useState(false);
  const [sendHint, setSendHint] = useState<{ text: string; fallbackOfficial?: boolean } | null>(null);

  // 贡献榜状态
  const [fetchedRank, setFetchedRank] = useState<RoomRankInfo | null>(null);
  const [rankLoading, setRankLoading] = useState(false);
  const [rankError, setRankError] = useState<string | null>(null);

  const rankData = streamer.platform === 'douyu' ? wsRank || fetchedRank : fetchedRank || wsRank;

  useEffect(() => {
    if (activeTab !== 'chat' || !autoScroll || !listRef.current) return;
    listRef.current.scrollTop = listRef.current.scrollHeight;
  }, [messages.length, autoScroll, activeTab]);

  const loadRank = async (force = false) => {
    setRankLoading(true);
    setRankError(null);
    try {
      const data = await api.getRoomRank(streamer.platform, realRoomId || streamer.roomId, force);
      setFetchedRank(data);
    } catch (err: any) {
      setRankError(err?.message || '获取贡献榜失败');
    } finally {
      setRankLoading(false);
    }
  };

  useEffect(() => {
    if (activeTab !== 'rank') return;
    void loadRank(false);
    const timer = window.setInterval(() => void loadRank(false), 30_000);
    return () => window.clearInterval(timer);
  }, [activeTab, streamer.platform, streamer.roomId, realRoomId]);

  const handleScroll = () => {
    const el = listRef.current;
    if (!el) return;
    const distanceToBottom = el.scrollHeight - el.scrollTop - el.clientHeight;
    setAutoScroll(distanceToBottom < 48);
  };

  const scrollToLatest = () => {
    const el = listRef.current;
    if (!el) return;
    el.scrollTop = el.scrollHeight;
    setAutoScroll(true);
  };

  const handleSend = async (e?: React.FormEvent) => {
    e?.preventDefault();
    const text = draft.trim();
    if (!text || sending) return;
    setSending(true);
    setSendHint(null);
    try {
      const res = await api.sendDanmaku({
        platform: streamer.platform,
        roomId: streamer.roomId,
        realRoomId: realRoomId || streamer.realRoomId || streamer.roomId,
        message: text,
      });
      if (res.ok) {
        setDraft('');
        appendLocalDanmaku(roomKey, {
          id: `self-${Date.now()}`,
          roomKey,
          platform: streamer.platform,
          author: '我',
          text,
          color: '#38bdf8',
          timestamp: Date.now(),
          isSelf: true,
        });
        toast('弹幕已发送', 'success');
      } else {
        setSendHint({
          text: res.message || '发送失败',
          fallbackOfficial: res.fallbackOfficial,
        });
      }
    } catch (err: any) {
      setSendHint({ text: err?.message || '发送请求失败' });
    } finally {
      setSending(false);
    }
  };

  const handleQuickLogin = async () => {
    const res = await triggerPlatformLogin(streamer.platform);
    if (res.ok) {
      await reloadSettings();
      setSendHint(null);
      toast('登录成功，凭证已加密保存', 'success');
    } else if (res.error) {
      toast(res.error, 'error');
    }
  };

  const handleOpenOfficialChat = () => {
    openPlatformChatWindow(
      streamer.platform,
      streamer.url,
      `${streamer.alias || streamer.name} - 官方互动小窗`
    );
  };

  const statusMeta =
    status === 'connected'
      ? { color: 'bg-emerald-400', label: '已连接' }
      : status === 'unavailable'
        ? { color: 'bg-amber-400', label: '暂不可用' }
        : { color: 'bg-zinc-500', label: '等待连接' };

  const maxLen = streamer.platform === 'bilibili' ? 30 : 50;

  return (
    <aside
      className="relative z-30 flex h-full w-[268px] shrink-0 flex-col border-l border-white/10 bg-[#0D1016]/95 text-xs select-text"
      onClick={(e) => e.stopPropagation()}
      onDoubleClick={(e) => e.stopPropagation()}
      onPointerDown={(e) => e.stopPropagation()}
      onMouseDown={(e) => e.stopPropagation()}
    >
      {/* 顶栏双 Tab：实时弹幕 | 贡献榜 */}
      <div className="flex shrink-0 items-center justify-between border-b border-white/[0.08] px-2 py-1.5">
        <div className="flex items-center gap-1 rounded-md bg-white/[0.04] p-0.5">
          <button
            onClick={() => setActiveTab('chat')}
            className={`flex items-center gap-1 rounded px-2 py-1 text-[11px] font-medium transition ${
              activeTab === 'chat' ? 'bg-sky-500/25 text-sky-300' : 'text-zinc-400 hover:text-zinc-200'
            }`}
          >
            <MessageCircle className="h-3 w-3" />
            <span>弹幕</span>
            <span
              className={`h-1.5 w-1.5 rounded-full ${statusMeta.color}`}
              title={`弹幕状态：${statusMeta.label}`}
            />
          </button>
          <button
            onClick={() => setActiveTab('rank')}
            className={`flex items-center gap-1 rounded px-2 py-1 text-[11px] font-medium transition ${
              activeTab === 'rank' ? 'bg-amber-500/25 text-amber-300' : 'text-zinc-400 hover:text-zinc-200'
            }`}
          >
            <Trophy className="h-3 w-3" />
            <span>贡献榜</span>
            {rankData?.onlineCount ? (
              <span className="rounded bg-white/10 px-1 text-[9px] tabular-nums text-zinc-200">
                {formatScore(rankData.onlineCount)}
              </span>
            ) : null}
          </button>
        </div>

        <div className="flex items-center gap-1">
          {pureMode && activeTab === 'chat' && (
            <span
              className="inline-flex items-center rounded bg-emerald-500/15 p-1 text-emerald-300"
              title="纯净模式已开启，自动过滤广告/礼物/进场消息"
            >
              <ShieldCheck className="h-3 w-3" />
            </span>
          )}
          <button
            onClick={onClose}
            title="收起互动栏"
            className="rounded p-1 text-zinc-400 hover:bg-white/10 hover:text-white transition"
          >
            <X className="h-3.5 w-3.5" />
          </button>
        </div>
      </div>

      {/* Tab 1：实时弹幕 + 原生发弹幕框 */}
      {activeTab === 'chat' ? (
        <>
          <div className="relative flex-1 min-h-0">
            <div
              ref={listRef}
              onScroll={handleScroll}
              className="h-full overflow-y-auto px-3 py-2 space-y-1.5 leading-relaxed"
            >
              {messages.length === 0 ? (
                <div className="flex h-full flex-col items-center justify-center px-4 text-center text-zinc-500 gap-1.5">
                  <MessageCircle className="h-6 w-6 opacity-30" />
                  <span className="text-[11px]">
                    {status === 'unavailable'
                      ? '弹幕服务暂不可用，不影响观看直播'
                      : '等待弹幕进入…'}
                  </span>
                </div>
              ) : (
                messages.map((msg) => (
                  <div
                    key={msg.id}
                    className={`break-words text-[12px] ${
                      msg.isSelf ? 'rounded bg-sky-500/10 px-1.5 py-0.5' : ''
                    }`}
                  >
                    <span
                      className={`mr-1.5 font-medium ${
                        msg.isSelf ? 'text-sky-300' : 'text-zinc-400'
                      }`}
                    >
                      {msg.isSelf ? '我' : msg.author}:
                    </span>
                    <span style={{ color: msg.color && msg.color !== '#000000' ? msg.color : '#e4e4e7' }}>
                      {msg.text}
                    </span>
                  </div>
                ))
              )}
            </div>

            {!autoScroll && messages.length > 0 && (
              <button
                onClick={scrollToLatest}
                className="absolute bottom-2 left-1/2 -translate-x-1/2 flex items-center gap-1 rounded-full border border-sky-400/40 bg-[#141A26]/95 px-2.5 py-1 text-[11px] font-medium text-sky-300 shadow-lg backdrop-blur hover:bg-sky-500/20 transition"
              >
                <ArrowDown className="h-3 w-3" /> 回到最新
              </button>
            )}
          </div>

          {/* 发弹幕提示 / 扫码登录 / 官方小窗快捷入口 */}
          {sendHint && (
            <div className="shrink-0 border-t border-amber-500/20 bg-amber-500/10 px-2.5 py-1.5 text-[11px] text-amber-200 space-y-1">
              <div className="leading-snug">{sendHint.text}</div>
              <div className="flex items-center gap-1.5">
                {window.electronAPI?.isElectron && streamer.platform !== 'huya' && (
                  <button
                    onClick={() => void handleQuickLogin()}
                    className="rounded bg-sky-500/80 px-2 py-0.5 text-[10px] font-medium text-white hover:bg-sky-400"
                  >
                    扫码登录
                  </button>
                )}
                {sendHint.fallbackOfficial && (
                  <button
                    onClick={handleOpenOfficialChat}
                    className="inline-flex items-center gap-1 rounded bg-white/15 px-2 py-0.5 text-[10px] font-medium text-zinc-100 hover:bg-white/25"
                  >
                    <ExternalLink className="h-2.5 w-2.5" /> 官方互动小窗
                  </button>
                )}
              </div>
            </div>
          )}

          {/* 底部发弹幕输入框 */}
          <form
            onSubmit={(e) => void handleSend(e)}
            className="shrink-0 border-t border-white/[0.08] bg-[#10141C] p-2 space-y-1.5"
          >
            <div className="flex items-center gap-1.5">
              <input
                value={draft}
                onChange={(e) => setDraft(e.target.value)}
                maxLength={maxLen}
                placeholder={
                  streamer.platform === 'huya'
                    ? '点右侧图标打开虎牙互动窗发弹幕'
                    : '发送弹幕，回车直发…'
                }
                disabled={sending || streamer.platform === 'huya'}
                className="min-w-0 flex-1 rounded-md border border-white/10 bg-[#0B0D11] px-2.5 py-1.5 text-[11px] text-white placeholder:text-zinc-500 focus:border-sky-500/70 focus:outline-none disabled:opacity-55"
              />
              {streamer.platform === 'huya' ? (
                <button
                  type="button"
                  onClick={handleOpenOfficialChat}
                  title="打开内置虎牙互动小窗"
                  className="shrink-0 rounded-md bg-amber-500/85 p-1.5 text-black hover:bg-amber-400 transition"
                >
                  <ExternalLink className="h-3.5 w-3.5" />
                </button>
              ) : (
                <button
                  type="submit"
                  disabled={sending || !draft.trim()}
                  title="发送弹幕"
                  className="shrink-0 rounded-md bg-sky-500 p-1.5 text-white hover:bg-sky-400 disabled:opacity-40 transition"
                >
                  <Send className="h-3.5 w-3.5" />
                </button>
              )}
            </div>
            <div className="flex items-center justify-between text-[10px] text-zinc-500 px-0.5">
              <span className="inline-flex items-center gap-1">
                <Clock className="h-2.5 w-2.5" /> 本机陪伴 {formatWatchDuration(watchMinutes)}
              </span>
              {streamer.platform !== 'huya' && (
                <span className="tabular-nums">
                  {draft.length}/{maxLen}
                </span>
              )}
            </div>
          </form>
        </>
      ) : (
        /* Tab 2：直播间贡献榜 / 高能榜 / 贵宾席 */
        <div className="flex flex-1 min-h-0 flex-col">
          <div className="flex shrink-0 items-center justify-between border-b border-white/[0.06] px-3 py-2 text-[11px]">
            <div className="flex items-center gap-1.5 text-zinc-300">
              <span className="font-medium">{rankData?.sourceLabel || '贡献榜'}</span>
              {rankData?.onlineCount ? (
                <span className="rounded bg-amber-500/15 px-1.5 py-0.5 text-[10px] font-medium text-amber-300 tabular-nums">
                  {rankData.onlineLabel || '人数'} {formatScore(rankData.onlineCount)}
                </span>
              ) : null}
            </div>
            <button
              onClick={() => void loadRank(true)}
              disabled={rankLoading}
              title="刷新榜单"
              className="rounded p-1 text-zinc-400 hover:bg-white/10 hover:text-white transition"
            >
              <RefreshCw className={`h-3 w-3 ${rankLoading ? 'animate-spin text-amber-400' : ''}`} />
            </button>
          </div>

          <div className="flex-1 overflow-y-auto px-2.5 py-2 space-y-1.5">
            {rankLoading && (!rankData || rankData.items.length === 0) ? (
              <div className="flex h-36 items-center justify-center text-zinc-500">
                <RefreshCw className="mr-1.5 h-3.5 w-3.5 animate-spin" /> 加载榜单中…
              </div>
            ) : rankError ? (
              <div className="rounded-lg bg-rose-500/10 p-3 text-[11px] text-rose-300">
                {rankError}
              </div>
            ) : rankData && rankData.items.length > 0 ? (
              rankData.items.map((u) => {
                const guard = u.guardLevel ? GUARD_LABELS[u.guardLevel] : undefined;
                const rankColor =
                  u.rank === 1
                    ? 'text-amber-400 font-bold'
                    : u.rank === 2
                      ? 'text-zinc-200 font-bold'
                      : u.rank === 3
                        ? 'text-orange-400 font-bold'
                        : 'text-zinc-500';
                return (
                  <div
                    key={`${u.uid}-${u.rank}`}
                    className="flex items-center gap-2 rounded-lg bg-white/[0.03] px-2 py-1.5 hover:bg-white/[0.06] transition"
                  >
                    <span className={`w-4 shrink-0 text-center text-[11px] tabular-nums ${rankColor}`}>
                      {u.rank <= 3 ? <Crown className="inline h-3.5 w-3.5" /> : u.rank}
                    </span>
                    {u.avatar ? (
                      <img
                        src={proxiedImageUrl(u.avatar)}
                        alt={u.name}
                        className="h-6 w-6 shrink-0 rounded-full object-cover"
                      />
                    ) : (
                      <div className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-white/10 text-[10px] text-zinc-300">
                        {u.name.slice(0, 1)}
                      </div>
                    )}
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-1 min-w-0">
                        <span className="truncate text-[11px] font-medium text-zinc-100">{u.name}</span>
                        {guard && (
                          <span
                            className="shrink-0 rounded px-1 text-[9px] font-semibold"
                            style={{ backgroundColor: `${guard.color}28`, color: guard.color }}
                          >
                            {guard.label}
                          </span>
                        )}
                      </div>
                      {u.badgeName && (
                        <div className="mt-0.5 text-[9px] text-zinc-500 truncate">
                          [{u.badgeName}{u.badgeLevel ? ` Lv.${u.badgeLevel}` : ''}]
                        </div>
                      )}
                    </div>
                    <span className="shrink-0 text-[10px] font-medium text-amber-300/90 tabular-nums">
                      {u.scoreText || formatScore(u.score)}
                    </span>
                  </div>
                );
              })
            ) : (
              <div className="flex flex-col items-center justify-center gap-2 px-4 py-10 text-center text-zinc-500">
                <Trophy className="h-6 w-6 opacity-30" />
                <div className="text-[11px] leading-relaxed">
                  {rankData?.note || '暂无榜单数据'}
                </div>
                {(streamer.platform === 'huya' || streamer.platform === 'douyu') && (
                  <button
                    onClick={handleOpenOfficialChat}
                    className="mt-1 inline-flex items-center gap-1 rounded-md bg-white/10 px-2.5 py-1 text-[11px] text-zinc-200 hover:bg-white/20 transition"
                  >
                    <ExternalLink className="h-3 w-3" /> 打开官方互动小窗
                  </button>
                )}
              </div>
            )}
          </div>

          <div className="shrink-0 border-t border-white/[0.08] bg-[#10141C] px-3 py-2 flex items-center justify-between text-[10px] text-zinc-400">
            <span className="inline-flex items-center gap-1">
              <Clock className="h-3 w-3 text-sky-400" /> 本机累计陪伴该主播
            </span>
            <span className="font-semibold text-zinc-200 tabular-nums">
              {formatWatchDuration(watchMinutes)}
            </span>
          </div>
        </div>
      )}
    </aside>
  );
};
