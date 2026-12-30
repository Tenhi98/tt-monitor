import React, { useEffect, useRef, useState } from 'react';
import {
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Download,
  Loader2,
  LogOut,
  QrCode,
  Upload,
  X,
  XCircle,
} from 'lucide-react';
import { PLATFORM_META, type AppSettings, type Platform, type ProxyMode } from '../../shared/types';
import {
  api,
  fetchPlatformAuthStatus,
  triggerPlatformLogin,
  triggerPlatformLogout,
} from '../api/client';
import { useAppStore } from '../store/useAppStore';
import { PlatformIcon } from './PlatformIcon';
import { DANMAKU_AREA_OPTIONS } from '../utils/danmakuLayout';

const COOKIE_PLATFORMS: Array<{
  platform: 'bilibili' | 'douyu' | 'huya';
  label: string;
  placeholder: string;
}> = [
  {
    platform: 'bilibili',
    label: 'B站',
    placeholder: '粘贴 B站 Cookie（含 SESSDATA / buvid3）',
  },
  {
    platform: 'douyu',
    label: '斗鱼',
    placeholder: '粘贴 斗鱼 Cookie（可选）',
  },
  {
    platform: 'huya',
    label: '虎牙',
    placeholder: '粘贴 虎牙 Cookie（可选）',
  },
];

const AUTH_PLATFORMS: Array<{ platform: Platform; name: string; loginText: string }> = [
  { platform: 'bilibili', name: 'B站', loginText: '扫码登录' },
  { platform: 'douyu', name: '斗鱼', loginText: '去登录' },
  { platform: 'huya', name: '虎牙', loginText: '去登录' },
  { platform: 'youtube', name: '油管', loginText: '去登录' },
];

