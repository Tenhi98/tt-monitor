import fs from 'node:fs';
import path from 'node:path';
import {
  app,
  BrowserWindow,
  ipcMain,
  type IpcMainEvent,
  type IpcMainInvokeEvent,
  Notification,
  safeStorage,
  session,
  shell,
} from 'electron';
import { startLocalServer, type RunningServer } from '../server/index';
import type { SecretCipher } from '../server/store';
import type { AppSettings, Platform } from '../shared/types';

// 允许无手势自动播放多路直播画面
app.commandLine.appendSwitch('autoplay-policy', 'no-user-gesture-required');
// 避免后台窗口或遮挡窗口节流导致多屏掉帧/自动暂停
app.commandLine.appendSwitch('disable-background-timer-throttling');
app.commandLine.appendSwitch('disable-renderer-backgrounding');
app.commandLine.appendSwitch('disable-backgrounding-occluded-windows');
app.commandLine.appendSwitch('disable-features', 'CalculateNativeWinOcclusion');

let mainWindow: BrowserWindow | null = null;
let localServer: RunningServer | null = null;
let adBlockEnabled = true;
let isQuitting = false;
const hardenedSessions = new WeakSet<Electron.Session>();

function lockDownSessionPermissions(ses: Electron.Session, allowMainWindowFullscreen = false): void {
  if (hardenedSessions.has(ses)) return;
  hardenedSessions.add(ses);

  // 默认拒绝一切摄像头、麦克风、地理位置、蓝牙、USB、通知等权限请求，仅对主窗口放行全屏请求
  ses.setPermissionRequestHandler((webContents, permission, callback) => {
    if (
      allowMainWindowFullscreen &&
      permission === 'fullscreen' &&
      mainWindow &&
      webContents === mainWindow.webContents
    ) {
      callback(true);
      return;
    }
    callback(false);
  });
  ses.setPermissionCheckHandler((webContents, permission) => {
    return (
      allowMainWindowFullscreen &&
      permission === 'fullscreen' &&
      Boolean(mainWindow && webContents === mainWindow.webContents)
    );
  });
}

// 常见油管/Google 广告与统计域名匹配（绝不拦截 googlevideo.com / iframe_api / embed）
const AD_BLOCK_PATTERNS: RegExp[] = [
  /^https?:\/\/([^/]+\.)?doubleclick\.net\//i,
  /^https?:\/\/([^/]+\.)?googlesyndication\.com\//i,
  /^https?:\/\/([^/]+\.)?googleadservices\.com\//i,
  /^https?:\/\/([^/]+\.)?google-analytics\.com\//i,
  /^https?:\/\/([^/]+\.)?adservice\.google\./i,
  /^https?:\/\/([^/]+\.)?youtube(-nocookie)?\.com\/pagead\//i,
  /^https?:\/\/([^/]+\.)?youtube(-nocookie)?\.com\/api\/stats\/ads/i,
  /^https?:\/\/([^/]+\.)?youtube(-nocookie)?\.com\/ptracking/i,
  /^https?:\/\/([^/]+\.)?youtube(-nocookie)?\.com\/pcs\/activeview/i,
  /^https?:\/\/([^/]+\.)?youtube\.com\/get_midroll_/i,
];

function isSafeExternalHttpUrl(rawUrl: string): string | null {
  try {
    const parsed = new URL(rawUrl);
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return null;
    return parsed.toString();
  } catch {
    return null;
  }
}

function getAllowedAppOrigins(): Set<string> {
  const allowed = new Set<string>();
  if (localServer) {
    allowed.add(new URL(localServer.url).origin);
  }
  if (process.env.VITE_DEV_SERVER_URL) {
    try {
      allowed.add(new URL(process.env.VITE_DEV_SERVER_URL).origin);
    } catch {
      // 忽略异常环境变量
    }
  }
  return allowed;
}

function isTrustedIpcSender(event: IpcMainInvokeEvent | IpcMainEvent): boolean {
  if (!mainWindow || event.sender !== mainWindow.webContents) return false;
  const frameUrl = event.senderFrame?.url || '';
  // Preload 初次同步读取时可能尚未完成最终 URL 提交（about:blank），仅允许顶层主 frame
  if (!frameUrl || frameUrl === 'about:blank') {
    return event.senderFrame === mainWindow.webContents.mainFrame;
  }
  try {
    const origin = new URL(frameUrl).origin;
    return getAllowedAppOrigins().has(origin) && event.senderFrame === mainWindow.webContents.mainFrame;
  } catch {
    return false;
  }
}

