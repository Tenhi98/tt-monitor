import { contextBridge, ipcRenderer } from 'electron';

export interface ElectronAPI {
  isElectron: true;
  platform: string;
  serverPort: number;
  authToken: string;
  openExternal: (url: string) => Promise<void>;
  notify: (payload: { title: string; body: string }) => Promise<void>;
  windowMinimize: () => Promise<void>;
  windowToggleMaximize: () => Promise<void>;
  windowClose: () => Promise<void>;
  windowSetFullscreen: (flag: boolean) => Promise<boolean>;
  windowIsFullscreen: () => Promise<boolean>;
  platformLogin: (platform: string) => Promise<{ ok: boolean; platform?: string; cancelled?: boolean; error?: string }>;
  getPlatformAuthStatus: () => Promise<Record<'bilibili' | 'douyu' | 'huya' | 'youtube', boolean>>;
  platformLogout: (platform: string) => Promise<{ ok: boolean; error?: string }>;
  openPlatformChat: (payload: { platform: string; url: string; title?: string }) => Promise<{ ok: boolean }>;
}

// 通过同步受检 IPC 获取本地端口与一次性会话 Token，避免将 Token 暴露在进程命令行参数 (ps aux) 中
const bootInfo = ipcRenderer.sendSync('laotou:get-boot-info') as {
  platform: string;
  serverPort: number;
  authToken: string;
} | null;

const api: ElectronAPI = {
  isElectron: true,
  platform: bootInfo?.platform || 'darwin',
  serverPort: bootInfo?.serverPort || 17890,
  authToken: bootInfo?.authToken || '',
  openExternal: (url) => ipcRenderer.invoke('laotou:open-external', url),
  notify: (payload) => ipcRenderer.invoke('laotou:notify', payload),
  windowMinimize: () => ipcRenderer.invoke('laotou:win-minimize'),
  windowToggleMaximize: () => ipcRenderer.invoke('laotou:win-toggle-maximize'),
  windowClose: () => ipcRenderer.invoke('laotou:win-close'),
  windowSetFullscreen: (flag) => ipcRenderer.invoke('laotou:win-set-fullscreen', flag),
  windowIsFullscreen: () => ipcRenderer.invoke('laotou:win-is-fullscreen'),
  platformLogin: (platform) => ipcRenderer.invoke('laotou:platform-login', platform),
  getPlatformAuthStatus: () => ipcRenderer.invoke('laotou:platform-auth-status'),
  platformLogout: (platform) => ipcRenderer.invoke('laotou:platform-logout', platform),
  openPlatformChat: (payload) => ipcRenderer.invoke('laotou:open-platform-chat', payload),
};

contextBridge.exposeInMainWorld('electronAPI', api);