export const SettingsModal: React.FC = () => {
  const open = useAppStore((s) => s.settingsModalOpen);
  const settings = useAppStore((s) => s.settings);
  const setOpen = useAppStore((s) => s.setSettingsModalOpen);
  const updateSettings = useAppStore((s) => s.updateSettings);
  const reloadSettings = useAppStore((s) => s.reloadSettings);
  const applyImportedConfig = useAppStore((s) => s.applyImportedConfig);
  const toast = useAppStore((s) => s.toast);

  const isElectron = Boolean(window.electronAPI?.isElectron);

  const [draft, setDraft] = useState<AppSettings>(settings);
  const [testingProxy, setTestingProxy] = useState(false);
  const [loggingPlatform, setLoggingPlatform] = useState<Platform | null>(null);
  const [loggingOutPlatform, setLoggingOutPlatform] = useState<Platform | null>(null);
  const [manualCookieOpen, setManualCookieOpen] = useState(!isElectron);
  const [authStatus, setAuthStatus] = useState<Record<Platform, boolean>>({
    bilibili: false,
    douyu: false,
    huya: false,
    youtube: false,
  });
  const [proxyTestResult, setProxyTestResult] = useState<{ ok: boolean; latencyMs: number; error?: string } | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const refreshAuthStatus = async (targetSettings: AppSettings) => {
    const status = await fetchPlatformAuthStatus(targetSettings);
    setAuthStatus(status);
  };

  const handlePlatformLogin = async (platform: Platform) => {
    setLoggingPlatform(platform);
    try {
      const res = await triggerPlatformLogin(platform);
      if (res.ok) {
        await reloadSettings();
        const latest = useAppStore.getState().settings;
        setDraft((prev) => ({
          ...prev,
          cookies: {
            ...prev.cookies,
            ...(platform !== 'youtube' ? { [platform]: latest.cookies[platform] } : {}),
          },
        }));
        await refreshAuthStatus(latest);
        toast('登录成功，凭证已自动加密保存', 'success');
      } else if (res.error) {
        toast(res.error, 'error');
      }
    } finally {
      setLoggingPlatform(null);
    }
  };

  const handlePlatformLogout = async (platform: Platform) => {
    setLoggingOutPlatform(platform);
    try {
      const res = await triggerPlatformLogout(platform, settings);
      if (res.ok) {
        await reloadSettings();
        const latest = useAppStore.getState().settings;
        if (platform !== 'youtube') {
          setDraft((prev) => ({
            ...prev,
            cookies: {
              ...prev.cookies,
              [platform]: '',
            },
          }));
        }
        await refreshAuthStatus(latest);
        toast(`已退出${PLATFORM_META[platform].label}账号`, 'info');
      } else if (res.error) {
        toast(res.error, 'error');
      }
    } finally {
      setLoggingOutPlatform(null);
    }
  };

  useEffect(() => {
    if (open) {
      setDraft(structuredClone(settings));
      setProxyTestResult(null);
      setManualCookieOpen(!Boolean(window.electronAPI?.isElectron));
    }
  }, [open]);

  useEffect(() => {
    if (open) {
      void refreshAuthStatus(settings);
    }
  }, [open, settings]);

  if (!open) return null;

  const configuredCookieCount = COOKIE_PLATFORMS.filter((item) =>
    Boolean(draft.cookies[item.platform]?.trim())
  ).length;

  const handleSave = async () => {
    await updateSettings(draft);
    setOpen(false);
  };

  const handleTestProxy = async () => {
    setTestingProxy(true);
    setProxyTestResult(null);
    try {
      const res = await api.testProxy(draft.proxyMode, draft.proxyUrl);
      setProxyTestResult(res);
    } catch (err: any) {
      setProxyTestResult({ ok: false, latencyMs: 0, error: err?.message });
    } finally {
      setTestingProxy(false);
    }
  };

  const handleExport = () => {
    window.open('/api/config/export', '_blank');
  };

  const handleImportFile = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      const text = await file.text();
      const parsed = JSON.parse(text);
      const { config } = await api.importConfig(parsed, 'merge');
      applyImportedConfig(config);
    } catch (err: any) {
      toast(err?.message || '导入失败，请确认 JSON 文件有效', 'error');
    } finally {
      e.target.value = '';
    }
  };

  return (
    <div className="fixed inset-0 z-[80] flex items-center justify-center bg-black/75 backdrop-blur-sm p-4">
      <div className="flex max-h-[88vh] w-full max-w-xl flex-col rounded-xl border border-white/10 bg-[#141821] shadow-2xl">
        <div className="flex items-center justify-between border-b border-white/[0.08] px-5 py-3.5">
          <h2 className="text-sm font-semibold text-white">全局设置 & 跨设备同步</h2>
          <button
            onClick={() => setOpen(false)}
            className="rounded p-1 text-zinc-400 hover:bg-white/10 hover:text-white"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="flex-1 overflow-y-auto space-y-6 p-5 text-xs">
          {/* 1. 无广告 & 播控 */}
          <section className="space-y-3">
            <h3 className="font-semibold text-zinc-200">播放与无广告</h3>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <label className="flex cursor-pointer items-center justify-between rounded-lg border border-white/[0.07] bg-[#0B0D11] px-3 py-2.5">
                <span className="text-zinc-300">拦截油管/追踪广告请求</span>
                <input
                  type="checkbox"
                  checked={draft.adBlockEnabled}
                  onChange={(e) => setDraft({ ...draft, adBlockEnabled: e.target.checked })}
                  className="accent-emerald-500"
                />
              </label>
              <label className="flex cursor-pointer items-center justify-between rounded-lg border border-white/[0.07] bg-[#0B0D11] px-3 py-2.5">
                <span className="text-zinc-300">副屏自动降画质省流</span>
                <input
                  type="checkbox"
                  checked={draft.subScreenLowQuality}
                  onChange={(e) => setDraft({ ...draft, subScreenLowQuality: e.target.checked })}
                  className="accent-sky-500"
                />
              </label>
              <label className="flex cursor-pointer items-center justify-between rounded-lg border border-white/[0.07] bg-[#0B0D11] px-3 py-2.5">
                <span className="text-zinc-300">开播桌面通知</span>
                <input
                  type="checkbox"
                  checked={draft.enableNotifications}
                  onChange={(e) => setDraft({ ...draft, enableNotifications: e.target.checked })}
                  className="accent-sky-500"
                />
              </label>
              <div className="flex items-center justify-between rounded-lg border border-white/[0.07] bg-[#0B0D11] px-3 py-2">
                <span className="text-zinc-300">状态轮询间隔 (秒)</span>
                <input
                  type="number"
                  min={20}
                  max={300}
                  value={draft.pollIntervalSec}
                  onChange={(e) => setDraft({ ...draft, pollIntervalSec: Number(e.target.value) || 45 })}
                  className="w-16 rounded border border-white/10 bg-[#141821] px-2 py-1 text-right text-white"
                />
              </div>
            </div>
          </section>

          {/* 2. 弹幕设置 */}
          <section className="space-y-3">
            <h3 className="font-semibold text-zinc-200">实时弹幕</h3>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <label className="flex cursor-pointer items-center justify-between rounded-lg border border-white/[0.07] bg-[#0B0D11] px-3 py-2.5">
                <span className="text-zinc-300">默认显示弹幕</span>
                <input
                  type="checkbox"
                  checked={draft.danmakuEnabled}
                  onChange={(e) => setDraft({ ...draft, danmakuEnabled: e.target.checked })}
                  className="accent-sky-500"
                />
              </label>
              <label className="flex cursor-pointer items-center justify-between rounded-lg border border-white/[0.07] bg-[#0B0D11] px-3 py-2.5">
                <span className="text-zinc-300">纯净过滤（屏蔽广告/刷屏）</span>
                <input
                  type="checkbox"
                  checked={draft.danmakuPureMode}
                  onChange={(e) => setDraft({ ...draft, danmakuPureMode: e.target.checked })}
                  className="accent-emerald-500"
                />
              </label>
              <div className="flex items-center justify-between rounded-lg border border-white/[0.07] bg-[#0B0D11] px-3 py-2">
                <span className="text-zinc-300">透明度 ({Math.round(draft.danmakuOpacity * 100)}%)</span>
                <input
                  type="range"
                  min={0.2}
                  max={1}
                  step={0.05}
                  value={draft.danmakuOpacity}
                  onChange={(e) => setDraft({ ...draft, danmakuOpacity: Number(e.target.value) })}
                  className="w-24 accent-sky-400"
                />
              </div>
              <div className="flex items-center justify-between rounded-lg border border-white/[0.07] bg-[#0B0D11] px-3 py-2">
                <span className="text-zinc-300">字号 ({draft.danmakuFontSize}px)</span>
                <input
                  type="range"
                  min={12}
                  max={28}
                  step={1}
                  value={draft.danmakuFontSize}
                  onChange={(e) => setDraft({ ...draft, danmakuFontSize: Number(e.target.value) })}
                  className="w-24 accent-sky-400"
                />
              </div>
              <div className="sm:col-span-2 flex flex-wrap items-center justify-between gap-2 rounded-lg border border-white/[0.07] bg-[#0B0D11] px-3 py-2">
                <span className="text-zinc-300">显示区域</span>
                <div className="flex items-center gap-1.5">
                  {DANMAKU_AREA_OPTIONS.map((opt) => {
                    const active = (draft.danmakuArea || 'half') === opt.id;
                    return (
                      <button
                        key={opt.id}
                        type="button"
                        onClick={() => setDraft({ ...draft, danmakuArea: opt.id })}
                        className={`rounded-md border px-2.5 py-1 text-[11px] transition ${
                          active
                            ? 'border-sky-500/70 bg-sky-500/20 text-sky-300 font-medium'
                            : 'border-white/10 bg-[#141821] text-zinc-400 hover:text-zinc-200'
                        }`}
                      >
                        {opt.label}
                      </button>
                    );
                  })}
                </div>
              </div>
            </div>
          </section>

          {/* 3. 油管代理设置 */}
          <section className="space-y-3">
            <h3 className="font-semibold text-zinc-200">油管（YouTube）网络代理</h3>
            <div className="flex gap-2">
              {([
                ['system', '跟随系统'],
                ['direct', '直连'],
                ['custom', '自定义代理'],
              ] as Array<[ProxyMode, string]>).map(([mode, label]) => (
                <button
                  key={mode}
                  type="button"
                  onClick={() => setDraft({ ...draft, proxyMode: mode })}
                  className={`rounded-lg border px-3 py-1.5 text-xs transition ${
                    draft.proxyMode === mode
                      ? 'border-sky-500/70 bg-sky-500/20 text-sky-300'
                      : 'border-white/10 bg-[#0B0D11] text-zinc-400 hover:text-zinc-200'
                  }`}
                >
                  {label}
                </button>
              ))}
              <button
                type="button"
                onClick={() => void handleTestProxy()}
                disabled={testingProxy}
                className="ml-auto flex items-center gap-1 rounded-lg border border-white/10 bg-white/5 px-3 py-1.5 text-xs text-zinc-200 hover:bg-white/15"
              >
                {testingProxy && <Loader2 className="h-3 w-3 animate-spin" />} 测试油管连通
              </button>
            </div>
            {draft.proxyMode === 'custom' && (
              <input
                value={draft.proxyUrl}
                onChange={(e) => setDraft({ ...draft, proxyUrl: e.target.value })}
                placeholder="例如 http://127.0.0.1:7890 或 socks5://127.0.0.1:1080"
                className="w-full rounded-lg border border-white/10 bg-[#0B0D11] px-3 py-2 text-xs text-white focus:border-sky-500/70 focus:outline-none"
              />
            )}
            {proxyTestResult && (
              <div
                className={`flex items-center gap-1.5 rounded-md px-2.5 py-1.5 text-[11px] ${
                  proxyTestResult.ok
                    ? 'bg-emerald-500/15 text-emerald-300'
                    : 'bg-rose-500/15 text-rose-300'
                }`}
              >
                {proxyTestResult.ok ? (
                  <>
                    <CheckCircle2 className="h-3.5 w-3.5" /> 连接成功（{proxyTestResult.latencyMs}ms）
                  </>
                ) : (
                  <>
                    <XCircle className="h-3.5 w-3.5" /> 连接失败：{proxyTestResult.error || '请检查代理配置'}
                  </>
                )}
              </div>
            )}
          </section>

          {/* 4. 账号登录状态卡片 & 折叠式手动配置 Cookie */}
          <section className="space-y-3">
            <div>
              <h3 className="font-semibold text-zinc-200">账号登录与 Cookie（解锁原画 / 发弹幕）</h3>
              <p className="mt-0.5 text-[11px] text-zinc-500">
                已保存的凭证将以掩码加密存放在本机且不会随 JSON 导出外泄；可在此快速管理登录状态。
              </p>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
              {AUTH_PLATFORMS.map(({ platform: plat, name, loginText }) => {
                const loggedIn = authStatus[plat];
                const isBusy = loggingPlatform === plat || loggingOutPlatform === plat;
                const statusLabel = loggedIn
                  ? isElectron || plat === 'youtube'
                    ? '已登录'
                    : '已配置'
                  : '未登录';

                return (
                  <div
                    key={plat}
                    className="flex items-center justify-between gap-2 rounded-lg border border-white/[0.08] bg-[#0B0D11] px-3 py-2"
                  >
                    <div className="flex items-center gap-2.5 min-w-0">
                      <PlatformIcon platform={plat} className="h-5 w-5" />
                      <div className="min-w-0">
                        <div className="text-xs font-medium text-zinc-100">{name}</div>
                        <div className="flex items-center gap-1.5 text-[10px]">
                          <span
                            className={`h-1.5 w-1.5 rounded-full ${
                              loggedIn ? 'bg-emerald-400' : 'bg-zinc-600'
                            }`}
                          />
                          <span className={loggedIn ? 'text-emerald-400' : 'text-zinc-500'}>
                            {statusLabel}
                          </span>
                        </div>
                      </div>
                    </div>

                    <div className="flex items-center gap-1.5 shrink-0">
                      {isBusy ? (
                        <Loader2 className="h-3.5 w-3.5 animate-spin text-sky-400" />
                      ) : isElectron ? (
                        loggedIn ? (
                          <>
                            <button
                              type="button"
                              disabled={loggingPlatform !== null || loggingOutPlatform !== null}
                              onClick={() => void handlePlatformLogin(plat)}
                              className="rounded-md border border-white/10 bg-white/5 px-2 py-1 text-[11px] text-zinc-200 hover:bg-white/15 disabled:opacity-50 transition"
                            >
                              重登
                            </button>
                            <button
                              type="button"
                              disabled={loggingPlatform !== null || loggingOutPlatform !== null}
                              onClick={() => void handlePlatformLogout(plat)}
                              title={`退出${name}登录`}
                              className="flex items-center gap-0.5 rounded-md border border-rose-500/25 bg-rose-500/10 px-2 py-1 text-[11px] text-rose-300 hover:bg-rose-500/20 disabled:opacity-50 transition"
                            >
                              <LogOut className="h-3 w-3" /> 退出
                            </button>
                          </>
                        ) : (
                          <button
                            type="button"
                            disabled={loggingPlatform !== null || loggingOutPlatform !== null}
                            onClick={() => void handlePlatformLogin(plat)}
                            className="rounded-md border border-sky-500/40 bg-sky-500/15 px-2.5 py-1 text-[11px] font-medium text-sky-300 hover:bg-sky-500/25 disabled:opacity-50 transition"
                          >
                            {loginText}
                          </button>
                        )
                      ) : plat === 'youtube' ? (
                        <span className="rounded bg-white/5 px-2 py-1 text-[10px] text-zinc-500">
                          桌面端可用
                        </span>
                      ) : loggedIn ? (
                        <button
                          type="button"
                          disabled={loggingOutPlatform !== null}
                          onClick={() => void handlePlatformLogout(plat)}
                          className="rounded-md border border-rose-500/25 bg-rose-500/10 px-2 py-1 text-[11px] text-rose-300 hover:bg-rose-500/20 disabled:opacity-50 transition"
                        >
                          清除
                        </button>
                      ) : (
                        <button
                          type="button"
                          onClick={() => setManualCookieOpen(true)}
                          className="rounded-md border border-white/10 bg-white/5 px-2 py-1 text-[11px] text-zinc-400 hover:text-zinc-200 hover:bg-white/10 transition"
                        >
                          下方粘贴
                        </button>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>

            <div className="rounded-lg border border-white/[0.07] bg-[#0F1218]">
              <button
                type="button"
                aria-expanded={manualCookieOpen}
                onClick={() => setManualCookieOpen((v) => !v)}
                className="flex w-full items-center justify-between px-3 py-2 text-left text-[11px] font-medium text-zinc-300 hover:text-white transition"
              >
                <span className="flex items-center gap-1.5">
                  {manualCookieOpen ? (
                    <ChevronDown className="h-3.5 w-3.5 text-zinc-400" />
                  ) : (
                    <ChevronRight className="h-3.5 w-3.5 text-zinc-400" />
                  )}
                  <QrCode className="h-3.5 w-3.5 text-zinc-400" />
                  <span>高级：手动配置 Cookie</span>
                </span>
                <span
                  className={`rounded-full px-2 py-0.5 text-[10px] ${
                    configuredCookieCount > 0
                      ? 'bg-emerald-500/15 text-emerald-300'
                      : 'bg-white/5 text-zinc-500'
                  }`}
                >
                  已配置 {configuredCookieCount}/3
                </span>
              </button>

              {manualCookieOpen && (
                <div className="space-y-2 border-t border-white/[0.06] p-2.5">
                  {COOKIE_PLATFORMS.map(({ platform: plat, label, placeholder }) => {
                    const val = draft.cookies[plat];
                    const hasVal = Boolean(val?.trim());
                    const isSavedMask = val === '********';

                    return (
                      <div
                        key={plat}
                        className="flex items-center gap-2 rounded-lg border border-white/10 bg-[#0B0D11] px-2.5 py-1.5 focus-within:border-sky-500/70 transition"
                      >
                        <PlatformIcon platform={plat} className="h-5 w-5" />
                        <span className="w-7 shrink-0 text-[11px] font-medium text-zinc-300">
                          {label}
                        </span>
                        <span className="h-3.5 w-px shrink-0 bg-white/10" aria-hidden="true" />
                        <input
                          type="password"
                          autoComplete="off"
                          aria-label={`${label} Cookie`}
                          value={val}
                          onChange={(e) =>
                            setDraft({
                              ...draft,
                              cookies: { ...draft.cookies, [plat]: e.target.value },
                            })
                          }
                          placeholder={placeholder}
                          className="min-w-0 flex-1 bg-transparent py-0.5 text-xs text-zinc-200 placeholder:text-zinc-600 focus:outline-none"
                        />
                        {hasVal && (
                          <div className="flex items-center gap-1 shrink-0">
                            <span
                              className={`rounded px-1.5 py-0.5 text-[10px] font-medium ${
                                isSavedMask
                                  ? 'bg-emerald-500/15 text-emerald-300'
                                  : 'bg-sky-500/15 text-sky-300'
                              }`}
                            >
                              {isSavedMask ? '已保存' : '待保存'}
                            </span>
                            <button
                              type="button"
                              onClick={() =>
                                setDraft({
                                  ...draft,
                                  cookies: { ...draft.cookies, [plat]: '' },
                                })
                              }
                              title={`清空${label} Cookie`}
                              className="rounded p-1 text-zinc-500 hover:bg-white/10 hover:text-zinc-200 transition"
                            >
                              <X className="h-3.5 w-3.5" />
                            </button>
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          </section>

          {/* 5. JSON 导入导出 */}
          <section className="space-y-2.5">
            <h3 className="font-semibold text-zinc-200">Windows / macOS 配置同步</h3>
            <div className="flex gap-2">
              <button
                type="button"
                onClick={handleExport}
                className="flex items-center gap-1.5 rounded-lg border border-white/10 bg-white/5 px-3 py-2 text-xs text-zinc-200 hover:bg-white/15"
              >
                <Download className="h-3.5 w-3.5" /> 导出 JSON 配置
              </button>
              <button
                type="button"
                onClick={() => fileInputRef.current?.click()}
                className="flex items-center gap-1.5 rounded-lg border border-white/10 bg-white/5 px-3 py-2 text-xs text-zinc-200 hover:bg-white/15"
              >
                <Upload className="h-3.5 w-3.5" /> 导入合并 JSON
              </button>
              <input
                ref={fileInputRef}
                type="file"
                accept=".json,application/json"
                className="hidden"
                onChange={(e) => void handleImportFile(e)}
              />
            </div>
          </section>
        </div>

        <div className="flex justify-end gap-2 border-t border-white/[0.08] px-5 py-3.5">
          <button
            onClick={() => setOpen(false)}
            className="rounded-lg border border-white/10 px-4 py-1.5 text-xs text-zinc-300 hover:bg-white/10"
          >
            取消
          </button>
          <button
            onClick={() => void handleSave()}
            className="rounded-lg bg-sky-500 px-4 py-1.5 text-xs font-semibold text-white hover:bg-sky-400"
          >
            保存设置
          </button>
        </div>
      </div>
    </div>
  );
};