function createPlatformSecretCipher(): SecretCipher | undefined {
  // Windows 下 DPAPI 静默无弹窗，优先使用系统级 safeStorage；未签名 macOS 包使用 ConfigStore 内置 0o600 AES-256-GCM 免钥匙串弹窗
  if (process.platform === 'win32' && safeStorage.isEncryptionAvailable()) {
    const prefix = 'enc:dpapi:';
    return {
      encrypt: (plain: string) => (plain ? `${prefix}${safeStorage.encryptString(plain).toString('base64')}` : ''),
      decrypt: (cipher: string) => {
        if (!cipher.startsWith(prefix)) return '';
        try {
          return safeStorage.decryptString(Buffer.from(cipher.slice(prefix.length), 'base64'));
        } catch {
          return '';
        }
      },
    };
  }
  return undefined;
}

function setupSessionInterceptors(): void {
  const ses = session.defaultSession;
  lockDownSessionPermissions(ses, true);

  ses.webRequest.onBeforeRequest(
    { urls: ['http://*/*', 'https://*/*'] },
    (details, callback) => {
      if (adBlockEnabled && AD_BLOCK_PATTERNS.some((re) => re.test(details.url))) {
        callback({ cancel: true });
        return;
      }
      callback({ cancel: false });
    }
  );

  // 为 youtube-nocookie iframe 补齐标准 Referer，避免部分嵌入校验返回 Error 153
  ses.webRequest.onBeforeSendHeaders(
    { urls: ['*://*.youtube-nocookie.com/*', '*://*.youtube.com/embed/*'] },
    (details, callback) => {
      const requestHeaders = { ...details.requestHeaders };
      if (!requestHeaders.Referer && !requestHeaders.referer) {
        requestHeaders.Referer = 'https://www.youtube.com/';
      }
      callback({ requestHeaders });
    }
  );
}

async function applyElectronProxy(settings: AppSettings): Promise<void> {
  const ses = session.defaultSession;
  try {
    if (settings.proxyMode === 'direct') {
      await ses.setProxy({ mode: 'direct' });
    } else if (settings.proxyMode === 'custom' && settings.proxyUrl?.trim()) {
      await ses.setProxy({ proxyRules: settings.proxyUrl.trim() });
    } else {
      await ses.setProxy({ mode: 'system' });
    }
  } catch (err) {
    console.warn('[老头监控器] 应用 Electron 代理失败:', err);
  }
}

async function createWindow(): Promise<void> {
  if (!localServer) {
    localServer = await startLocalServer({
      port: process.env.VITE_DEV_SERVER_URL ? 17890 : 0,
      dataDir: app.getPath('userData'),
      staticDir: path.resolve(__dirname, '../../dist'),
      cipher: createPlatformSecretCipher(),
    });

    const initialSettings = localServer.store.getSettings();
    adBlockEnabled = initialSettings.adBlockEnabled !== false;
    await applyElectronProxy(initialSettings);

    localServer.store.onChange((cfg) => {
      adBlockEnabled = cfg.settings.adBlockEnabled !== false;
      void applyElectronProxy(cfg.settings);
    });
  }

  const isMac = process.platform === 'darwin';
  const iconPath = path.resolve(__dirname, '../../build/icon.png');
  const hasIcon = fs.existsSync(iconPath);

  if (isMac && hasIcon && app.dock) {
    try {
      app.dock.setIcon(iconPath);
    } catch {
      // 忽略 Dock 图标设置异常
    }
  }

  mainWindow = new BrowserWindow({
    width: 1440,
    height: 900,
    minWidth: 960,
    minHeight: 620,
    fullscreenable: true,
    backgroundColor: '#0B0D11',
    title: '老头监控器',
    ...(hasIcon ? { icon: iconPath } : {}),
    show: false,
    ...(isMac
      ? {
          titleBarStyle: 'hiddenInset',
          trafficLightPosition: { x: 14, y: 12 },
        }
      : {
          frame: false,
        }),
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
      webSecurity: true,
      backgroundThrottling: false,
    },
  });

  mainWindow.once('ready-to-show', () => {
    mainWindow?.show();
  });

  mainWindow.on('closed', () => {
    mainWindow = null;
  });

  // 禁止在应用内直接打开外链弹窗，统一校验协议后交给系统默认浏览器
  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    const safeUrl = isSafeExternalHttpUrl(url);
    if (safeUrl) {
      void shell.openExternal(safeUrl);
    }
    return { action: 'deny' };
  });

  // 锁定主窗口顶层导航：防止意外链接或拖拽导致主窗口跳转到不可信外部站点
  mainWindow.webContents.on('will-navigate', (event, navigationUrl) => {
    try {
      const targetOrigin = new URL(navigationUrl).origin;
      if (getAllowedAppOrigins().has(targetOrigin)) {
        return;
      }
    } catch {
      // 非法 URL 直接阻断
    }
    event.preventDefault();
    const safeUrl = isSafeExternalHttpUrl(navigationUrl);
    if (safeUrl) {
      void shell.openExternal(safeUrl);
    }
  });

  const devUrl = process.env.VITE_DEV_SERVER_URL;
  if (devUrl) {
    await mainWindow.loadURL(devUrl);
  } else {
    await mainWindow.loadURL(localServer.url);
  }
}

function registerIpc(): void {
  ipcMain.on('laotou:get-boot-info', (event) => {
    if (!isTrustedIpcSender(event) || !localServer) {
      event.returnValue = null;
      return;
    }
    event.returnValue = {
      platform: process.platform,
      serverPort: localServer.port,
      authToken: localServer.authToken,
    };
  });

  ipcMain.handle('laotou:open-external', async (event, url: string) => {
    if (!isTrustedIpcSender(event) || typeof url !== 'string') return;
    const safeUrl = isSafeExternalHttpUrl(url);
    if (safeUrl) {
      await shell.openExternal(safeUrl);
    }
  });

  ipcMain.handle('laotou:notify', async (event, payload: { title: string; body: string }) => {
    if (!isTrustedIpcSender(event)) return;
    if (Notification.isSupported()) {
      const n = new Notification({
        title: String(payload?.title || '老头监控器').slice(0, 80),
        body: String(payload?.body || '').slice(0, 200),
        silent: false,
      });
      n.on('click', () => {
        if (mainWindow) {
          if (mainWindow.isMinimized()) mainWindow.restore();
          mainWindow.focus();
        }
      });
      n.show();
    }
  });

  ipcMain.handle('laotou:win-minimize', (event) => {
    if (isTrustedIpcSender(event)) mainWindow?.minimize();
  });
  ipcMain.handle('laotou:win-toggle-maximize', (event) => {
    if (!isTrustedIpcSender(event) || !mainWindow) return;
    if (mainWindow.isMaximized()) mainWindow.unmaximize();
    else mainWindow.maximize();
  });
  ipcMain.handle('laotou:win-close', (event) => {
    if (isTrustedIpcSender(event)) mainWindow?.close();
  });
  ipcMain.handle('laotou:win-set-fullscreen', (event, flag: boolean) => {
    if (!isTrustedIpcSender(event) || !mainWindow) return false;
    mainWindow.setFullScreen(Boolean(flag));
    return mainWindow.isFullScreen();
  });
  ipcMain.handle('laotou:win-is-fullscreen', (event) => {
    return isTrustedIpcSender(event) && mainWindow ? mainWindow.isFullScreen() : false;
  });

  // 一键扫码/官方页登录自动提取 Cookie（仅限主窗口可信 IPC）
  const activeLoginWindows = new Map<Platform, BrowserWindow>();

  ipcMain.handle('laotou:platform-login', async (event, platformRaw: string) => {
    if (!isTrustedIpcSender(event)) return { ok: false, error: 'Unauthorized IPC' };
    const platform = platformRaw as Platform;
    const loginUrls: Record<Platform, string> = {
      bilibili: 'https://passport.bilibili.com/login',
      douyu: 'https://www.douyu.com/',
      huya: 'https://www.huya.com/',
      youtube: 'https://accounts.google.com/ServiceLogin?service=youtube',
    };
    const titles: Record<Platform, string> = {
      bilibili: '扫码登录 B站（登录后自动保存）',
      douyu: '登录斗鱼（点击右上角登录，完成后自动保存）',
      huya: '登录虎牙（点击右上角登录，完成后自动保存）',
      youtube: '登录 YouTube 账号（用于聊天室发言）',
    };
    if (!loginUrls[platform]) return { ok: false, error: '不支持的平台' };

    const existing = activeLoginWindows.get(platform);
    if (existing && !existing.isDestroyed()) {
      existing.focus();
      return { ok: false, error: '该平台登录窗口已打开' };
    }

    const partition = platform === 'youtube' ? undefined : `persist:login-${platform}`;
    const loginWin = new BrowserWindow({
      width: platform === 'bilibili' ? 920 : 1080,
      height: 700,
      parent: mainWindow || undefined,
      title: titles[platform],
      backgroundColor: '#12151C',
      webPreferences: {
        sandbox: true,
        contextIsolation: true,
        nodeIntegration: false,
        webSecurity: true,
        ...(partition ? { partition } : {}),
      },
    });
    lockDownSessionPermissions(loginWin.webContents.session, false);
    loginWin.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
    activeLoginWindows.set(platform, loginWin);

    return new Promise<{ ok: boolean; platform?: Platform; cancelled?: boolean; error?: string }>((resolve) => {
      let finished = false;
      let pollTimer: NodeJS.Timeout | null = null;

      const finish = (result: { ok: boolean; platform?: Platform; cancelled?: boolean; error?: string }) => {
        if (finished) return;
        finished = true;
        if (pollTimer) clearInterval(pollTimer);
        activeLoginWindows.delete(platform);
        if (!loginWin.isDestroyed()) loginWin.close();
        resolve(result);
      };

      const checkCookies = async () => {
        if (finished || loginWin.isDestroyed() || !localServer) return;
        try {
          const domain =
            platform === 'bilibili'
              ? '.bilibili.com'
              : platform === 'douyu'
                ? '.douyu.com'
                : platform === 'huya'
                  ? '.huya.com'
                  : '.youtube.com';
          const cookies = await loginWin.webContents.session.cookies.get({ domain });
          const map = new Map(cookies.map((c) => [c.name, c.value]));

          if (platform === 'youtube') {
            const url = loginWin.webContents.getURL();
            if (/^https:\/\/(www\.)?youtube\.com\//i.test(url) && (map.has('SID') || map.has('__Secure-3PSID'))) {
              finish({ ok: true, platform });
            }
            return;
          }

          const ready =
            platform === 'bilibili'
              ? map.has('SESSDATA') && map.has('bili_jct')
              : platform === 'douyu'
                ? map.has('acf_uid') && (map.has('acf_ltkid') || map.has('acf_auth'))
                : map.has('yyuid') && (map.has('udb_passdata') || map.has('u_id') || map.has('udb_uid'));

          if (!ready) return;

          const cookieStr = cookies
            .filter((c) => c.name && c.value)
            .map((c) => `${c.name}=${c.value}`)
            .join('; ');

          localServer.store.update((draft) => {
            draft.settings.cookies[platform] = cookieStr;
          });
          finish({ ok: true, platform });
        } catch {
          // 登录跳转过程中偶发异常，下一轮重试
        }
      };

      pollTimer = setInterval(() => void checkCookies(), 1200);
      loginWin.webContents.on('did-navigate', () => void checkCookies());
      loginWin.on('closed', () => {
        if (!finished) {
          finished = true;
          if (pollTimer) clearInterval(pollTimer);
          activeLoginWindows.delete(platform);
          resolve({ ok: false, cancelled: true });
        }
      });

      void loginWin.loadURL(loginUrls[platform]);
    });
  });

  ipcMain.handle('laotou:platform-auth-status', async (event) => {
    if (!isTrustedIpcSender(event)) {
      return { bilibili: false, douyu: false, huya: false, youtube: false };
    }
    const cookies = localServer?.store.getSettings().cookies;
    let youtubeLoggedIn = false;
    try {
      const ytCookies = await session.defaultSession.cookies.get({ domain: '.youtube.com' });
      const ytHostCookies = await session.defaultSession.cookies.get({ domain: 'youtube.com' });
      const combined = [...ytCookies, ...ytHostCookies];
      youtubeLoggedIn = combined.some(
        (c) => (c.name === 'SID' || c.name === '__Secure-3PSID') && Boolean(c.value)
      );
    } catch {
      youtubeLoggedIn = false;
    }
    return {
      bilibili: Boolean(cookies?.bilibili?.trim()),
      douyu: Boolean(cookies?.douyu?.trim()),
      huya: Boolean(cookies?.huya?.trim()),
      youtube: youtubeLoggedIn,
    };
  });

  ipcMain.handle('laotou:platform-logout', async (event, platformRaw: string) => {
    if (!isTrustedIpcSender(event)) return { ok: false, error: 'Unauthorized IPC' };
    const platform = platformRaw as Platform;
    if (!['bilibili', 'douyu', 'huya', 'youtube'].includes(platform)) {
      return { ok: false, error: '不支持的平台' };
    }
    try {
      if (platform === 'youtube') {
        const allCookies = await session.defaultSession.cookies.get({});
        for (const c of allCookies) {
          if (!/(^|\.)(youtube\.com|google\.com)$/i.test(c.domain || '')) continue;
          const host = (c.domain || '').replace(/^\./, '');
          if (!host) continue;
          const url = `${c.secure ? 'https' : 'http'}://${host}${c.path || '/'}`;
          await session.defaultSession.cookies.remove(url, c.name);
        }
      } else {
        localServer?.store.update((draft) => {
          draft.settings.cookies[platform] = '';
        });
        await session.fromPartition(`persist:login-${platform}`).clearStorageData({
          storages: ['cookies'],
        });
      }
      return { ok: true };
    } catch (err: any) {
      return { ok: false, error: err?.message || '退出登录失败' };
    }
  });

  // 打开共享登录态的迷你官方互动窗（用于虎牙/斗鱼风控时发弹幕与看完整贵宾席）
  const ALLOWED_CHAT_HOSTS: Record<Platform, Set<string>> = {
    bilibili: new Set(['live.bilibili.com']),
    douyu: new Set(['www.douyu.com', 'm.douyu.com']),
    huya: new Set(['www.huya.com', 'm.huya.com']),
    youtube: new Set(['www.youtube.com']),
  };

  ipcMain.handle(
    'laotou:open-platform-chat',
    async (event, payload: { platform: Platform; url: string; title?: string }) => {
      if (!isTrustedIpcSender(event)) return { ok: false };
      const platform = payload?.platform;
      const safeUrl = isSafeExternalHttpUrl(String(payload?.url || ''));
      if (!platform || !ALLOWED_CHAT_HOSTS[platform] || !safeUrl) return { ok: false };

      try {
        const host = new URL(safeUrl).hostname.toLowerCase();
        if (!ALLOWED_CHAT_HOSTS[platform].has(host)) return { ok: false };
      } catch {
        return { ok: false };
      }

      const partition = platform === 'youtube' ? undefined : `persist:login-${platform}`;
      const chatWin = new BrowserWindow({
        width: 480,
        height: 760,
        title: String(payload.title || '官方互动小窗').slice(0, 80),
        backgroundColor: '#12151C',
        webPreferences: {
          sandbox: true,
          contextIsolation: true,
          nodeIntegration: false,
          webSecurity: true,
          ...(partition ? { partition } : {}),
        },
      });
      lockDownSessionPermissions(chatWin.webContents.session, false);
      chatWin.webContents.setWindowOpenHandler(({ url }) => {
        const ext = isSafeExternalHttpUrl(url);
        if (ext) void shell.openExternal(ext);
        return { action: 'deny' };
      });
      chatWin.webContents.on('will-navigate', (navEvent, navigationUrl) => {
        try {
          const navHost = new URL(navigationUrl).hostname.toLowerCase();
          if (/(^|\.)(bilibili\.com|hdslb\.com|douyu\.com|huya\.com|msstatic\.com|youtube\.com|google\.com)$/i.test(navHost)) {
            return;
          }
        } catch {
          // 非法导航直接拦截
        }
        navEvent.preventDefault();
        const ext = isSafeExternalHttpUrl(navigationUrl);
        if (ext) void shell.openExternal(ext);
      });
      await chatWin.loadURL(safeUrl);
      return { ok: true };
    }
  );
}

const gotSingleInstanceLock = app.requestSingleInstanceLock();
if (!gotSingleInstanceLock) {
  app.quit();
} else {
  app.on('second-instance', () => {
    if (mainWindow) {
      if (mainWindow.isMinimized()) mainWindow.restore();
      mainWindow.focus();
    }
  });

  app.whenReady().then(async () => {
    setupSessionInterceptors();
    registerIpc();
    await createWindow();

    app.on('activate', () => {
      if (BrowserWindow.getAllWindows().length === 0) {
        void createWindow();
      }
    });
  });
}

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') {
    app.quit();
  }
});

app.on('before-quit', (event) => {
  if (localServer && !isQuitting) {
    event.preventDefault();
    isQuitting = true;
    const srv = localServer;
    localServer = null;
    void srv.close().finally(() => {
      app.quit();
    });
  }
});
